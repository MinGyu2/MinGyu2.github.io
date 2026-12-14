import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const project = process.env.GEUL_WEB_DIR || '/home/nix/share/ai-prj/geul-web';
const source = join(project, 'dist');
const parent = fileURLToPath(new URL('../public/experiments/', import.meta.url));
const dest = join(parent, 'geul-web');
const base = '/experiments/geul-web/';
const read = path => readFileSync(path, 'utf8');
const pkg = JSON.parse(read(join(project, 'package.json')));
if (pkg.name !== 'geul-web' || !existsSync(join(source, 'index.html'))) {
  throw new Error(`Build geul-web first: ${source}`);
}

const temp = mkdtempSync(join(parent, '.geul-web-'));
const next = join(temp, 'next');
const previous = join(temp, 'previous');
try {
  cpSync(source, next, { recursive: true, filter: path => !path.endsWith('.map') });
  // Vite's default base is "/". Workers and CSS also reference assets from the site root.
  let preload = false;
  let licenses = false;
  for (const name of readdirSync(next, { recursive: true })) {
    if (!/\.(html|js|css)$/.test(name)) continue;
    const path = join(next, name);
    let text = read(path).replace(/(["'`(])\/(?=assets\/|favicon\.svg|licenses\/)/g, '$1' + base);
    if (name.endsWith('.js')) {
      // The preload helper and the license dialog construct URLs at runtime.
      text = text.replace(/(return\s*["'`])\/(?=["'`]\s*\+)/g, (_, prefix) => {
        preload = true;
        return prefix + base;
      });
      text = text.replace(/(href:\s*`)\/(?=\$\{)/g, (_, prefix) => {
        licenses = true;
        return prefix + base;
      });
    }
    for (const [, file] of text.matchAll(/\/experiments\/geul-web\/(assets\/[\w.-]+|favicon\.svg)/g)) {
      if (!existsSync(join(next, file))) throw new Error(`Missing asset: ${file}`);
    }
    writeFileSync(path, text);
  }
  if (!preload || !licenses || !existsSync(join(next, 'licenses/index.html')) ||
      !read(join(next, 'index.html')).includes(`src="${base}assets/`)) {
    throw new Error('Unexpected geul-web build. Check Vite base and generated URLs before syncing.');
  }

  const metadata = JSON.parse(read(join(dest, 'experiment.json')));
  metadata.version = pkg.version;
  writeFileSync(join(next, 'experiment.json'), JSON.stringify(metadata, null, 2) + '\n');

  // Swap only after validation so obsolete hashed files disappear on each update.
  renameSync(dest, previous);
  try {
    renameSync(next, dest);
  } catch (error) {
    renameSync(previous, dest);
    throw error;
  }
  console.log(`geul-web ${pkg.version} → public${base}`);
} finally {
  if (existsSync(dest)) rmSync(temp, { recursive: true });
}
