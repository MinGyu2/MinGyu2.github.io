#!/usr/bin/env bash
# Builds the web-pdf project for the sub-path /experiments/web-pdf/ and replaces
# public/experiments/web-pdf/ with the result (Lab → 독립 실험 → Web PDF Tools).
#
# Usage: bash scripts/sync-web-pdf.sh
#   WEB_PDF_DIR=/path/to/web-pdf bash scripts/sync-web-pdf.sh   # other checkout
#
# Why not copy web-pdf/dist as-is: its default build uses base "/" (absolute /assets/...
# URLs and a router basename of "/"), which breaks under /experiments/web-pdf/. This script
# runs the project's own build with --base into a temporary folder, so web-pdf/dist is left
# untouched.
#
# - Source maps are not published (debugging only, several MB).
# - experiment.json (Lab card metadata) is preserved; only its "version" follows package.json.
# - Each client route (parsed from src/app/App.tsx) gets a copy of index.html, so reloading
#   a deep link such as /experiments/web-pdf/merge/ on GitHub Pages works instead of a 404.
set -euo pipefail

SRC="${WEB_PDF_DIR:-/home/nix/share/ai-prj/web-pdf}"
ROOT="$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
NAME="web-pdf"
BASE="/experiments/$NAME/"
DEST="$ROOT/public/experiments/$NAME"

[[ -f "$SRC/package.json" ]] || { echo "web-pdf not found: $SRC" >&2; exit 1; }

if [[ -n "$(git -C "$SRC" status --porcelain 2>/dev/null)" ]]; then
  echo "warning: $SRC has uncommitted changes; the build will include them." >&2
fi

OUT="$(mktemp -d)"
META_BAK="$(mktemp)"
trap 'rm -rf -- "$OUT" "$META_BAK"' EXIT

# npm appends the extra args to the last command of the script ("tsc -b && vite build").
(cd "$SRC" && npm run build -- --base="$BASE" --outDir="$OUT" --emptyOutDir --sourcemap=false)

[[ -f "$OUT/index.html" ]] || { echo "build output missing: $OUT/index.html" >&2; exit 1; }
if grep -qE '(src|href)="/(assets|favicon|theme-init)' "$OUT/index.html"; then
  echo "build still uses root-relative URLs; --base was not applied" >&2
  exit 1
fi
find "$OUT" -name '*.map' -type f -delete

# Deep-link fallbacks: one index.html copy per top-level route ("viewer", "merge", ...).
routes=()
if [[ -f "$SRC/src/app/App.tsx" ]]; then
  mapfile -t routes < <(grep -oE "path: '[a-z0-9-]+'" "$SRC/src/app/App.tsx" | sed -E "s/path: '(.*)'/\1/" | sort -u)
fi
[[ ${#routes[@]} -gt 0 ]] || echo "warning: no routes found in src/app/App.tsx; deep-link reloads will 404." >&2
for r in "${routes[@]}"; do
  [[ -e "$OUT/$r" ]] && { echo "warning: route '$r' clashes with a build file; skipped." >&2; continue; }
  mkdir -p "$OUT/$r"
  cp "$OUT/index.html" "$OUT/$r/index.html"
done

# Keep the Lab metadata across syncs (the old directory is removed because build files carry
# content hashes; copying over it would leave stale assets behind).
has_meta=0
if [[ -f "$DEST/experiment.json" ]]; then cp "$DEST/experiment.json" "$META_BAK"; has_meta=1; fi
rm -rf -- "$DEST"
mkdir -p "$DEST"
cp -a "$OUT/." "$DEST/"

if [[ $has_meta == 1 ]]; then
  cp "$META_BAK" "$DEST/experiment.json"
else
  cat > "$DEST/experiment.json" <<'JSON'
{
  "title": "Web PDF Tools",
  "description": "PDF 뷰어, 분할·병합·페이지 정리, PDF↔이미지 변환, 텍스트·정보 추출을 파일 업로드 없이 브라우저 안에서 처리하는 PDFium(WebAssembly) 기반 PDF 도구 모음",
  "tags": ["React", "TypeScript", "PDFium", "WebAssembly", "Web Worker", "PDF"],
  "status": "available",
  "entry": "index.html",
  "requiresCrossOriginIsolation": false
}
JSON
fi
node -e '
  const fs = require("fs");
  const [metaFile, pkgFile] = process.argv.slice(1);
  const meta = JSON.parse(fs.readFileSync(metaFile, "utf8"));
  const { version } = JSON.parse(fs.readFileSync(pkgFile, "utf8"));
  if (version && meta.version !== version) {
    // keep "version" right after "description" for readability
    const out = {};
    for (const [k, v] of Object.entries(meta)) { if (k !== "version") out[k] = v; if (k === "description") out.version = version; }
    if (!("version" in out)) out.version = version;
    fs.writeFileSync(metaFile, JSON.stringify(out, null, 2) + "\n");
  }
' "$DEST/experiment.json" "$SRC/package.json"

rev="$(git -C "$SRC" rev-parse --short HEAD 2>/dev/null || echo unknown)"
echo "web-pdf $rev -> public/experiments/$NAME ($(find "$DEST" -type f | wc -l) files, $(du -sh "$DEST" | cut -f1))"
