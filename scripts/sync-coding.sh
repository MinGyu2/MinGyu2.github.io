#!/usr/bin/env bash
# Builds the web-coding (WASM IDE) project and replaces public/coding/ with its dist,
# so it is served at https://mingyu2.github.io/coding/.
#
# Usage: bash scripts/sync-coding.sh
#   WEB_CODING_DIR=/path/to/web-coding bash scripts/sync-coding.sh   # other checkout
#   SKIP_BUILD=1 bash scripts/sync-coding.sh                        # copy existing dist only
#
# The old directory is removed first because build files carry content hashes;
# copying over it would leave stale assets behind.
set -euo pipefail

SRC="${WEB_CODING_DIR:-/home/nix/share/ai-prj/web-coding}"
ROOT="$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
DEST="$ROOT/public/coding"

[[ -f "$SRC/package.json" ]] || { echo "web-coding not found: $SRC" >&2; exit 1; }

if [[ -n "$(git -C "$SRC" status --porcelain 2>/dev/null)" ]]; then
  echo "warning: $SRC has uncommitted changes; the build will include them." >&2
fi

if [[ "${SKIP_BUILD:-}" != "1" ]]; then
  (cd "$SRC" && npm run build)
fi

[[ -f "$SRC/dist/index.html" && -f "$SRC/dist/sw.js" ]] || { echo "build output missing: $SRC/dist" >&2; exit 1; }

rm -rf -- "$DEST"
mkdir -p "$DEST"
cp -a "$SRC/dist/." "$DEST/"

rev="$(git -C "$SRC" rev-parse --short HEAD 2>/dev/null || echo unknown)"
echo "web-coding $rev -> public/coding ($(find "$DEST" -type f | wc -l) files, $(du -sh "$DEST" | cut -f1))"
