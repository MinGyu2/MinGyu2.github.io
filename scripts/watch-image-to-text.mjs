import { spawn } from 'node:child_process';
import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const [source] = process.argv.slice(2);
const skipBuild = process.env.SKIP_BUILD === '1';
const script = fileURLToPath(new URL('./sync-image-to-text.sh', import.meta.url));
const ignored = new Set(['node_modules', '.git', 'dist']);
const pollMs = 250;
const debounceMs = 500;

// Poll file metadata so atomic saves and directory replacements are detected,
// while dependency and Git internals are skipped before traversal.
function snapshot(path, paths) {
  const info = statSync(path, { bigint: true, throwIfNoEntry: false });
  if (!info) return;
  if (info.isFile()) {
    paths.push([path, info.mtimeNs.toString(), info.ctimeNs.toString(), info.size.toString()]);
  } else if (info.isDirectory()) {
    for (const entry of readdirSync(path, { withFileTypes: true })) {
      if (!ignored.has(entry.name) && !entry.isSymbolicLink()) snapshot(join(path, entry.name), paths);
    }
  }
}

function sourceState() {
  const paths = [];
  if (skipBuild) {
    snapshot(join(source, 'package.json'), paths);
    snapshot(join(source, 'dist'), paths);
  } else {
    snapshot(source, paths);
  }
  return JSON.stringify(paths.sort());
}

let child;
let stopped = false;
let pendingSince;
let previous = sourceState();

function sync() {
  child = spawn('bash', [script], {
    env: { ...process.env, IMAGE_TO_TEXT_DIR: source },
    stdio: 'inherit',
  });
  child.once('error', (error) => console.error(`Could not start sync: ${error.message}`));
  child.once('close', (code, signal) => {
    child = undefined;
    if (!stopped && code !== 0) console.error(`Sync failed (${signal ?? code}). Watching for the next change.`);
  });
}

const timer = setInterval(() => {
  try {
    const current = sourceState();
    if (current !== previous) {
      previous = current;
      pendingSince = Date.now();
    }
  } catch (error) {
    // A directory can disappear between stat and readdir during a save.
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return;
    console.error(`Could not scan ${source}: ${error.message}`);
    process.exitCode = 1;
    stop();
    return;
  }
  if (!child && pendingSince !== undefined && Date.now() - pendingSince >= debounceMs) {
    pendingSince = undefined;
    sync();
  }
}, pollMs);

function stop() {
  stopped = true;
  clearInterval(timer);
  if (child) console.log('Finishing the active sync before stopping.');
}

process.on('SIGINT', stop);
process.on('SIGTERM', stop);
console.log(`Watching ${source}${skipBuild ? '/dist and package.json' : ''} for Image to Text updates.`);
sync();
