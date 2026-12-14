#!/usr/bin/env node
/**
 * Browser regression suite (Chrome DevTools Protocol over Node 24's built-in WebSocket/fetch).
 * Run after `npm run build` (`npm run test:browser`). Requires Chrome/Chromium on PATH or CHROME_BIN.
 *
 * Covers the key interactive edge cases:
 *  1. Search: Enter queued while searching is cancelled when the query is cleared
 *  2. Search: Pagefind + static index both failing shows retry UI and recovers on retry
 *  3. Archive: filter + "더 보기" + scroll restored via back link
 *  4. Archive: visiting another article from Home does not inherit stale list state
 *  5. Article: TOC hash navigation + reset + browser back/forward restores code collapse state
 *  6. Code: per-block wrap & expand reset cleanly on "기본값 복원"
 *  7. Image viewer: zoomed image click keeps dialog open, backdrop closes, Ctrl shortcuts ignored, small image max fit
 *  8. Image viewer (mobile touch 390x844): double-tap toggles zoom once without dblclick bounce-back
 *  9. Reader settings: min/max focus preservation, Escape close, 22px heading hierarchy
 * 10. Print: code blocks wrap without horizontal overflow at 720px and PDF exports cleanly
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';

const DIST = 'dist';
if (!fs.existsSync(path.join(DIST, 'index.html'))) {
  console.error('dist/ not found — run `npm run build` first.');
  process.exit(1);
}

function findChrome() {
  if (process.env.CHROME_BIN) return process.env.CHROME_BIN;
  for (const bin of ['google-chrome', 'chromium', 'chromium-browser']) {
    try {
      return execFileSync('which', [bin], { encoding: 'utf8' }).trim();
    } catch {
      /* try next */
    }
  }
  return null;
}

const chromeBin = findChrome();
if (!chromeBin) {
  console.error('Chrome/Chromium not found on PATH (set CHROME_BIN to run browser tests).');
  process.exit(1);
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.woff2': 'font/woff2',
  '.json': 'application/json; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.wasm': 'application/wasm',
};

let delaySearchMs = 0;
let failSearch = false;

const server = http.createServer((req, res) => {
  const urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
  if (failSearch && (urlPath === '/search-index.json' || urlPath.startsWith('/pagefind/'))) {
    res.writeHead(500);
    res.end('Simulated search failure');
    return;
  }
  const sendFile = () => {
    let file = path.join(DIST, urlPath);
    if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, 'index.html');
    if (!fs.existsSync(file)) {
      res.writeHead(404);
      res.end('Not found');
      return;
    }
    const ext = path.extname(file);
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  };
  if (delaySearchMs > 0 && (urlPath === '/search-index.json' || urlPath.startsWith('/pagefind/'))) {
    setTimeout(sendFile, delaySearchMs);
  } else {
    sendFile();
  }
});

await new Promise((r) => server.listen(0, '127.0.0.1', r));
const { port } = server.address();
const BASE = `http://127.0.0.1:${port}`;
const userDataDir = mkdtempSync(path.join(tmpdir(), 'arc-browser-test-'));

const chrome = spawn(
  chromeBin,
  [
    '--headless=new',
    '--remote-debugging-port=0',
    `--user-data-dir=${userDataDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-gpu',
    '--window-size=1440,900',
    'about:blank',
  ],
  { stdio: ['ignore', 'pipe', 'pipe'] },
);

const debugPort = await new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error('Chrome startup timeout')), 15000);
  chrome.stderr.on('data', (chunk) => {
    const m = /DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//.exec(chunk.toString());
    if (m) {
      clearTimeout(timer);
      resolve(Number(m[1]));
    }
  });
});

const targets = await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json();
const pageTarget = targets.find((t) => t.type === 'page') || targets[0];
const ws = new WebSocket(pageTarget.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener('open', r, { once: true }));

let msgId = 0;
const pending = new Map();
ws.addEventListener('message', (ev) => {
  const msg = JSON.parse(ev.data);
  if (!msg.id) return;
  const p = pending.get(msg.id);
  if (!p) return;
  pending.delete(msg.id);
  if (msg.error) p.reject(new Error(msg.error.message));
  else p.resolve(msg.result);
});

const send = (method, params = {}) =>
  new Promise((resolve, reject) => {
    const id = ++msgId;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });

const evalJs = async (expression) => {
  const res = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (res.exceptionDetails) {
    throw new Error(res.exceptionDetails.text + ': ' + JSON.stringify(res.exceptionDetails.exception));
  }
  return res.result?.value;
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const waitFor = async (fnExpr, timeoutMs = 6000) => {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await evalJs(fnExpr)) return true;
    await sleep(50);
  }
  return false;
};

async function navigate(url) {
  await send('Page.navigate', { url });
  await waitFor(`document.readyState === 'complete'`);
  await sleep(250);
}

let failures = 0;
const check = (cond, label, detail = '') => {
  if (!cond) failures++;
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}${detail ? ` (${detail})` : ''}`);
};

try {
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });

  // 1. Search: Enter while searching, then clear query -> must not navigate
  await navigate(`${BASE}/`);
  delaySearchMs = 400;
  await evalJs(`document.querySelector('[data-search-open]').click()`);
  await evalJs(`(() => {
    const input = document.getElementById('search-input');
    input.value = 'Incus';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    input.value = '';
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await sleep(700);
  delaySearchMs = 0;
  const stayedHome = await evalJs(`location.pathname === '/'`);
  check(stayedHome, 'Search: Enter queued before clearing input does not navigate');

  // 2. Search: Pagefind + static index both fail -> retry UI shown & recovers on retry
  await navigate(`${BASE}/`);
  failSearch = true;
  await evalJs(`document.querySelector('[data-search-open]').click()`);
  await evalJs(`(() => {
    const input = document.getElementById('search-input');
    input.value = 'Incus';
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  const retryVisible = await waitFor(`!document.getElementById('search-retry').hidden && document.getElementById('search-status').textContent.length > 0`);
  failSearch = false;
  await evalJs(`document.getElementById('search-retry').click()`);
  const recovered = await waitFor(`document.getElementById('search-retry').hidden && document.querySelectorAll('#search-results [role="option"]').length > 0`);
  check(retryVisible && recovered, 'Search: dual failure shows retry button and recovers on retry', `retry=${retryVisible}, recovered=${recovered}`);

  // 3. Archive: filter + "더 보기" + scroll restored via back link
  await navigate(`${BASE}/posts/`);
  await evalJs(`(() => {
    document.querySelector('[data-filter-module="security"]').click();
    const more = document.getElementById('log-more');
    if (more && !more.hidden) more.click();
    window.scrollTo(0, 500);
  })()`);
  await sleep(150);
  const clickedPostHref = await evalJs(`(() => {
    const a = document.querySelector('#log-list li:not([hidden]) a.post-card-link');
    const href = a.getAttribute('href');
    a.click();
    return href;
  })()`);
  await waitFor(`document.readyState === 'complete' && !!document.querySelector('[data-back-link]')`);
  await sleep(150);
  const backHref = await evalJs(`document.querySelector('[data-back-link]')?.getAttribute('href')`);
  await evalJs(`document.querySelector('[data-back-link]').click()`);
  await waitFor(`document.readyState === 'complete' && location.pathname === '/posts/' && !!document.getElementById('log-list')`);
  await sleep(300);
  const restoredArchive = await evalJs(`(() => ({
    search: location.search,
    visible: document.querySelectorAll('#log-list li:not([hidden])').length,
    scrollY: Math.round(window.scrollY),
  }))()`);
  check(
    backHref === '/posts/?module=security' &&
      restoredArchive.search === '?module=security' &&
      restoredArchive.visible > 20 &&
      restoredArchive.scrollY >= 300,
    'Archive: filter, revealed count, and scroll restored through back link',
    JSON.stringify({ backHref, clickedPostHref, ...restoredArchive }),
  );

  // 4. Archive: visiting another article from Home does not inherit stale list state
  await navigate(`${BASE}/`);
  await evalJs(`(() => {
    const links = [...document.querySelectorAll('a.post-card-link')];
    (links[1] || links[0]).click();
  })()`);
  await waitFor(`document.readyState === 'complete' && !!document.querySelector('[data-back-link]')`);
  await sleep(150);
  const homeBackHref = await evalJs(`document.querySelector('[data-back-link]')?.getAttribute('href')`);
  check(homeBackHref === '/posts/', 'Archive: article opened from Home keeps plain /posts/ back link', homeBackHref);

  // 5 & 6. Article: TOC hash navigation + reset + browser back/forward syncs code collapse & wrap
  const codePostUrl = `${BASE}/${encodeURIComponent('웹서버개발19비회원게시판')}/`;
  await navigate(codePostUrl);
  const tocHref = await evalJs(`document.querySelector('.toc-desktop a[href^="#"]')?.getAttribute('href')`);
  // Expand first collapsible code block and wrap first code block
  await evalJs(`(() => {
    const figures = [...document.querySelectorAll('figure.code-block')];
    figures[0].querySelector('.code-tools button:first-child').click();
    const col = figures.find((f) => f.classList.contains('is-collapsible'));
    col.querySelector('.code-expand').click();
  })()`);
  await sleep(100);
  // Navigate to TOC hash entry
  await evalJs(`document.querySelector('.toc-desktop a[href="' + ${JSON.stringify(tocHref)} + '"]').click()`);
  await sleep(150);
  const afterToc = await evalJs(`(() => ({
    hash: location.hash,
    collapsed: document.querySelector('figure.code-block.is-collapsible').classList.contains('is-collapsed'),
    codeOpen: history.state?.codeOpen,
  }))()`);
  // Reset in reader settings on the hash entry
  await evalJs(`(() => {
    document.getElementById('reader-settings-btn').click();
    document.querySelector('[data-rs="reset"]').click();
  })()`);
  await sleep(100);
  const afterReset = await evalJs(`(() => ({
    wrapped: document.querySelector('figure.code-block pre').classList.contains('is-wrapped'),
    collapsed: document.querySelector('figure.code-block.is-collapsible').classList.contains('is-collapsed'),
    codeOpen: history.state?.codeOpen,
  }))()`);
  // Browser Back -> should restore [0] expanded!
  await evalJs(`history.back()`);
  await sleep(200);
  const afterBack = await evalJs(`(() => ({
    hash: location.hash,
    collapsed: document.querySelector('figure.code-block.is-collapsible').classList.contains('is-collapsed'),
    codeOpen: history.state?.codeOpen,
  }))()`);
  // Browser Forward -> should restore [] collapsed!
  await evalJs(`history.forward()`);
  await sleep(200);
  const afterForward = await evalJs(`(() => ({
    hash: location.hash,
    collapsed: document.querySelector('figure.code-block.is-collapsible').classList.contains('is-collapsed'),
    codeOpen: history.state?.codeOpen,
  }))()`);
  check(
    afterToc.collapsed === false &&
      JSON.stringify(afterToc.codeOpen) === '[0]' &&
      afterReset.wrapped === false &&
      afterReset.collapsed === true &&
      JSON.stringify(afterReset.codeOpen) === '[]' &&
      afterBack.hash === '' &&
      afterBack.collapsed === false &&
      JSON.stringify(afterBack.codeOpen) === '[0]' &&
      afterForward.hash &&
      decodeURIComponent(afterForward.hash) === tocHref &&
      afterForward.collapsed === true &&
      JSON.stringify(afterForward.codeOpen) === '[]',
    'Article & Code: TOC navigation + reset + back/forward stays in sync',
    JSON.stringify({ afterToc, afterReset, afterBack, afterForward }),
  );

  // 5b. Entering without touching code -> TOC -> expand on hash entry -> Back collapses
  await navigate(codePostUrl);
  await evalJs(`document.querySelector('.toc-desktop a[href="' + ${JSON.stringify(tocHref)} + '"]').click()`);
  await sleep(100);
  await evalJs(`document.querySelector('figure.code-block.is-collapsible .code-expand').click()`);
  await sleep(100);
  const expandedOnSecond = await evalJs(`!document.querySelector('figure.code-block.is-collapsible').classList.contains('is-collapsed')`);
  await evalJs(`history.back()`);
  await sleep(150);
  const collapsedBackOnFirst = await evalJs(`document.querySelector('figure.code-block.is-collapsible').classList.contains('is-collapsed')`);
  check(expandedOnSecond && collapsedBackOnFirst, 'Article & Code: Back to untouched initial entry collapses code opened on hash entry');

  // 9. Reader settings: 22px heading hierarchy + 16px/22px focus preservation + Escape close
  const rsCheck = await evalJs(`(() => {
    document.getElementById('reader-settings-btn').click();
    const prose = document.querySelector('[data-article-content]');
    const larger = document.querySelector('[data-rs="larger"]');
    const smaller = document.querySelector('[data-rs="smaller"]');
    larger.focus();
    for (let i = 0; i < 4; i++) larger.click();
    const atMaxFocus = document.activeElement?.getAttribute?.('data-rs');
    const sizes22 = {
      body: parseFloat(getComputedStyle(prose).fontSize),
      h2: parseFloat(getComputedStyle(prose.querySelector('h2')).fontSize),
      h3: parseFloat(getComputedStyle(prose.querySelector('h3')).fontSize),
      h4: parseFloat(getComputedStyle(prose.querySelector('h4')).fontSize),
    };
    document.querySelector('[data-rs="reset"]').click();
    smaller.focus();
    for (let i = 0; i < 2; i++) smaller.click();
    const atMinFocus = document.activeElement?.getAttribute?.('data-rs');
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    const closed1 = document.getElementById('reader-settings').hidden;
    // Reopen at 16px: must skip disabled smaller button
    document.getElementById('reader-settings-btn').click();
    const reopenFocus = document.activeElement?.getAttribute?.('data-rs');
    const reopenDisabled = document.activeElement?.disabled;
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    const closed2 = document.getElementById('reader-settings').hidden;
    const returned = document.activeElement?.id === 'reader-settings-btn';
    // Clean up prefs
    document.getElementById('reader-settings-btn').click();
    document.querySelector('[data-rs="reset"]').click();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    return { atMaxFocus, sizes22, atMinFocus, closed1, reopenFocus, reopenDisabled, closed2, returned };
  })()`);
  check(
    rsCheck.atMaxFocus === 'smaller' &&
      rsCheck.atMinFocus === 'larger' &&
      rsCheck.sizes22.body === 22 &&
      rsCheck.sizes22.h2 > rsCheck.sizes22.h3 &&
      rsCheck.sizes22.h3 > rsCheck.sizes22.h4 &&
      rsCheck.sizes22.h4 > rsCheck.sizes22.body &&
      rsCheck.closed1 &&
      rsCheck.reopenFocus === 'larger' &&
      rsCheck.reopenDisabled === false &&
      rsCheck.closed2 &&
      rsCheck.returned,
    'Reader settings: 22px heading hierarchy, min/max focus preservation, Escape close',
    JSON.stringify(rsCheck),
  );

  // 10. Print: code blocks do not overflow horizontally at 720px & PDF exports
  await send('Emulation.setDeviceMetricsOverride', { width: 720, height: 900, deviceScaleFactor: 1, mobile: false });
  await send('Emulation.setEmulatedMedia', { media: 'print' });
  await sleep(150);
  const printOverflow = await evalJs(`(() => {
    const proseRect = document.querySelector('.article-prose').getBoundingClientRect();
    const pres = [...document.querySelectorAll('.article-prose pre.astro-code')];
    return {
      total: pres.length,
      bad: pres.filter((p) => p.scrollWidth > p.clientWidth + 1 || p.getBoundingClientRect().right > proseRect.right + 1).length,
    };
  })()`);
  const pdf = await send('Page.printToPDF', { printBackground: true });
  check(printOverflow.total > 0 && printOverflow.bad === 0 && pdf.data.length > 1000, 'Print: zero code overflow at 720px and PDF exports', JSON.stringify(printOverflow));

  // Reset media/viewport for image viewer tests
  await send('Emulation.setEmulatedMedia', { media: '' });
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });

  // 7. Image viewer desktop: zoomed click keeps open, Ctrl shortcuts ignored, backdrop closes, small image max fit
  const imgUrl = codePostUrl;
  await navigate(imgUrl);
  await evalJs(`(async () => {
    const img = document.querySelector('[data-article-content] img[data-zoomable]');
    img.loading = 'eager';
    img.src = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="1200"><rect width="1600" height="1200" fill="#123456"/></svg>');
    await new Promise((r) => { if (img.complete) r(); else { img.onload = r; img.onerror = r; } });
    img.click();
  })()`);
  await sleep(250);
  await evalJs(`document.querySelector('[data-iv="in"]').click()`);
  await sleep(100);
  const ivCenter = await evalJs(`(() => {
    const r = document.querySelector('.iv-stage img').getBoundingClientRect();
    const sr = document.querySelector('.iv-stage').getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, bx: sr.left + 4, by: sr.top + 4, scale: document.querySelector('.iv-scale').textContent };
  })()`);
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: ivCenter.x, y: ivCenter.y, button: 'left', clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: ivCenter.x, y: ivCenter.y, button: 'left', clickCount: 1 });
  await sleep(150);
  const keptOpen = await evalJs(`document.querySelector('dialog.image-viewer').open`);
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: '=', code: 'Equal', modifiers: 2 });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: '=', code: 'Equal', modifiers: 2 });
  await sleep(50);
  const ctrlUnchanged = (await evalJs(`document.querySelector('.iv-scale').textContent`)) === ivCenter.scale;
  // Reset to fit ('0') so empty stage backdrop around the image is exposed, then click backdrop
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: '0', code: 'Digit0', modifiers: 0 });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: '0', code: 'Digit0', modifiers: 0 });
  await sleep(100);
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: ivCenter.bx, y: ivCenter.by, button: 'left', clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: ivCenter.bx, y: ivCenter.by, button: 'left', clickCount: 1 });
  await sleep(150);
  const closedOnBackdrop = !(await evalJs(`document.querySelector('dialog.image-viewer').open`));

  await evalJs(`(async () => {
    const img = document.querySelector('[data-article-content] img[data-zoomable]');
    img.loading = 'eager';
    img.src = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="120" height="80"><rect width="120" height="80" fill="#654321"/></svg>');
    await new Promise((r) => { if (img.complete) r(); else { img.onload = r; img.onerror = r; } });
    img.click();
  })()`);
  await sleep(250);
  const smallFit = await evalJs(`(() => ({
    scale: document.querySelector('.iv-scale').textContent,
    next: document.querySelector('[data-iv="toggle"]').dataset.next,
  }))()`);
  await evalJs(`document.querySelector('[data-iv="close"]').click()`);
  check(
    keptOpen && ctrlUnchanged && closedOnBackdrop && smallFit.scale === '400%' && smallFit.next === 'one',
    'Image viewer (desktop): zoomed click, Ctrl shortcuts, backdrop close, small image max fit',
    JSON.stringify({ keptOpen, ctrlUnchanged, closedOnBackdrop, smallFit }),
  );

  // 8. Image viewer (mobile touch 390x844): double-tap toggles once without dblclick bounce-back
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await send('Emulation.setTouchEmulationEnabled', { enabled: true });
  await navigate(imgUrl);
  await evalJs(`(async () => {
    const img = document.querySelector('[data-article-content] img[data-zoomable]');
    img.loading = 'eager';
    img.src = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="1200"><rect width="1600" height="1200" fill="#123456"/></svg>');
    await new Promise((r) => { if (img.complete) r(); else { img.onload = r; img.onerror = r; } });
    img.click();
  })()`);
  await sleep(300);
  const mobBefore = await evalJs(`(() => {
    const r = document.querySelector('.iv-stage img').getBoundingClientRect();
    return { scale: document.querySelector('.iv-scale').textContent, x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
  })()`);

  const tap = async (x, y) => {
    await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y, id: 1 }] });
    await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  };
  await tap(mobBefore.x, mobBefore.y);
  await sleep(120);
  await tap(mobBefore.x, mobBefore.y);
  await sleep(350);
  const mobAfterFirst = await evalJs(`document.querySelector('.iv-scale').textContent`);

  await tap(mobBefore.x, mobBefore.y);
  await sleep(120);
  await tap(mobBefore.x, mobBefore.y);
  await sleep(350);
  const mobAfterSecond = await evalJs(`document.querySelector('.iv-scale').textContent`);
  check(
    mobBefore.scale !== '100%' && mobAfterFirst === '100%' && mobAfterSecond === mobBefore.scale,
    'Image viewer (mobile touch): double-tap zooms to 100% and back once without dblclick bounce',
    `${mobBefore.scale} -> ${mobAfterFirst} -> ${mobAfterSecond}`,
  );
} finally {
  ws.close();
  chrome.kill('SIGKILL');
  server.close();
  rmSync(userDataDir, { recursive: true, force: true });
}

console.log(failures ? `\n${failures} browser test(s) FAILED` : '\nbrowser tests verified');
process.exit(failures ? 1 : 0);
