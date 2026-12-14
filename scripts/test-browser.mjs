#!/usr/bin/env node
/**
 * Browser regression suite (Chrome DevTools Protocol over Node 24's built-in WebSocket/fetch).
 * Run after `npm run build` (`npm run test:browser`). Requires Chrome/Chromium on PATH or CHROME_BIN.
 *
 * Covers the key interactive edge cases:
 *  1. Search: Enter queued while searching is cancelled when the query is cleared (from /posts/)
 *  2. Search: Pagefind + static index both failing shows retry UI and recovers full-text LOG + TAG results
 *  3. Archive: filter + "더 보기" + 21st+ post + exact scroll restored via back link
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

const DIST_ROOT = path.resolve('dist');
if (!fs.existsSync(path.join(DIST_ROOT, 'index.html'))) {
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
let delayedSearchServed = 0;

function resolveDistFile(urlPath) {
  const rel = urlPath.replace(/^\/+/, '');
  let candidate = path.resolve(DIST_ROOT, rel);
  if (candidate !== DIST_ROOT && !candidate.startsWith(DIST_ROOT + path.sep)) return null;
  if (fs.existsSync(candidate) && fs.statSync(candidate).isDirectory()) {
    candidate = path.resolve(candidate, 'index.html');
    if (!candidate.startsWith(DIST_ROOT + path.sep)) return null;
  }
  return candidate;
}

let server = null;
let userDataDir = null;
let chrome = null;
let ws = null;
let msgId = 0;
const pending = new Map();

const rejectPending = (err) => {
  for (const [, p] of pending) p.reject(err);
  pending.clear();
};

async function cleanup() {
  rejectPending(new Error('Browser test cleanup'));
  if (ws) {
    try {
      ws.close();
    } catch {
      /* ignore */
    }
    ws = null;
  }
  if (chrome) {
    try {
      chrome.kill('SIGKILL');
    } catch {
      /* ignore */
    }
    chrome = null;
  }
  if (server) {
    await new Promise((r) => server.close(r));
    server = null;
  }
  if (userDataDir) {
    try {
      rmSync(userDataDir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
    userDataDir = null;
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const send = (method, params = {}, timeoutMs = 10000) =>
  new Promise((resolve, reject) => {
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      reject(new Error(`CDP socket not open for ${method}`));
      return;
    }
    const id = ++msgId;
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`CDP timeout after ${timeoutMs}ms: ${method}`));
    }, timeoutMs);
    pending.set(id, {
      resolve: (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      reject: (e) => {
        clearTimeout(timer);
        reject(e);
      },
    });
    ws.send(JSON.stringify({ id, method, params }));
  });

const evalJs = async (expression) => {
  const res = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (res.exceptionDetails) {
    throw new Error(res.exceptionDetails.text + ': ' + JSON.stringify(res.exceptionDetails.exception));
  }
  return res.result?.value;
};

const waitUntil = async (label, fnExpr, timeoutMs = 6000) => {
  const start = Date.now();
  let lastErr = null;
  while (Date.now() - start < timeoutMs) {
    try {
      if (await evalJs(fnExpr)) return;
      lastErr = null;
    } catch (err) {
      lastErr = err;
    }
    await sleep(40);
  }
  throw new Error(`Timed out waiting for ${label}${lastErr ? ` (${lastErr.message})` : ''}`);
};

async function navigate(url) {
  await send('Page.navigate', { url });
  await waitUntil(`load of ${url}`, `document.readyState === 'complete'`);
}

let failures = 0;
const check = (cond, label, detail = '') => {
  if (!cond) failures++;
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}${detail ? ` (${detail})` : ''}`);
};

try {
  server = http.createServer((req, res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { Allow: 'GET, HEAD' });
      res.end('Method Not Allowed');
      return;
    }
    let urlPath;
    try {
      urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
    } catch {
      res.writeHead(400);
      res.end('Bad Request');
      return;
    }
    const isSearchAsset = urlPath === '/search-index.json' || urlPath.startsWith('/pagefind/');
    if (failSearch && isSearchAsset) {
      res.writeHead(500);
      res.end('Simulated search failure');
      return;
    }
    const sendFile = () => {
      if (isSearchAsset && delaySearchMs > 0) delayedSearchServed++;
      const file = resolveDistFile(urlPath);
      if (!file) {
        res.writeHead(403);
        res.end('Forbidden');
        return;
      }
      if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) {
        res.writeHead(404);
        res.end('Not found');
        return;
      }
      const ext = path.extname(file);
      res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
      if (req.method === 'HEAD') {
        res.end();
        return;
      }
      const stream = fs.createReadStream(file);
      stream.on('error', () => {
        if (!res.headersSent) {
          res.writeHead(500);
          res.end('Read error');
        } else {
          res.destroy();
        }
      });
      stream.pipe(res);
    };
    if (delaySearchMs > 0 && isSearchAsset) {
      setTimeout(sendFile, delaySearchMs);
    } else {
      sendFile();
    }
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address();
  const BASE = `http://127.0.0.1:${port}`;

  userDataDir = mkdtempSync(path.join(tmpdir(), 'arc-browser-test-'));
  chrome = spawn(
    chromeBin,
    [
      '--headless=new',
      '--remote-debugging-port=0',
      `--user-data-dir=${userDataDir}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-gpu',
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
      '--window-size=1440,900',
      'about:blank',
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  );

  const debugPort = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Chrome startup timeout')), 15000);
    chrome.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Chrome exited prematurely with code ${code}`));
    });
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
  if (!pageTarget?.webSocketDebuggerUrl) throw new Error('No inspectable Chrome page target found');

  ws = new WebSocket(pageTarget.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', () => reject(new Error('WebSocket connection error')), { once: true });
  });
  ws.addEventListener('close', () => rejectPending(new Error('CDP WebSocket closed')));
  ws.addEventListener('error', () => rejectPending(new Error('CDP WebSocket error')));
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data);
    if (!msg.id) return;
    const p = pending.get(msg.id);
    if (!p) return;
    pending.delete(msg.id);
    if (msg.error) p.reject(new Error(msg.error.message));
    else p.resolve(msg.result);
  });

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });

  // 1. Search: start on /posts/, queue Enter while searching, clear query -> must stay on /posts/ with open focused empty dialog
  await navigate(`${BASE}/posts/`);
  delaySearchMs = 350;
  delayedSearchServed = 0;
  await evalJs(`document.querySelector('[data-search-open]').click()`);
  await evalJs(`(() => {
    const input = document.getElementById('search-input');
    input.value = 'Incus';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    input.value = '';
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  // Wait for delayed search index/pagefind asset to actually arrive and search UI to settle
  const waitDelayed = async () => {
    const start = Date.now();
    while (delayedSearchServed < 1 && Date.now() - start < 4000) await sleep(30);
  };
  await waitDelayed();
  await waitUntil(
    'cleared search state to settle',
    `document.getElementById('search-status')?.textContent === '' && document.querySelectorAll('#search-results [role="option"]').length > 0`,
  );
  delaySearchMs = 0;
  const searchCancelled = await evalJs(`(() => ({
    path: location.pathname,
    open: document.getElementById('search-dialog').open,
    value: document.getElementById('search-input').value,
    focused: document.activeElement === document.getElementById('search-input'),
  }))()`);
  check(
    searchCancelled.path === '/posts/' && searchCancelled.open && searchCancelled.value === '' && searchCancelled.focused,
    'Search: Enter queued before clearing input keeps dialog open and focused on /posts/',
    JSON.stringify(searchCancelled),
  );

  // 2. Search: Pagefind + static index both fail -> retry recovers BOTH static #incus TAG and full-text LOG results
  await navigate(`${BASE}/`);
  failSearch = true;
  await evalJs(`document.querySelector('[data-search-open]').click()`);
  await evalJs(`(() => {
    const input = document.getElementById('search-input');
    input.value = 'Incus';
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await waitUntil(
    'dual-failure retry button',
    `!document.getElementById('search-retry').hidden && document.getElementById('search-status').textContent.length > 0`,
  );
  failSearch = false;
  await evalJs(`document.getElementById('search-retry').click()`);
  await waitUntil(
    'full-text and static search recovery',
    `document.getElementById('search-retry').hidden &&
     document.getElementById('search-status').textContent === '' &&
     !!document.querySelector('#search-results [data-result-type="TAG"]') &&
     !!document.querySelector('#search-results [data-result-type="LOG"]') &&
     document.getElementById('search-results').textContent.includes('게시글 본문')`,
  );
  const retryResult = await evalJs(`(() => ({
    retryHidden: document.getElementById('search-retry').hidden,
    status: document.getElementById('search-status').textContent,
    hasTag: !!document.querySelector('#search-results [data-result-type="TAG"]'),
    hasLog: !!document.querySelector('#search-results [data-result-type="LOG"]'),
    hasFulltextGroup: document.getElementById('search-results').textContent.includes('게시글 본문'),
  }))()`);
  check(
    retryResult.retryHidden && retryResult.status === '' && retryResult.hasTag && retryResult.hasLog && retryResult.hasFulltextGroup,
    'Search: dual failure retry restores static TAG and Pagefind full-text LOG results',
    JSON.stringify(retryResult),
  );

  // 3. Archive: filter + "더 보기" + 21st+ post + exact scroll restored via back link
  await navigate(`${BASE}/posts/`);
  await evalJs(`document.querySelector('[data-filter-module="security"]').click()`);
  const initialArchive = await evalJs(`({
    visible: document.querySelectorAll('#log-list > [data-log-item]:not([hidden])').length,
  })`);
  await evalJs(`document.getElementById('log-more').click()`);
  await waitUntil(
    'archive "더 보기" reveal',
    `document.querySelectorAll('#log-list > [data-log-item]:not([hidden])').length > ${initialArchive.visible}`,
  );
  // Scroll directly to a newly revealed post (index >= 20) and open it
  const beforeArchive = await evalJs(`(() => {
    const items = [...document.querySelectorAll('#log-list > [data-log-item]:not([hidden])')];
    const target = items[24] || items[items.length - 1];
    const top = Math.max(500, Math.round(target.getBoundingClientRect().top + window.scrollY - 200));
    window.scrollTo({ top, behavior: 'instant' });
    return {
      visible: items.length,
      scrollY: Math.round(window.scrollY),
      href: target.querySelector('a.post-card-link').getAttribute('href'),
    };
  })()`);
  await evalJs(`(() => {
    const items = [...document.querySelectorAll('#log-list > [data-log-item]:not([hidden])')];
    (items[24] || items[items.length - 1]).querySelector('a.post-card-link').click();
  })()`);
  await waitUntil('article back link after archive click', `document.readyState === 'complete' && !!document.querySelector('[data-back-link]')`);
  const backHref = await evalJs(`document.querySelector('[data-back-link]').getAttribute('href')`);
  await evalJs(`document.querySelector('[data-back-link]').click()`);
  await waitUntil(
    'archive filter, count and scroll restoration',
    `document.readyState === 'complete' &&
     location.pathname === '/posts/' &&
     document.querySelectorAll('#log-list > [data-log-item]:not([hidden])').length === ${beforeArchive.visible} &&
     Math.abs(window.scrollY - ${beforeArchive.scrollY}) <= 5`,
  );
  const restoredArchive = await evalJs(`(() => ({
    search: location.search,
    visible: document.querySelectorAll('#log-list > [data-log-item]:not([hidden])').length,
    scrollY: Math.round(window.scrollY),
  }))()`);
  check(
    backHref === '/posts/?module=security' &&
      beforeArchive.visible > initialArchive.visible &&
      restoredArchive.search === '?module=security' &&
      restoredArchive.visible === beforeArchive.visible &&
      Math.abs(restoredArchive.scrollY - beforeArchive.scrollY) <= 5,
    'Archive: filter, revealed count (>20), and exact scroll restored from 25th post',
    JSON.stringify({ backHref, initial: initialArchive.visible, before: beforeArchive, restored: restoredArchive }),
  );

  // 4. Archive: visiting another article from Home does not inherit stale list state
  await navigate(`${BASE}/`);
  await evalJs(`(() => {
    const links = [...document.querySelectorAll('a.post-card-link')];
    (links[1] || links[0]).click();
  })()`);
  await waitUntil('article opened from Home', `document.readyState === 'complete' && !!document.querySelector('[data-back-link]')`);
  const homeBackHref = await evalJs(`document.querySelector('[data-back-link]')?.getAttribute('href')`);
  check(homeBackHref === '/posts/', 'Archive: article opened from Home keeps plain /posts/ back link', homeBackHref);

  // 5 & 6. Article: TOC hash navigation + reset + browser back/forward syncs code collapse & wrap
  const codePostUrl = `${BASE}/${encodeURIComponent('웹서버개발19비회원게시판')}/`;
  await navigate(codePostUrl);
  await waitUntil('code blocks initialized', `!!document.querySelector('figure.code-block.is-collapsible .code-expand')`);
  const tocHref = await evalJs(`document.querySelector('.toc-desktop a[href^="#"]')?.getAttribute('href')`);
  await evalJs(`(() => {
    const figures = [...document.querySelectorAll('figure.code-block')];
    figures[0].querySelector('.code-tools button:first-child').click();
    figures.find((f) => f.classList.contains('is-collapsible')).querySelector('.code-expand').click();
  })()`);
  await waitUntil('code block expanded', `!document.querySelector('figure.code-block.is-collapsible').classList.contains('is-collapsed')`);
  await evalJs(`document.querySelector('.toc-desktop a[href="' + ${JSON.stringify(tocHref)} + '"]').click()`);
  await waitUntil(
    'TOC hash navigation with preserved codeOpen',
    `decodeURIComponent(location.hash) === ${JSON.stringify(tocHref)} && JSON.stringify(history.state?.codeOpen) === '[0]'`,
  );
  const afterToc = await evalJs(`(() => ({
    hash: location.hash,
    collapsed: document.querySelector('figure.code-block.is-collapsible').classList.contains('is-collapsed'),
    codeOpen: history.state?.codeOpen,
  }))()`);

  await evalJs(`(() => {
    document.getElementById('reader-settings-btn').click();
    document.querySelector('[data-rs="reset"]').click();
  })()`);
  await waitUntil(
    'reader settings reset on code blocks',
    `!document.querySelector('figure.code-block pre').classList.contains('is-wrapped') &&
     document.querySelector('figure.code-block.is-collapsible').classList.contains('is-collapsed') &&
     history.state?.codeOpen?.length === 0`,
  );
  const afterReset = await evalJs(`(() => ({
    wrapped: document.querySelector('figure.code-block pre').classList.contains('is-wrapped'),
    collapsed: document.querySelector('figure.code-block.is-collapsible').classList.contains('is-collapsed'),
    codeOpen: history.state?.codeOpen,
  }))()`);

  await evalJs(`history.back()`);
  await waitUntil(
    'browser back restores expanded code',
    `location.hash === '' &&
     JSON.stringify(history.state?.codeOpen) === '[0]' &&
     !document.querySelector('figure.code-block.is-collapsible').classList.contains('is-collapsed')`,
  );
  const afterBack = await evalJs(`(() => ({
    hash: location.hash,
    collapsed: document.querySelector('figure.code-block.is-collapsible').classList.contains('is-collapsed'),
    codeOpen: history.state?.codeOpen,
  }))()`);

  await evalJs(`history.forward()`);
  await waitUntil(
    'browser forward restores collapsed code',
    `decodeURIComponent(location.hash) === ${JSON.stringify(tocHref)} &&
     JSON.stringify(history.state?.codeOpen) === '[]' &&
     document.querySelector('figure.code-block.is-collapsible').classList.contains('is-collapsed')`,
  );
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
      decodeURIComponent(afterForward.hash) === tocHref &&
      afterForward.collapsed === true &&
      JSON.stringify(afterForward.codeOpen) === '[]',
    'Article & Code: TOC navigation + reset + back/forward stays in sync',
    JSON.stringify({ afterToc, afterReset, afterBack, afterForward }),
  );

  // 5b. Entering without touching code -> TOC -> expand on hash entry -> Back collapses
  await navigate(codePostUrl);
  await waitUntil('initial codeOpen saved', `Array.isArray(history.state?.codeOpen)`);
  await evalJs(`document.querySelector('.toc-desktop a[href="' + ${JSON.stringify(tocHref)} + '"]').click()`);
  await waitUntil('hash entry navigated', `decodeURIComponent(location.hash) === ${JSON.stringify(tocHref)}`);
  await evalJs(`document.querySelector('figure.code-block.is-collapsible .code-expand').click()`);
  await waitUntil('expanded on hash entry', `!document.querySelector('figure.code-block.is-collapsible').classList.contains('is-collapsed')`);
  await evalJs(`history.back()`);
  await waitUntil(
    'back to untouched initial entry collapses code',
    `location.hash === '' && document.querySelector('figure.code-block.is-collapsible').classList.contains('is-collapsed')`,
  );
  check(true, 'Article & Code: Back to untouched initial entry collapses code opened on hash entry');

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
    document.getElementById('reader-settings-btn').click();
    const reopenFocus = document.activeElement?.getAttribute?.('data-rs');
    const reopenDisabled = document.activeElement?.disabled;
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    const closed2 = document.getElementById('reader-settings').hidden;
    const returned = document.activeElement?.id === 'reader-settings-btn';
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
  await waitUntil('print wrap applied', `getComputedStyle(document.querySelector('.article-prose pre.astro-code')).whiteSpace === 'pre-wrap'`);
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
  await waitUntil('desktop image viewer open and fitted', `document.querySelector('dialog.image-viewer')?.open && document.querySelector('.iv-scale')?.textContent !== ''`);
  await evalJs(`document.querySelector('[data-iv="in"]').click()`);
  await waitUntil('image zoomed to pannable', `document.querySelector('.iv-stage').classList.contains('is-pannable')`);
  const ivCenter = await evalJs(`(() => {
    const r = document.querySelector('.iv-stage img').getBoundingClientRect();
    const sr = document.querySelector('.iv-stage').getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, bx: sr.left + 4, by: sr.top + 4, scale: document.querySelector('.iv-scale').textContent };
  })()`);
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: ivCenter.x, y: ivCenter.y, button: 'left', clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: ivCenter.x, y: ivCenter.y, button: 'left', clickCount: 1 });
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: '=', code: 'Equal', modifiers: 2 });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: '=', code: 'Equal', modifiers: 2 });
  const keptOpen = await evalJs(`document.querySelector('dialog.image-viewer').open`);
  const ctrlUnchanged = (await evalJs(`document.querySelector('.iv-scale').textContent`)) === ivCenter.scale;
  // Reset to fit ('0') so empty stage backdrop around the image is exposed, then click backdrop
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: '0', code: 'Digit0', modifiers: 0 });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: '0', code: 'Digit0', modifiers: 0 });
  await waitUntil('viewer returned to fit', `document.querySelector('.iv-scale').textContent !== ${JSON.stringify(ivCenter.scale)}`);
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: ivCenter.bx, y: ivCenter.by, button: 'left', clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: ivCenter.bx, y: ivCenter.by, button: 'left', clickCount: 1 });
  await waitUntil('backdrop click closes viewer', `!document.querySelector('dialog.image-viewer').open`);

  await evalJs(`(async () => {
    const img = document.querySelector('[data-article-content] img[data-zoomable]');
    img.loading = 'eager';
    img.src = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="120" height="80"><rect width="120" height="80" fill="#654321"/></svg>');
    await new Promise((r) => { if (img.complete) r(); else { img.onload = r; img.onerror = r; } });
    img.click();
  })()`);
  await waitUntil('small image fitted at MAX_SCALE', `document.querySelector('dialog.image-viewer')?.open && document.querySelector('.iv-scale').textContent === '400%'`);
  const smallFit = await evalJs(`(() => ({
    scale: document.querySelector('.iv-scale').textContent,
    next: document.querySelector('[data-iv="toggle"]').dataset.next,
  }))()`);
  await evalJs(`document.querySelector('[data-iv="close"]').click()`);
  check(
    keptOpen && ctrlUnchanged && smallFit.scale === '400%' && smallFit.next === 'one',
    'Image viewer (desktop): zoomed click, Ctrl shortcuts, backdrop close, small image max fit',
    JSON.stringify({ keptOpen, ctrlUnchanged, smallFit }),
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
  await waitUntil('mobile image viewer open', `document.querySelector('dialog.image-viewer')?.open && document.querySelector('.iv-stage img').getBoundingClientRect().width > 0`);
  const mobBefore = await evalJs(`(() => {
    const r = document.querySelector('.iv-stage img').getBoundingClientRect();
    return { scale: document.querySelector('.iv-scale').textContent, x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
  })()`);

  const tap = async (x, y) => {
    await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y, id: 1 }] });
    await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  };
  await tap(mobBefore.x, mobBefore.y);
  await sleep(120); // intentional inter-tap interval within the 320ms double-tap window
  await tap(mobBefore.x, mobBefore.y);
  await waitUntil('mobile double-tap zoomed to 100%', `document.querySelector('.iv-scale').textContent === '100%'`);
  await sleep(200); // allow any trailing dblclick to fire and verify it does not bounce back
  const mobAfterFirst = await evalJs(`document.querySelector('.iv-scale').textContent`);

  await tap(mobBefore.x, mobBefore.y);
  await sleep(120);
  await tap(mobBefore.x, mobBefore.y);
  await waitUntil('mobile double-tap returned to fit', `document.querySelector('.iv-scale').textContent === ${JSON.stringify(mobBefore.scale)}`);
  await sleep(200);
  const mobAfterSecond = await evalJs(`document.querySelector('.iv-scale').textContent`);
  check(
    mobBefore.scale !== '100%' && mobAfterFirst === '100%' && mobAfterSecond === mobBefore.scale,
    'Image viewer (mobile touch): double-tap zooms to 100% and back once without dblclick bounce',
    `${mobBefore.scale} -> ${mobAfterFirst} -> ${mobAfterSecond}`,
  );
} finally {
  await cleanup();
}

console.log(failures ? `\n${failures} browser test(s) FAILED` : '\nbrowser tests verified');
process.exit(failures ? 1 : 0);
