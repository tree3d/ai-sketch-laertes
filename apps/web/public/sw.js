/* global self, caches, fetch, URL */
// Service worker for the installed app. The build fills these
// constants (apps/web/vite.pwa.ts); in development it caches nothing, so editing the app never
// leaves a stale page. In a build the page always comes from the network when the server
// answers, so a new version shows on the next load; the cached shell only covers an offline
// start. Content-hashed /assets/ files are served from the cache. /api is never touched.
const CACHE_ENABLED = false;
const CACHE_VERSION = 'development';
const CACHE_FILES = [];
const CACHE_PREFIX = 'ai-sketch-shell-';
const CACHE_NAME = CACHE_PREFIX + CACHE_VERSION;
const shell = new Set(CACHE_FILES);

self.addEventListener('install', (event) => {
  self.skipWaiting();
  if (CACHE_ENABLED)
    event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.addAll(CACHE_FILES)));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter((key) => key.startsWith(CACHE_PREFIX) && (!CACHE_ENABLED || key !== CACHE_NAME))
          .map((key) => caches.delete(key)),
      );
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('fetch', (event) => {
  if (!CACHE_ENABLED || event.request.method !== 'GET') return;
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin || /^\/api(\/|$)/.test(url.pathname)) return;
  const key = event.request.mode === 'navigate' ? '/index.html' : url.pathname;
  if (!shell.has(key)) return;
  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      if (key.startsWith('/assets/')) return (await cache.match(key)) ?? fetch(event.request);
      try {
        return await fetch(event.request);
      } catch (error) {
        const cached = await cache.match(key);
        if (cached) return cached;
        throw error;
      }
    })(),
  );
});
