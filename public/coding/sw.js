/* eslint-disable */
/**
 * WASM IDE service worker (the only service worker for this scope).
 *
 * 1. Cross-origin isolation for static hosts that cannot send headers
 *    (GitHub Pages): every same-origin response it serves gets
 *    Cross-Origin-Opener-Policy / Cross-Origin-Embedder-Policy headers, which
 *    enables SharedArrayBuffer for the Rust compiler's wasm threads.
 * 2. Offline app shell: build assets are precached per scope and build id
 *    (`wasm-ide-scoped-app-<scope-hash>-<build-id>`), so independent deployments on
 *    the same origin never delete one another's application caches.
 * 3. Offline runtimes: cross-origin runtime files from the pinned runtime CDN
 *    origin that the workers already downloaded, verified (SHA-256) and stored
 *    in the versioned runtime cache are served from there. This worker never
 *    writes runtime entries itself and never deletes shared runtime caches.
 *
 * Placeholders are replaced at build time by the Vite plugin in vite.config.ts.
 */
const BUILD_ID = "ddbebc1e54e0";
const SCOPED_APP_CACHE_PREFIX = "wasm-ide-scoped-app-";
const RUNTIME_CACHE = "wasm-ide-runtime-v2";
const RUNTIME_ORIGIN = "https://mq-cdn-server.sag02094.workers.dev";
const PRECACHE = ["THIRD_PARTY_LICENSES.txt","assets/app--ZucHx_O.js","assets/brotli-dec-wasm-DMd6ttgw.js","assets/brotli_dec_wasm_bg-BK3DOf3U.wasm","assets/clang.worker-XNgOo7XG.js","assets/compiler.wasm-runtime-LOzXE1eS.js","assets/dist-BACIbgKh.js","assets/dist-s_dHV3jt.js","assets/editor-vendor-ohYifFYt.js","assets/index-Ai3gewUh.css","assets/index-D6w3I7wq.js","assets/java-build.worker-Ft-gCys1.js","assets/java-run.worker-DKZNDAPS.js","assets/python.worker-BnJSFQ10.js","assets/rust-build.worker-DWvnRzi_.js","assets/rust-thread.worker-BNufqPRC.js","assets/rust.worker-B1G6quyj.js","assets/rustc-process.worker-BEcdlsBv.js","assets/wasi-run.worker-Cv6UiCC_.js","index.html"];
const rawScope = new URL(self.registration.scope);
const normalizedScope = `${rawScope.origin}${rawScope.pathname.endsWith("/") ? rawScope.pathname : `${rawScope.pathname}/`}`;
const scope = new URL(normalizedScope);
const indexUrl = new URL("index.html", scope).href;
const PRECACHE_URLS = new Set(PRECACHE.map((path) => new URL(path, scope).href));

const ISOLATION_HEADERS = {
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Embedder-Policy": "require-corp",
  "Cross-Origin-Resource-Policy": "same-origin",
};

let appCacheInfoPromise = null;
function getAppCacheInfo() {
  if (!appCacheInfoPromise) {
    appCacheInfoPromise = (async () => {
      const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(normalizedScope));
      const hex = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("").slice(0, 16);
      const prefix = `${SCOPED_APP_CACHE_PREFIX}${hex}-`;
      return { prefix, previousPrefix: `wasm-ide-app-s-${hex}-`, appCache: `${prefix}${BUILD_ID}` };
    })();
  }
  return appCacheInfoPromise;
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      try {
        const { appCache } = await getAppCacheInfo();
        const cache = await caches.open(appCache);
        // Best effort: a failed precache must not prevent isolation; assets
        // are also cached on first use by the fetch handler below.
        await Promise.all(
          PRECACHE.map(async (path) => {
            const url = new URL(path, scope).href;
            try {
              const res = await fetch(url, { cache: "reload" });
              if (res.ok && (url !== indexUrl || isHtml(res))) await cache.put(url, res);
            } catch (_) {
              /* offline or quota: ignore */
            }
          }),
        );
      } catch (_) {
        /* quota or cache open failure must not prevent activation */
      }
      // The previous worker keeps serving its cached shell and its hashed
      // chunks until the last client using that generation is closed.
    })(),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      try {
        const { prefix, previousPrefix, appCache } = await getAppCacheInfo();
        for (const name of await caches.keys()) {
          // Only remove older builds belonging to this exact scope; leave other
          // scopes, legacy un-namespaced caches, and shared runtime caches intact.
          if (name !== appCache && (name.startsWith(prefix) || name.startsWith(previousPrefix))) {
            await caches.delete(name);
          }
        }
      } catch (_) {
        /* storage error must not prevent claiming clients */
      }
      await self.clients.claim();
    })(),
  );
});

function withIsolation(response) {
  if (!response || response.status === 0 || response.type === "opaque" || response.type === "opaqueredirect") return response;
  const headers = new Headers(response.headers);
  for (const [k, v] of Object.entries(ISOLATION_HEADERS)) headers.set(k, v);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

async function putSafe(cacheName, key, response) {
  try {
    const cache = await caches.open(cacheName);
    await cache.put(key, response);
  } catch (_) {
    /* QuotaExceededError etc.: serving still works */
  }
}

function isHtml(response) {
  return /^text\/html(?:\s*;|$)/i.test(response.headers.get("Content-Type") ?? "");
}

async function handleNavigation(event, url) {
  const { appCache } = await getAppCacheInfo();
  const isApp = url.pathname === scope.pathname || url.pathname === new URL(indexUrl).pathname;
  if (isApp) {
    const cached = await caches.match(indexUrl, { cacheName: appCache }).catch(() => undefined);
    if (cached && isHtml(cached)) return withIsolation(cached);
  }
  const res = await fetch(event.request);
  if (isApp && res.ok && res.type === "basic" && isHtml(res) && new URL(res.url).href.startsWith(scope.href)) {
    event.waitUntil(putSafe(appCache, indexUrl, res.clone()));
  }
  return withIsolation(res);
}

async function handleSameOrigin(event, url) {
  const { request } = event;
  const { appCache } = await getAppCacheInfo();
  const cached = await caches.match(request, { cacheName: appCache, ignoreSearch: false }).catch(() => undefined);
  if (cached) return withIsolation(cached);
  const res = await fetch(request);
  if (res.status === 200 && res.type === "basic" && PRECACHE_URLS.has(url.href) && new URL(res.url).href.startsWith(scope.href)) {
    event.waitUntil(putSafe(appCache, request, res.clone()));
  }
  return withIsolation(res);
}

async function handleRuntimeAsset(request) {
  // A retry after a failed integrity check must bypass both caches.
  if (request.cache === "reload" || request.cache === "no-store") return fetch(request);
  try {
    const cache = await caches.open(RUNTIME_CACHE);
    const hit = await cache.match(request.url);
    if (hit) return hit;
  } catch (_) {
    /* fall through to network */
  }
  return fetch(request);
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin === self.location.origin) {
    if (!url.href.startsWith(scope.href)) return;
    if (request.mode === "navigate") event.respondWith(handleNavigation(event, url));
    else event.respondWith(handleSameOrigin(event, url));
    return;
  }
  if (url.protocol === "https:" && request.mode === "cors" && url.origin === RUNTIME_ORIGIN) {
    event.respondWith(handleRuntimeAsset(request));
  }
  // Other cross-origin requests go to the network untouched.
});

self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "GET_VERSION") {
    void getAppCacheInfo().then(({ appCache }) => {
      event.source && event.source.postMessage({ type: "VERSION", buildId: BUILD_ID, appCache });
    });
  }
});
