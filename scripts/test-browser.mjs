#!/usr/bin/env node
/**
 * Browser regression suite (Chrome DevTools Protocol over Node 24's built-in WebSocket/fetch).
 * Run after `npm run build` (`npm run test:browser`). Requires Chrome/Chromium on PATH or CHROME_BIN.
 *
 * Covers the key interactive edge cases:
 *  1. Search: Enter queued (both immediately and during active full-text search) is cancelled when cleared
 *  2. Search: Pagefind + static index both failing shows retry UI and recovers full-text LOG + TAG results
 *  3. Archive: filter + "더 보기" + newly revealed post + exact scroll restored via back link
 *  4. Archive: visiting another article from Home does not inherit stale list state
 *  5. Article & Code: TOC hash navigation + reset (including visible wrap toggle) + back/forward sync
 *  6. Reader settings: min/max focus preservation, Escape close, 22px heading hierarchy
 *  7. Print: code blocks wrap without horizontal overflow at 720px and PDF exports cleanly
 *  8. Image viewer (desktop): zoomed click keeps dialog open, Ctrl shortcuts ignored, backdrop closes, small image max fit
 *  9. Image viewer (mobile touch 390x844): double-tap toggles zoom once without dblclick bounce-back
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
  if (process.env.CHROME_BIN) {
    fs.accessSync(process.env.CHROME_BIN, fs.constants.X_OK);
    return process.env.CHROME_BIN;
  }
  for (const bin of ['google-chrome', 'chromium', 'chromium-browser']) {
    try {
      return execFileSync('which', [bin], { encoding: 'utf8' }).trim();
    } catch {
      /* try next */
    }
  }
  return null;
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

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let delayFragmentMs = 0;
let failSearch = false;
let fragmentRequestsStarted = 0;
let fragmentResponsesServed = 0;
let fragmentResponsesAborted = 0;

let server = null;
let userDataDir = null;
let chrome = null;
let ws = null;
let msgId = 0;
const pending = new Map();
let failures = 0;

function check(cond, label, detail = '') {
  if (!cond) failures++;
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}${detail ? ` (${detail})` : ''}`);
}

function rejectPending(err) {
  for (const [, p] of pending) p.reject(err);
  pending.clear();
}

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

async function startServer() {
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
    const isStaticIndex = urlPath === '/search-index.json';
    const isPagefind = urlPath.startsWith('/pagefind/');
    const isPagefindQueryAsset = urlPath.startsWith('/pagefind/fragment/') || urlPath.startsWith('/pagefind/index/');
    if (failSearch && (isStaticIndex || isPagefind)) {
      res.writeHead(500);
      res.end('Simulated search failure');
      return;
    }
    const sendFile = () => {
      if (res.writableEnded || res.destroyed) return;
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
    const trackFragment = delayFragmentMs > 0 && isPagefindQueryAsset;
    if (trackFragment) {
      fragmentRequestsStarted++;
      res.once('finish', () => {
        if (res.statusCode === 200) fragmentResponsesServed++;
      });
      res.once('close', () => {
        if (!res.writableFinished) fragmentResponsesAborted++;
      });
      const timer = setTimeout(sendFile, delayFragmentMs);
      res.once('close', () => clearTimeout(timer));
    } else {
      sendFile();
    }
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return `http://127.0.0.1:${server.address().port}`;
}

async function launchChrome(chromeBin) {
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

  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanupListeners();
      reject(new Error('Chrome startup timeout'));
    }, 15000);
    const onError = (err) => {
      clearTimeout(timer);
      cleanupListeners();
      reject(new Error(`Failed to start Chrome: ${err.message}`, { cause: err }));
    };
    const onExit = (code) => {
      clearTimeout(timer);
      cleanupListeners();
      reject(new Error(`Chrome exited prematurely with code ${code}`));
    };
    const onStderr = (chunk) => {
      const m = /DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//.exec(chunk.toString());
      if (m) {
        clearTimeout(timer);
        cleanupListeners();
        resolve(Number(m[1]));
      }
    };
    const cleanupListeners = () => {
      chrome?.off('error', onError);
      chrome?.off('exit', onExit);
      chrome?.stderr?.off('data', onStderr);
    };
    chrome.once('error', onError);
    chrome.once('exit', onExit);
    chrome.stderr.on('data', onStderr);
  });
}

async function connectBrowser(debugPort) {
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
}

function send(method, params = {}, timeoutMs = 10000) {
  return new Promise((resolve, reject) => {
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
}

async function evalJs(expression) {
  const res = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (res.exceptionDetails) {
    throw new Error(res.exceptionDetails.text + ': ' + JSON.stringify(res.exceptionDetails.exception));
  }
  return res.result?.value;
}

async function waitUntil(label, fnExpr, timeoutMs = 6000) {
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
}

async function navigate(url) {
  const result = await send('Page.navigate', { url });
  if (result?.errorText) throw new Error(`Navigation failed for ${url}: ${result.errorText}`);
  const expected = new URL(url).href;
  await waitUntil(`load of ${url}`, `location.href === ${JSON.stringify(expected)} && document.readyState === 'complete'`);
}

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
      if (!chrome.killed && chrome.exitCode === null) chrome.kill('SIGKILL');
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

async function testSearchCancellation(base) {
  // 1a. Immediate cancel (same tick)
  await navigate(`${base}/posts/`);
  await evalJs(`document.querySelector('[data-search-open]').click()`);
  await evalJs(`(() => {
    const input = document.getElementById('search-input');
    input.value = 'Incus';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    input.value = '';
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await waitUntil(
    'immediate search cancel settle',
    `document.getElementById('search-status')?.textContent === '' &&
     document.querySelectorAll('#search-results [role="option"]').length > 0 &&
     document.getElementById('search-results')?.textContent.includes('바로가기 · 최근 글') &&
     !document.getElementById('search-results')?.textContent.includes('게시글 본문') &&
     !document.getElementById('search-results')?.textContent.includes('페이지 · 분류')`,
  );
  const syncCancel = await evalJs(`(() => {
    const resultsText = document.getElementById('search-results')?.textContent ?? '';
    const optionCount = document.querySelectorAll('#search-results [role="option"]').length;
    return {
      path: location.pathname,
      open: document.getElementById('search-dialog').open,
      value: document.getElementById('search-input').value,
      focused: document.activeElement === document.getElementById('search-input'),
      optionCount,
      restoredDefaultResults:
        optionCount > 0 &&
        resultsText.includes('바로가기 · 최근 글') &&
        !resultsText.includes('게시글 본문') &&
        !resultsText.includes('페이지 · 분류'),
    };
  })()`);
  check(
    syncCancel.path === '/posts/' && syncCancel.open && syncCancel.value === '' && syncCancel.focused && syncCancel.restoredDefaultResults,
    'Search: immediate Enter + clear keeps dialog open, focused, and default results on /posts/',
    JSON.stringify(syncCancel),
  );

  // 1b. Pre-initialize Pagefind completely, then cancel while an actual Pagefind fragment query is in flight
  await navigate(`${base}/posts/`);
  await evalJs(`document.querySelector('[data-search-open]').click()`);
  await evalJs(`(() => {
    const input = document.getElementById('search-input');
    input.value = 'Incus';
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await waitUntil(
    'Pagefind initialization via pre-warm search',
    `document.getElementById('search-status').textContent === '' &&
     !!document.querySelector('#search-results [data-result-type="LOG"]') &&
     document.getElementById('search-results').textContent.includes('게시글 본문')`,
  );
  await evalJs(`(() => {
    const input = document.getElementById('search-input');
    input.value = '';
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await waitUntil('cleared pre-warm query', `document.getElementById('search-status').textContent === ''`);

  delayFragmentMs = 450;
  fragmentRequestsStarted = 0;
  fragmentResponsesServed = 0;
  fragmentResponsesAborted = 0;
  try {
    await evalJs(`(() => {
      const input = document.getElementById('search-input');
      input.value = 'docker';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await waitUntil('full-text query started', `document.getElementById('search-status').textContent.includes('본문 검색 중')`);
    const waitStarted = async () => {
      const start = Date.now();
      while (fragmentRequestsStarted < 1 && Date.now() - start < 4000) await sleep(20);
      if (fragmentRequestsStarted < 1) throw new Error('Expected Pagefind fragment/index request to start for "docker"');
    };
    await waitStarted();
    await evalJs(`document.getElementById('search-input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))`);
    await waitUntil('queued Enter status', `document.getElementById('search-status').textContent.includes('검색 중입니다')`);
    await evalJs(`(() => {
      const input = document.getElementById('search-input');
      input.value = '';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    const waitServed = async () => {
      const start = Date.now();
      while (fragmentResponsesServed + fragmentResponsesAborted < fragmentRequestsStarted && Date.now() - start < 4000) await sleep(30);
    };
    await waitServed();
    // Allow the browser's worker/promise handlers to settle after the finished HTTP response arrives
    await evalJs(`new Promise((r) => requestAnimationFrame(() => setTimeout(r, 80)))`);
    await waitUntil(
      'full-text cancel settled after Pagefind fragment responses',
      `document.getElementById('search-status')?.textContent === '' &&
       document.querySelectorAll('#search-results [role="option"]').length > 0 &&
       document.getElementById('search-results')?.textContent.includes('바로가기 · 최근 글') &&
       !document.getElementById('search-results')?.textContent.includes('게시글 본문') &&
       !document.getElementById('search-results')?.textContent.includes('페이지 · 분류')`,
    );
  } finally {
    delayFragmentMs = 0;
  }
  const asyncCancel = await evalJs(`(() => {
    const resultsText = document.getElementById('search-results')?.textContent ?? '';
    const optionCount = document.querySelectorAll('#search-results [role="option"]').length;
    return {
      path: location.pathname,
      open: document.getElementById('search-dialog').open,
      value: document.getElementById('search-input').value,
      focused: document.activeElement === document.getElementById('search-input'),
      optionCount,
      restoredDefaultResults:
        optionCount > 0 &&
        resultsText.includes('바로가기 · 최근 글') &&
        !resultsText.includes('게시글 본문') &&
        !resultsText.includes('페이지 · 분류'),
    };
  })()`);
  check(
    fragmentRequestsStarted >= 1 &&
      fragmentResponsesAborted === 0 &&
      fragmentResponsesServed >= fragmentRequestsStarted &&
      asyncCancel.path === '/posts/' &&
      asyncCancel.open &&
      asyncCancel.value === '' &&
      asyncCancel.focused &&
      asyncCancel.restoredDefaultResults,
    'Search: Enter queued during active Pagefind fragment query is cancelled on clear',
    JSON.stringify({ fragmentRequestsStarted, fragmentResponsesServed, fragmentResponsesAborted, ...asyncCancel }),
  );
}

async function testSearchEnterNavigation(base) {
  await navigate(`${base}/posts/`);
  await evalJs(`document.querySelector('[data-search-open]').click()`);
  await evalJs(`(() => {
    const input = document.getElementById('search-input');
    input.value = 'cookie';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  })()`);
  const expected = `${base}/posts/?tag=cookie`;
  await waitUntil('queued Enter navigation to /posts/?tag=cookie', `location.href === ${JSON.stringify(expected)} && document.readyState === 'complete'`);
  check(true, 'Search: queued Enter navigates to top result when query is kept (/posts/?tag=cookie)');
}

async function testSearchRecovery(base) {
  await navigate(`${base}/`);
  failSearch = true;
  try {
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
  } finally {
    failSearch = false;
  }
  await evalJs(`document.getElementById('search-retry').click()`);
  await waitUntil(
    'full-text and static search recovery',
    `document.getElementById('search-retry').hidden &&
     document.getElementById('search-status').textContent === '' &&
     !!document.querySelector('#search-results [data-result-type="TAG"]') &&
     !!document.querySelector('#search-results [data-result-type="LOG"]') &&
     document.getElementById('search-results').textContent.includes('게시글 본문')`,
  );
  const retryResult = await evalJs(`({
    retryHidden: document.getElementById('search-retry').hidden,
    status: document.getElementById('search-status').textContent,
    hasTag: !!document.querySelector('#search-results [data-result-type="TAG"]'),
    hasLog: !!document.querySelector('#search-results [data-result-type="LOG"]'),
    hasFulltextGroup: document.getElementById('search-results').textContent.includes('게시글 본문'),
  })`);
  check(
    retryResult.retryHidden && retryResult.status === '' && retryResult.hasTag && retryResult.hasLog && retryResult.hasFulltextGroup,
    'Search: dual failure retry restores static TAG and Pagefind full-text LOG results',
    JSON.stringify(retryResult),
  );
}

async function testArchiveRestoration(base) {
  await navigate(`${base}/posts/`);
  await evalJs(`document.querySelector('[data-filter-module="security"]').click()`);
  const initialVisible = await evalJs(`document.querySelectorAll('#log-list > [data-log-item]:not([hidden])').length`);
  await evalJs(`document.getElementById('log-more').click()`);
  await waitUntil(
    'archive "더 보기" reveal',
    `document.querySelectorAll('#log-list > [data-log-item]:not([hidden])').length > ${initialVisible}`,
  );

  // Pick a newly revealed post (not visible before "더 보기")
  const beforeArchive = await evalJs(`(() => {
    const items = [...document.querySelectorAll('#log-list > [data-log-item]:not([hidden])')];
    const targetIndex = Math.min(${initialVisible} + 4, items.length - 1);
    const target = items[targetIndex];
    const top = Math.max(500, Math.round(target.getBoundingClientRect().top + window.scrollY - 200));
    window.scrollTo({ top, behavior: 'instant' });
    return {
      targetIndex,
      visible: items.length,
      scrollY: Math.round(window.scrollY),
      href: target.querySelector('a.post-card-link').getAttribute('href'),
    };
  })()`);
  await evalJs(`(() => {
    const items = [...document.querySelectorAll('#log-list > [data-log-item]:not([hidden])')];
    items[${beforeArchive.targetIndex}].querySelector('a.post-card-link').click();
  })()`);
  await waitUntil('article back link after archive click', `document.readyState === 'complete' && !!document.querySelector('[data-back-link]')`);
  const visitedPath = await evalJs(`decodeURIComponent(location.pathname)`);
  const expectedPath = decodeURIComponent(new URL(beforeArchive.href, base).pathname);
  const backHref = await evalJs(`document.querySelector('[data-back-link]').getAttribute('href')`);

  await evalJs(`document.querySelector('[data-back-link]').click()`);
  await waitUntil(
    'archive filter, count and scroll restoration',
    `document.readyState === 'complete' &&
     location.pathname === '/posts/' &&
     document.querySelectorAll('#log-list > [data-log-item]:not([hidden])').length === ${beforeArchive.visible} &&
     Math.abs(window.scrollY - ${beforeArchive.scrollY}) <= 5`,
  );
  const restoredArchive = await evalJs(`({
    search: location.search,
    visible: document.querySelectorAll('#log-list > [data-log-item]:not([hidden])').length,
    scrollY: Math.round(window.scrollY),
  })`);
  check(
    beforeArchive.targetIndex >= initialVisible &&
      visitedPath === expectedPath &&
      backHref === '/posts/?module=security' &&
      beforeArchive.visible > initialVisible &&
      restoredArchive.search === '?module=security' &&
      restoredArchive.visible === beforeArchive.visible &&
      Math.abs(restoredArchive.scrollY - beforeArchive.scrollY) <= 5,
    'Archive: filter, revealed count, newly revealed target, and exact scroll restored',
    JSON.stringify({ initialVisible, beforeArchive, visitedPath, backHref, restoredArchive }),
  );

  // Visiting another article from Home must not inherit stale list state
  await navigate(`${base}/`);
  await evalJs(`(() => {
    const links = [...document.querySelectorAll('a.post-card-link')];
    (links[1] || links[0]).click();
  })()`);
  await waitUntil('article opened from Home', `document.readyState === 'complete' && !!document.querySelector('[data-back-link]')`);
  const homeBackHref = await evalJs(`document.querySelector('[data-back-link]')?.getAttribute('href')`);
  check(homeBackHref === '/posts/', 'Archive: article opened from Home keeps plain /posts/ back link', homeBackHref);
}

async function testArticleHistory(codePostUrl) {
  await navigate(codePostUrl);
  await waitUntil('code blocks initialized', `!!document.querySelector('figure.code-block.is-collapsible .code-expand')`);
  const tocHref = await evalJs(`document.querySelector('.toc-desktop a[href^="#"]')?.getAttribute('href')`);

  // Find a code block with a genuinely visible wrap toggle button and test OFF -> ON -> reset OFF
  const wrapSetup = await evalJs(`(() => {
    const figures = [...document.querySelectorAll('figure.code-block')];
    const idx = figures.findIndex((f) => {
      const btn = f.querySelector('.code-tools [aria-label="코드 줄바꿈"]');
      return btn && !btn.hidden;
    });
    if (idx < 0) {
      throw new Error('No visible code wrap toggle found in the test article');
    }
    const fig = figures[idx];
    const pre = fig.querySelector('pre');
    const btn = fig.querySelector('.code-tools [aria-label="코드 줄바꿈"]');
    const beforeOn = pre.classList.contains('is-wrapped');
    const beforePressed = btn.getAttribute('aria-pressed');
    btn.click();
    const afterOn = pre.classList.contains('is-wrapped');
    const afterPressed = btn.getAttribute('aria-pressed');
    figures.find((f) => f.classList.contains('is-collapsible')).querySelector('.code-expand').click();
    return { idx, beforeOn, beforePressed, afterOn, afterPressed };
  })()`);
  await waitUntil('code block expanded', `!document.querySelector('figure.code-block.is-collapsible').classList.contains('is-collapsed')`);
  await evalJs(`document.querySelector('.toc-desktop a[href="' + ${JSON.stringify(tocHref)} + '"]').click()`);
  await waitUntil(
    'TOC hash navigation with preserved codeOpen',
    `decodeURIComponent(location.hash) === ${JSON.stringify(tocHref)} && JSON.stringify(history.state?.codeOpen) === '[0]'`,
  );
  const afterToc = await evalJs(`({
    hash: location.hash,
    collapsed: document.querySelector('figure.code-block.is-collapsible').classList.contains('is-collapsed'),
    codeOpen: history.state?.codeOpen,
  })`);

  await evalJs(`(() => {
    document.getElementById('reader-settings-btn').click();
    document.querySelector('[data-rs="reset"]').click();
  })()`);
  await waitUntil(
    'reader settings reset on code blocks',
    `!document.querySelectorAll('figure.code-block')[${wrapSetup?.idx ?? 0}].querySelector('pre').classList.contains('is-wrapped') &&
     document.querySelector('figure.code-block.is-collapsible').classList.contains('is-collapsed') &&
     history.state?.codeOpen?.length === 0`,
  );
  const afterReset = await evalJs(`(() => {
    const fig = document.querySelectorAll('figure.code-block')[${wrapSetup?.idx ?? 0}];
    return {
      wrapped: fig.querySelector('pre').classList.contains('is-wrapped'),
      wrapPressed: fig.querySelector('.code-tools [aria-label="코드 줄바꿈"]').getAttribute('aria-pressed'),
      collapsed: document.querySelector('figure.code-block.is-collapsible').classList.contains('is-collapsed'),
      codeOpen: history.state?.codeOpen,
    };
  })()`);

  await evalJs(`history.back()`);
  await waitUntil(
    'browser back restores expanded code',
    `location.hash === '' &&
     JSON.stringify(history.state?.codeOpen) === '[0]' &&
     !document.querySelector('figure.code-block.is-collapsible').classList.contains('is-collapsed')`,
  );
  const afterBack = await evalJs(`({
    hash: location.hash,
    collapsed: document.querySelector('figure.code-block.is-collapsible').classList.contains('is-collapsed'),
    codeOpen: history.state?.codeOpen,
  })`);

  await evalJs(`history.forward()`);
  await waitUntil(
    'browser forward restores collapsed code',
    `decodeURIComponent(location.hash) === ${JSON.stringify(tocHref)} &&
     JSON.stringify(history.state?.codeOpen) === '[]' &&
     document.querySelector('figure.code-block.is-collapsible').classList.contains('is-collapsed')`,
  );
  const afterForward = await evalJs(`({
    hash: location.hash,
    collapsed: document.querySelector('figure.code-block.is-collapsible').classList.contains('is-collapsed'),
    codeOpen: history.state?.codeOpen,
  })`);
  check(
    !!wrapSetup &&
      wrapSetup.beforeOn === false &&
      wrapSetup.beforePressed === 'false' &&
      wrapSetup.afterOn === true &&
      wrapSetup.afterPressed === 'true' &&
      afterToc.collapsed === false &&
      JSON.stringify(afterToc.codeOpen) === '[0]' &&
      afterReset.wrapped === false &&
      afterReset.wrapPressed === 'false' &&
      afterReset.collapsed === true &&
      JSON.stringify(afterReset.codeOpen) === '[]' &&
      afterBack.hash === '' &&
      afterBack.collapsed === false &&
      JSON.stringify(afterBack.codeOpen) === '[0]' &&
      decodeURIComponent(afterForward.hash) === tocHref &&
      afterForward.collapsed === true &&
      JSON.stringify(afterForward.codeOpen) === '[]',
    'Article & Code: visible wrap toggle, TOC navigation, reset, and back/forward stay in sync',
    JSON.stringify({ wrapSetup, afterToc, afterReset, afterBack, afterForward }),
  );

  // Entering without touching code -> TOC -> expand on hash entry -> Back collapses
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
}

async function testReaderSettings() {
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
}

async function testPrintLayout() {
  await send('Emulation.setDeviceMetricsOverride', { width: 720, height: 900, deviceScaleFactor: 1, mobile: false });
  await send('Emulation.setEmulatedMedia', { media: 'print' });
  try {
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
  } finally {
    await send('Emulation.setEmulatedMedia', { media: '' });
    await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  }
}

async function testDesktopImageViewer(imgUrl) {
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
  const smallFit = await evalJs(`({
    scale: document.querySelector('.iv-scale').textContent,
    next: document.querySelector('[data-iv="toggle"]').dataset.next,
  })`);
  await evalJs(`document.querySelector('[data-iv="close"]').click()`);
  check(
    keptOpen && ctrlUnchanged && smallFit.scale === '400%' && smallFit.next === 'one',
    'Image viewer (desktop): zoomed click, Ctrl shortcuts, backdrop close, small image max fit',
    JSON.stringify({ keptOpen, ctrlUnchanged, smallFit }),
  );
}

async function testMobileImageViewer(imgUrl) {
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await send('Emulation.setTouchEmulationEnabled', { enabled: true });
  try {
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
    await sleep(200); // verify trailing dblclick does not bounce back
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
    await send('Emulation.setTouchEmulationEnabled', { enabled: false });
    await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  }
}

try {
  const chromeBin = findChrome();
  if (!chromeBin) {
    throw new Error('Chrome/Chromium not found on PATH (set CHROME_BIN to run browser tests).');
  }
  const base = await startServer();
  const debugPort = await launchChrome(chromeBin);
  await connectBrowser(debugPort);
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });

  const codePostUrl = `${base}/${encodeURIComponent('웹서버개발19비회원게시판')}/`;
  await testSearchCancellation(base);
  await testSearchEnterNavigation(base);
  await testSearchRecovery(base);
  await testArchiveRestoration(base);
  await testArticleHistory(codePostUrl);
  await testReaderSettings();
  await testPrintLayout();
  await testDesktopImageViewer(codePostUrl);
  await testMobileImageViewer(codePostUrl);
} finally {
  await cleanup();
}

console.log(failures ? `\n${failures} browser test(s) FAILED` : '\nbrowser tests verified');
process.exit(failures ? 1 : 0);
