#!/usr/bin/env bash
# Copies the 사진분석 (EXIF·HUD) build into public/experiments/exif-hud/ (Lab → 독립 실험).
#
# Usage: bash scripts/sync-exif-hud.sh [--build]
#   npm run sync:exif-hud               # copy the existing 사진분석/dist
#   npm run sync:exif-hud -- --build    # run `npm run build` in 사진분석 first
#   EXIF_HUD_DIR=/path/to/checkout bash scripts/sync-exif-hud.sh
#
# The project builds with Vite base "./" (relative asset, worker and service-worker URLs),
# so dist works unchanged under /experiments/exif-hud/. This script only validates it:
# relative URLs in index.html, every precache-manifest.json file present, no symlinks.
# Source maps are not published. experiment.json (Lab card metadata) is preserved across
# syncs; only its "version" follows package.json. The old directory is replaced as a whole
# because build files carry content hashes.
set -euo pipefail

SRC="${EXIF_HUD_DIR:-/home/nix/share/ai-prj/사진분석}"
ROOT="$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
NAME="exif-hud"
DEST="$ROOT/public/experiments/$NAME"

build=0
case "$*" in
  "") ;;
  --build) build=1 ;;
  *) echo "Usage: $0 [--build]" >&2; exit 1 ;;
esac

[[ -f "$SRC/package.json" ]] || { echo "사진분석 not found: $SRC" >&2; exit 1; }
SRC="$(cd "$SRC" && pwd -P)"
node -e 'process.exit(JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).name === "exif-hud" ? 0 : 1)' \
  "$SRC/package.json" || { echo "$SRC/package.json is not the exif-hud project" >&2; exit 1; }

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
  "title": "EXIF·HUD 사진 분석",
  "description": "사진을 업로드하지 않고 브라우저 안에서 EXIF·XMP·IPTC 메타데이터를 분석·편집하고 GPS 등 개인정보 태그를 삭제하는 ExifTool(WebAssembly) 기반 도구",
  "version": "",
  "tags": [
    "React",
    "TypeScript",
    "ExifTool",
    "WebAssembly",
    "Web Worker",
    "EXIF"
  ],
  "status": "available",
  "entry": "index.html",
  "requiresCrossOriginIsolation": false
}
JSON
fi

node --input-type=module - "$OUT" "$SRC/package.json" <<'JS'
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, posix } from 'node:path';

const [out, pkgFile] = process.argv.slice(2);
const isFile = (rel) => statSync(join(out, rel), { throwIfNoEntry: false })?.isFile() ?? false;
const fail = (msg) => { throw new Error(`${msg} Check the Vite base ("./") in 사진분석.`); };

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

// The service worker precaches these files at install; a missing one breaks offline mode.
if (!isFile('sw.js')) fail('sw.js is missing from the build.');
const { required, extra = [] } = JSON.parse(readFileSync(join(out, 'precache-manifest.json'), 'utf8'));
for (const rel of [required.main, required.worker, ...required.css, ...extra]) {
  if (!isFile(rel)) fail(`precache-manifest.json lists missing file "${rel}".`);
}
for (const file of [required.main, required.worker]) {
  if (/["'`]\/(?:assets\/|sw\.js)/.test(readFileSync(join(out, file), 'utf8'))) {
    fail(`${file} references root-absolute /assets or /sw.js.`);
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
