#!/usr/bin/env bash
# Builds Image to Text for /experiments/image-to-text/ and replaces its Lab directory.
#
# Usage: bash scripts/sync-image-to-text.sh [--watch]
#   IMAGE_TO_TEXT_DIR=/path/to/image-to-text bash scripts/sync-image-to-text.sh
#   SKIP_BUILD=1 bash scripts/sync-image-to-text.sh  # requires a subpath-safe dist
set -euo pipefail

SRC="${IMAGE_TO_TEXT_DIR:-/home/nix/share/ai-prj/image-to-text}"
ROOT="$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
NAME="image-to-text"
BASE="/experiments/$NAME/"
DEST="$ROOT/public/experiments/$NAME"

[[ -f "$SRC/package.json" ]] || { echo "image-to-text not found: $SRC" >&2; exit 1; }
SRC="$(cd "$SRC" && pwd -P)"
if [[ $# == 1 && "$1" == "--watch" ]]; then
  exec node "$ROOT/scripts/watch-image-to-text.mjs" "$SRC"
fi
[[ $# == 0 ]] || { echo "Usage: $0 [--watch]" >&2; exit 1; }

# Serialize one-off and watched syncs using the stable parent directory.
exec 9<"$(dirname "$DEST")"
flock 9

if [[ -n "$(git --no-optional-locks -C "$SRC" status --porcelain 2>/dev/null)" ]]; then
  echo "warning: $SRC has uncommitted changes." >&2
fi

WORK="$(mktemp -d "$ROOT/.$NAME.XXXXXX")"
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

if [[ "${SKIP_BUILD:-}" == 1 ]]; then
  [[ -f "$SRC/dist/index.html" ]] || { echo "build output missing: $SRC/dist/index.html" >&2; exit 1; }
  cp -a "$SRC/dist" "$OUT"
else
  # Run the Vite part of npm run build. The native loader and temporary outDir
  # keep Vite config artifacts and TypeScript build caches out of the source tree.
  (cd "$SRC" && node node_modules/vite/bin/vite.js build --configLoader native \
    --base="$BASE" --outDir="$OUT" --emptyOutDir --sourcemap=false)
fi

[[ -f "$OUT/index.html" ]] || { echo "build output missing: $OUT/index.html" >&2; exit 1; }
[[ -z "$(find "$OUT" -type l -print -quit)" ]] || { echo "Build output contains symlinks." >&2; exit 1; }
find "$OUT" -type f -name '*.map' -delete

# This single-page app has no client-side routes that need deep-link fallbacks.
if [[ -f "$DEST/experiment.json" ]]; then
  cp "$DEST/experiment.json" "$OUT/experiment.json"
else
  cat > "$OUT/experiment.json" <<'JSON'
{
  "title": "Image to Text",
  "description": "브라우저에서 이미지 속 한글·영어·일본어를 인식하고 이미지 위에서 바로 선택할 수 있는 OCR 도구",
  "version": "",
  "tags": [
    "React",
    "TypeScript",
    "Tesseract.js",
    "WebAssembly",
    "Web Worker",
    "OCR"
  ],
  "status": "available",
  "entry": "index.html",
  "requiresCrossOriginIsolation": false
}
JSON
fi

node --input-type=module - "$OUT" "$BASE" "$SRC/package.json" <<'JS'
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, posix } from 'node:path';

const [out, base, pkgFile] = process.argv.slice(2);
const html = readFileSync(join(out, 'index.html'), 'utf8');
const pageUrl = new URL(base, 'https://experiment.invalid');
for (const tag of html.matchAll(/<(?:script|link|img|source|audio|video|track)\b[^>]*>/gi)) {
  for (const [, double, single, unquoted] of tag[0].matchAll(/\s(?:src|href|poster)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi)) {
    const ref = double ?? single ?? unquoted;
    const url = new URL(ref, pageUrl);
    if (url.origin !== pageUrl.origin) continue;
    const path = posix.normalize(decodeURIComponent(url.pathname));
    if (!path.startsWith(base) || !statSync(join(out, path.slice(base.length)), { throwIfNoEntry: false })?.isFile()) {
      throw new Error(`index.html asset "${ref}" does not resolve inside ${base}. Rebuild with --base=${base}.`);
    }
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
