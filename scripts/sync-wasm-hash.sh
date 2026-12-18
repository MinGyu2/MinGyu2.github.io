#!/usr/bin/env bash
# Copies the lab-03-hash (LAB-03 WASM Hash) build into public/experiments/wasm-hash/.
# The folder name matches the planned "wasm-hash" entry in src/data/experiments.ts, so the
# Lab keeps its LAB-03 code and order and shows the build as launchable.
#
# Usage: bash scripts/sync-wasm-hash.sh [--build]
#   npm run sync:wasm-hash               # copy the existing lab-03-hash/dist
#   npm run sync:wasm-hash -- --build    # run `npm run build` in lab-03-hash first
#   WASM_HASH_DIR=/path/to/checkout bash scripts/sync-wasm-hash.sh
#
# The project builds with Vite base "./" (relative asset and worker URLs), so dist works
# unchanged under /experiments/wasm-hash/. This script only validates it: relative URLs in
# index.html, no root-absolute /assets references in the scripts, no symlinks. The hash
# WebAssembly module itself is loaded from the CDN at runtime. Source maps are not published.
# experiment.json (Lab card metadata) is preserved across syncs; only its "version" follows
# package.json. The old directory is replaced as a whole because build files carry content
# hashes.
set -euo pipefail

SRC="${WASM_HASH_DIR:-/home/nix/share/ai-prj/lab-03-hash}"
ROOT="$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
NAME="wasm-hash"
DEST="$ROOT/public/experiments/$NAME"

build=0
case "$*" in
  "") ;;
  --build) build=1 ;;
  *) echo "Usage: $0 [--build]" >&2; exit 1 ;;
esac

[[ -f "$SRC/package.json" ]] || { echo "lab-03-hash not found: $SRC" >&2; exit 1; }
SRC="$(cd "$SRC" && pwd -P)"
node -e 'process.exit(JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).name === "lab-03-wasm-hash" ? 0 : 1)' \
  "$SRC/package.json" || { echo "$SRC/package.json is not the lab-03-wasm-hash project" >&2; exit 1; }

if [[ -n "$(git --no-optional-locks -C "$SRC" status --porcelain 2>/dev/null)" ]]; then
  echo "warning: $SRC has uncommitted changes." >&2
fi

if [[ $build == 1 ]]; then
  (cd "$SRC" && npm run build)
fi

[[ -f "$SRC/dist/index.html" ]] || { echo "build output missing: $SRC/dist/index.html (run npm run build in $SRC)" >&2; exit 1; }

# Warn when sources changed after the last build (dist would not contain the change).
stale="$(find "$SRC/src" "$SRC/public" "$SRC/index.html" "$SRC/vite.config.ts" "$SRC/package.json" \
  -type f -newer "$SRC/dist/index.html" -print -quit 2>/dev/null || true)"
if [[ -n "$stale" ]]; then
  echo "warning: ${stale#"$SRC"/} is newer than dist; rebuild (or use --build) to include it." >&2
fi

# Serialize concurrent syncs.
mkdir -p "$(dirname "$DEST")"
exec 9<"$(dirname "$DEST")"
flock 9

# Hidden work directory next to DEST: same filesystem for the rename, ignored by Lab discovery.
WORK="$(mktemp -d "$(dirname "$DEST")/.$NAME.XXXXXX")"
OUT="$WORK/output"
BACKUP="$WORK/previous"
cleanup() {
  # Restore the previous build if the replacement did not complete.
  if [[ -e "$BACKUP" && ! -e "$DEST" ]]; then
    mv -T -- "$BACKUP" "$DEST" || { echo "Previous build is at $BACKUP" >&2; return 1; }
  fi
  rm -rf -- "$WORK"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

cp -a "$SRC/dist" "$OUT"
[[ -z "$(find "$OUT" -type l -print -quit)" ]] || { echo "Build output contains symlinks." >&2; exit 1; }
find "$OUT" -type f -name '*.map' -delete

if [[ -f "$DEST/experiment.json" ]]; then
  cp "$DEST/experiment.json" "$OUT/experiment.json"
else
  cat > "$OUT/experiment.json" <<'JSON'
{
  "title": "WASM Hash",
  "description": "파일과 텍스트를 업로드하지 않고 브라우저 안에서 SHA-2·SHA-3·SHAKE·BLAKE2·BLAKE3·LSH·SM3·MD5 등 여러 해시를 한 번에 계산하고 체크섬 파일로 검증하는 WebAssembly 해시 도구",
  "version": "",
  "tags": [
    "React",
    "TypeScript",
    "WebAssembly",
    "Web Worker",
    "Hash",
    "Checksum"
  ],
  "status": "available",
  "entry": "index.html",
  "requiresCrossOriginIsolation": false
}
JSON
fi

node --input-type=module - "$OUT" "$SRC/package.json" <<'JS'
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, posix } from 'node:path';

const [out, pkgFile] = process.argv.slice(2);
const isFile = (rel) => statSync(join(out, rel), { throwIfNoEntry: false })?.isFile() ?? false;
const fail = (msg) => { throw new Error(`${msg} Check the Vite base ("./") in lab-03-hash.`); };

// Every same-origin URL in index.html must be relative and resolve to a file in the build.
const html = readFileSync(join(out, 'index.html'), 'utf8');
for (const tag of html.matchAll(/<(?:script|link|img|source)\b[^>]*>/gi)) {
  for (const [, d, s, u] of tag[0].matchAll(/\s(?:src|href)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi)) {
    const ref = d ?? s ?? u;
    if (/^[a-z][a-z0-9+.-]*:/i.test(ref) || ref.startsWith('//')) continue;
    if (ref.startsWith('/')) fail(`index.html uses root-absolute URL "${ref}".`);
    const rel = posix.normalize(decodeURIComponent(ref.split(/[?#]/)[0]));
    if (rel.startsWith('..') || !isFile(rel)) fail(`index.html asset "${ref}" is missing from the build.`);
  }
}

// Scripts (main bundle and the hash worker) must not point at the site root.
for (const file of readdirSync(join(out, 'assets')).filter((f) => f.endsWith('.js'))) {
  if (/["'`]\/assets\//.test(readFileSync(join(out, 'assets', file), 'utf8'))) {
    fail(`assets/${file} references root-absolute /assets.`);
  }
}

const metaFile = join(out, 'experiment.json');
const meta = JSON.parse(readFileSync(metaFile, 'utf8'));
const { version } = JSON.parse(readFileSync(pkgFile, 'utf8'));
if (typeof version !== 'string' || !version.trim()) throw new Error('Source package.json must have a version.');
if (meta.version !== version) {
  meta.version = version;
  writeFileSync(metaFile, JSON.stringify(meta, null, 2) + '\n');
}
JS

# Swap in the validated tree so old content-hashed assets are removed together.
if [[ -e "$DEST" ]]; then mv -T -- "$DEST" "$BACKUP"; fi
mv -T -- "$OUT" "$DEST"

rev="$(git -C "$SRC" rev-parse --short HEAD 2>/dev/null || echo unknown)"
size="$(find "$DEST" -type f -printf '%s\n' | awk '{ bytes += $1 } END { printf "%d files, %.0f bytes", NR, bytes }')"
echo "$NAME $rev -> public/experiments/$NAME ($size)"
