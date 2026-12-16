/* EXIF HUD service worker — offline shell + CacheFirst engine assets.
 *
 * Registered as `sw.js?cdn=<base>&cache=<engine cache name>&v=<build id>`.
 *  - Engine assets (perl.wasm, exiftool.min.pl) under the configured CDN base
 *    are immutable and versioned → CacheFirst into the shared engine cache.
 *    Responses this worker stored carry `X-HUD-SW: stored` so the page-side
 *    loader does not store them a second time.
 *  - App shell: precached from `precache-manifest.json` (emitted at build
 *    time); navigations are network-first with an offline fallback, hashed
 *    assets are cache-first.
 */
const params = new URL(self.location.href).searchParams;
const CDN_BASE = params.get('cdn') || '';
const ENGINE_CACHE = params.get('cache') || 'exiftool-wasi::default';
const SHELL_VERSION = params.get('v') || 'dev';
const SHELL_CACHE = `exif-hud-shell-${SHELL_VERSION}`;
const SHELL_META_CACHE = 'exif-hud-shell-meta';
const ENGINE_FILES = ['perl.wasm', 'exiftool.min.pl'];
const SCOPE = new URL(self.registration.scope);
const SHELL_META_ACTIVE_URL = new URL('__sw_active_shell__', SCOPE).href;
const SHELL_META_PENDING_URL = new URL('__sw_pending_shell__', SCOPE).href;

const REQUIRED_SCRIPT_RE = /\.(?:m?js)(?:$|\?)/i;
const REQUIRED_CSS_RE = /\.css(?:$|\?)/i;

function resolveManifestUrls(manifest) {
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    throw new Error('precache-manifest.json must be an object with required roles');
  }
  const req = manifest.required;
  if (!req || typeof req !== 'object') {
    throw new Error('precache-manifest.json missing required roles');
  }
  if (typeof req.main !== 'string' || !REQUIRED_SCRIPT_RE.test(req.main)) {
    throw new Error('precache-manifest.json missing required main JS asset');
  }
  if (typeof req.worker !== 'string' || !REQUIRED_SCRIPT_RE.test(req.worker)) {
    throw new Error('precache-manifest.json missing required worker JS asset');
  }
  if (req.main === req.worker) {
    throw new Error('precache-manifest.json main and worker must be distinct assets');
  }
  if (!Array.isArray(req.css) || req.css.length === 0 || !req.css.every((p) => typeof p === 'string' && REQUIRED_CSS_RE.test(p))) {
    throw new Error('precache-manifest.json missing required CSS assets');
  }

  const requiredUrls = [
    new URL('./', SCOPE).href,
    new URL(req.main, SCOPE).href,
    new URL(req.worker, SCOPE).href,
    ...req.css.map((p) => new URL(p, SCOPE).href),
  ];
  if (Array.isArray(manifest.extra)) {
    for (const p of manifest.extra) {
      if (typeof p === 'string' && p) requiredUrls.push(new URL(p, SCOPE).href);
    }
  }
  const optionalUrls = [];
  if (Array.isArray(manifest.optional)) {
    for (const p of manifest.optional) {
      if (typeof p === 'string' && p) optionalUrls.push(new URL(p, SCOPE).href);
    }
  }
  return { requiredUrls: [...new Set(requiredUrls)], optionalUrls: [...new Set(optionalUrls)] };
}

async function getActiveShellCacheName() {
  const metaCache = await caches.open(SHELL_META_CACHE);
  const res = await metaCache.match(SHELL_META_ACTIVE_URL);
  if (res) {
    const name = (await res.text()).trim();
    if (name) return name;
  }
  return SHELL_CACHE;
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const stagedCacheName = `${SHELL_CACHE}::${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
      try {
        const res = await fetch(new URL('precache-manifest.json', SCOPE), { cache: 'no-store' });
        if (!res.ok) {
          throw new Error(`precache-manifest.json fetch failed: ${res.status}`);
        }
        const manifest = await res.json();
        const { requiredUrls, optionalUrls } = resolveManifestUrls(manifest);

        const requiredEntries = await Promise.all(
          requiredUrls.map(async (u) => {
            const assetRes = await fetch(new Request(u, { cache: 'reload' }));
            if (!assetRes.ok) {
              throw new Error(`HTTP ${assetRes.status} for ${u}`);
            }
            return [u, assetRes];
          }),
        );
        const optionalEntries = await Promise.all(
          optionalUrls.map(async (u) => {
            try {
              const assetRes = await fetch(new Request(u, { cache: 'reload' }));
              return assetRes.ok ? [u, assetRes] : null;
            } catch {
              return null;
            }
          }),
        );

        // Stage into an isolated cache so QuotaExceededError or body-read failures
        // during cache.put() never corrupt an active cache (even on same-version reinstalls).
        const stagedCache = await caches.open(stagedCacheName);
        for (const [u, assetRes] of requiredEntries) {
          await stagedCache.put(new Request(u, { cache: 'reload' }), assetRes);
        }
        for (const entry of optionalEntries) {
          if (entry) {
            await stagedCache.put(new Request(entry[0], { cache: 'reload' }), entry[1]).catch(() => undefined);
          }
        }

        const metaCache = await caches.open(SHELL_META_CACHE);
        await metaCache.put(SHELL_META_PENDING_URL, new Response(stagedCacheName));
        await self.skipWaiting();
      } catch (err) {
        await caches.delete(stagedCacheName).catch(() => undefined);
        throw err;
      }
    })(),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      const metaCache = await caches.open(SHELL_META_CACHE);
      const pendingRes = await metaCache.match(SHELL_META_PENDING_URL);
      const pendingName = pendingRes ? (await pendingRes.text()).trim() : '';
      let activeName = '';
      if (pendingName && keys.includes(pendingName)) {
        activeName = pendingName;
        await metaCache.put(SHELL_META_ACTIVE_URL, new Response(activeName));
        await metaCache.delete(SHELL_META_PENDING_URL).catch(() => undefined);
      } else {
        activeName = await getActiveShellCacheName();
      }

      await Promise.all(
        keys
          .filter(
            (k) =>
              (k.startsWith('exif-hud-shell-') && k !== SHELL_META_CACHE && k !== activeName) ||
              (k.startsWith('exiftool-wasi::') && k !== ENGINE_CACHE),
          )
          .map((k) => caches.delete(k)),
      );
      await self.clients.claim();
    })(),
  );
});

function isEngineAsset(url) {
  return CDN_BASE && url.startsWith(CDN_BASE) && ENGINE_FILES.some((f) => url === CDN_BASE + f);
}

function withHeader(res, value) {
  const headers = new Headers(res.headers);
  headers.delete('content-encoding');
  headers.delete('content-length');
  headers.set('X-HUD-SW', value);
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

async function engineCacheFirst(request) {
  const cache = await caches.open(ENGINE_CACHE);
  const hit = await cache.match(request.url, { ignoreVary: true });
  if (hit) return withHeader(hit, 'hit');
  const res = await fetch(request.url, { mode: 'cors', credentials: 'omit' });
  if (!res.ok) return res;
  await cache.put(request.url, res.clone());
  return withHeader(res, 'stored');
}

async function shellNetworkFirst(request) {
  const cache = await caches.open(await getActiveShellCacheName());
  try {
    // Never overwrite the active version's precached HTML shell from navigation
    // responses: if a new SW install later fails, the old shell stays consistent
    // with its precached JS/CSS/Worker assets.
    return await fetch(request);
  } catch {
    return (
      (await cache.match(new URL('./', SCOPE).href, { ignoreVary: true })) ||
      (await cache.match(new URL('index.html', SCOPE).href, { ignoreVary: true })) ||
      new Response('offline', { status: 503, headers: { 'content-type': 'text/plain' } })
    );
  }
}

async function assetCacheFirst(request) {
  const cache = await caches.open(await getActiveShellCacheName());
  // Vite emits `crossorigin` on module scripts/styles (CORS-mode requests with an
  // Origin header); servers often send `Vary`, so match hashed assets by URL only.
  const hit = await cache.match(request.url, { ignoreVary: true, ignoreSearch: false });
  if (hit) return hit;
  const res = await fetch(request);
  if (res.ok && res.type === 'basic') await cache.put(request, res.clone());
  return res;
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = request.url;
  if (isEngineAsset(url)) {
    event.respondWith(engineCacheFirst(request));
    return;
  }
  const u = new URL(url);
  if (u.origin !== self.location.origin) return;
  if (request.mode === 'navigate') {
    event.respondWith(shellNetworkFirst(request));
    return;
  }
  if (u.pathname.startsWith(SCOPE.pathname)) event.respondWith(assetCacheFirst(request));
});
