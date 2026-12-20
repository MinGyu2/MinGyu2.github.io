#!/usr/bin/env bash
# Builds audio2text (텍스트 변환) into public/experiments/audio-to-text/ (Lab → 독립 실험).
#
# Usage: bash scripts/sync-audio-to-text.sh
#   npm run sync:audio-to-text
#   AUDIO_TO_TEXT_DIR=/path/to/checkout bash scripts/sync-audio-to-text.sh
#
# The app derives its service-worker scope, caches and virtual ai/ URLs from an absolute Vite
# base, so the project's own dist (base "/") cannot be copied. This script always builds with
# VITE_BASE=/experiments/audio-to-text/ into a work directory; the project's dist is untouched.
# AI models are not published: the "remote" build downloads them from jsDelivr/Hugging Face.
# experiment.json (Lab card metadata) is preserved across syncs. The old directory is replaced
# as a whole because build files carry content hashes.
set -euo pipefail

SRC="${AUDIO_TO_TEXT_DIR:-/home/nix/share/ai-prj/audio2text}"
ROOT="$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
NAME="audio-to-text"
DEST="$ROOT/public/experiments/$NAME"
BASE="/experiments/$NAME/"

[[ $# == 0 ]] || { echo "Usage: $0" >&2; exit 1; }

[[ -f "$SRC/package.json" ]] || { echo "audio2text not found: $SRC" >&2; exit 1; }
SRC="$(cd "$SRC" && pwd -P)"
node -e 'process.exit(JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).name === "sori-local" ? 0 : 1)' \
  "$SRC/package.json" || { echo "$SRC/package.json is not the sori-local project" >&2; exit 1; }

if [[ -n "$(git --no-optional-locks -C "$SRC" status --porcelain 2>/dev/null)" ]]; then
  echo "warning: $SRC has uncommitted changes." >&2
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

# Same steps as the project's `npm run build`, with another base and output directory.
(
  cd "$SRC"
  export VITE_BASE="$BASE" VITE_ASSET_SOURCE=remote
  npm run typecheck
  npx --no-install vite build --outDir "$OUT" --emptyOutDir
  node scripts/shell.mjs "$OUT"
)

[[ -z "$(find "$OUT" -type l -print -quit)" ]] || { echo "Build output contains symlinks." >&2; exit 1; }
[[ ! -e "$OUT/payload" ]] || { echo "Build output contains AI model files (payload/)." >&2; exit 1; }
[[ -z "$(find "$OUT" -type f -name '*.map' -print -quit)" ]] || { echo "Build output contains source maps, which sw.js would precache." >&2; exit 1; }

if [[ -f "$DEST/experiment.json" ]]; then
  cp "$DEST/experiment.json" "$OUT/experiment.json"
else
  cat > "$OUT/experiment.json" <<'JSON'
{
  "title": "음성 텍스트 변환",
  "description": "녹음 파일을 업로드하지 않고 브라우저 안에서 Whisper(WebAssembly)로 텍스트로 변환하고 화자를 구분해 검토·편집하는 도구. 첫 실행 때 AI 모델을 내려받은 뒤에는 오프라인으로 동작",
  "tags": [
    "React",
    "TypeScript",
    "Whisper",
    "ONNX Runtime",
    "WebAssembly",
    "Web Worker"
  ],
  "status": "available",
  "entry": "index.html",
  "requiresCrossOriginIsolation": false
}
JSON
fi

node --input-type=module - "$OUT" "$BASE" <<'JS'
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const [out, base] = process.argv.slice(2);
const isFile = (rel) => statSync(join(out, rel), { throwIfNoEntry: false })?.isFile() ?? false;

// Every same-origin URL in index.html must be under the base and resolve to a file in the build.
const html = readFileSync(join(out, 'index.html'), 'utf8');
let refs = 0;
for (const tag of html.matchAll(/<(?:script|link|img|source)\b[^>]*>/gi)) {
  for (const [, d, s, u] of tag[0].matchAll(/\s(?:src|href)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi)) {
    const ref = d ?? s ?? u;
    if (/^[a-z][a-z0-9+.-]*:/i.test(ref) || ref.startsWith('//')) continue;
    if (!ref.startsWith(base)) throw new Error(`index.html URL "${ref}" is not under ${base}.`);
    const rel = decodeURIComponent(ref.slice(base.length).split(/[?#]/)[0]);
    if (!isFile(rel)) throw new Error(`index.html asset "${ref}" is missing from the build.`);
    refs++;
  }
}
if (!refs) throw new Error('index.html references no assets.');

// The service worker precaches these files at install; a missing one breaks installation.
const [, files] = readFileSync(join(out, 'sw.js'), 'utf8').match(/^Object\.assign\(self,\{"shellFiles":(\[[^\]]*\])/) ?? [];
if (!files) throw new Error('sw.js has no shellFiles list.');
for (const rel of JSON.parse(files)) {
  if (!isFile(rel)) throw new Error(`sw.js precaches missing file "${rel}".`);
}
JS

# Swap in the validated tree so old content-hashed assets are removed together.
if [[ -e "$DEST" ]]; then mv -T -- "$DEST" "$BACKUP"; fi
mv -T -- "$OUT" "$DEST"

rev="$(git -C "$SRC" rev-parse --short HEAD 2>/dev/null || echo unknown)"
size="$(find "$DEST" -type f -printf '%s\n' | awk '{ bytes += $1 } END { printf "%d files, %.0f bytes", NR, bytes }')"
echo "$NAME $rev -> public/experiments/$NAME ($size)"
