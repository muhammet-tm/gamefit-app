// GameFit service worker.
// Strategy: network-first for navigations (new deploys always win; offline
// falls back to the cached shell), cache-first for hashed /assets (immutable).
// v2 (2026-11-28): v1 cached whatever came back for an /assets/ address,
// including the app's HTML page when a file no longer existed. Bumping the
// version makes every browser throw the old cache away on activation.
const VERSION = 'gamefit-v2';
const SHELL = '/';

/** A response worth keeping under an /assets/ address: it succeeded and it is not a web page. */
function isCacheableAsset(res) {
  if (!res || !res.ok) return false;
  const type = (res.headers.get('content-type') || '').toLowerCase();
  return !type.includes('text/html');
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(VERSION).then((cache) => cache.add(SHELL)).then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))),
    ).then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return; // never touch API calls

  // hashed build assets: immutable, cache-first
  if (url.pathname.startsWith('/assets/')) {
    event.respondWith(
      caches.match(request).then((hit) =>
        hit || fetch(request).then((res) => {
          // Only a real asset goes into the cache. The host answers an
          // address that does not exist with the app's HTML page and a 200
          // (the single-page-app fallback), so after a deploy a request for a
          // script that is gone gets HTML back. Cached under the script's
          // address, that page would be served as the script on every later
          // load, and the app would stay broken until the cache was cleared.
          // So: successful responses only, and never text/html.
          if (isCacheableAsset(res)) {
            const copy = res.clone();
            caches.open(VERSION).then((c) => c.put(request, copy));
          }
          return res;
        }),
      ),
    );
    return;
  }

  // navigations: network-first with offline fallback to the app shell
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((res) => {
          const copy = res.clone();
          caches.open(VERSION).then((c) => c.put(SHELL, copy));
          return res;
        })
        .catch(() => caches.match(SHELL)),
    );
  }
});
