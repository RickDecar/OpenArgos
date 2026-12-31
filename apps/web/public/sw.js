/* OpenArgos Offline-Ready App Shell Service Worker
 * Precaches the complete Vite entry bundle + CSS + icons at install time (injected by vite.config.ts).
 * Strictly caches same-origin static app shell assets ONLY.
 * Never intercepts /api/*, /ws, non-GET requests, or cross-origin telemetry/tiles.
 */
const CACHE_NAME = 'openargos-shell-dev';
const APP_SHELL_URLS = [
  '/',
  '/index.html',
  '/manifest.webmanifest',
  '/favicon.svg',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) =>
        Promise.all(
          APP_SHELL_URLS.map(async (assetPath) => {
            const res = await fetch(assetPath, { cache: 'reload' });
            if (res.ok) await cache.put(assetPath, res);
          }),
        ),
      )
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key.startsWith('openargos-shell-') && key !== CACHE_NAME)
            .map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

function isHashedAssetPath(pathname) {
  return pathname.startsWith('/assets/');
}

function isUnhashedIconPath(pathname) {
  return pathname === '/favicon.svg' || pathname.startsWith('/icons/');
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  // Never intercept cross-origin requests, BFF API calls, or WebSocket upgrades
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/') || url.pathname === '/ws') return;

  // Network-first for HTML navigation & manifest so new versions take effect immediately
  if (req.mode === 'navigate' || url.pathname === '/manifest.webmanifest') {
    const cacheKey = req.mode === 'navigate' ? '/index.html' : '/manifest.webmanifest';
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res.ok && res.type === 'basic') {
            const copy = res.clone();
            void caches.open(CACHE_NAME).then((cache) => cache.put(cacheKey, copy));
          }
          return res;
        })
        .catch(async () => {
          const cached = await caches.match(cacheKey, { ignoreVary: true });
          return cached ?? Response.error();
        }),
    );
    return;
  }

  // Immutable hashed Vite chunks: cache-first matched by pathname (crossorigin/Vary safe)
  if (isHashedAssetPath(url.pathname)) {
    const assetKey = url.pathname;
    event.respondWith(
      caches.match(assetKey, { ignoreVary: true }).then((cached) => {
        if (cached) return cached;
        return fetch(req).then((res) => {
          if (res.ok && res.type === 'basic') {
            const copy = res.clone();
            void caches.open(CACHE_NAME).then((cache) => cache.put(assetKey, copy));
          }
          return res;
        });
      }),
    );
    return;
  }

  // Unhashed icons/favicon: stale-while-revalidate so updates never stay permanently stuck
  if (isUnhashedIconPath(url.pathname)) {
    const iconKey = url.pathname;
    event.respondWith(
      caches.match(iconKey, { ignoreVary: true }).then((cached) => {
        const netPromise = fetch(req)
          .then((res) => {
            if (res.ok && res.type === 'basic') {
              const copy = res.clone();
              void caches.open(CACHE_NAME).then((cache) => cache.put(iconKey, copy));
            }
            return res;
          })
          .catch(() => cached ?? Response.error());
        return cached ?? netPromise;
      }),
    );
  }
});
