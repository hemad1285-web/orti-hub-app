/* ORTI HUB service worker
   - Scope is this app's own directory only (GitHub Pages serves it from /orti-hub-app/).
   - Cache names are prefixed with "orti-hub-". This worker never deletes or modifies
     any cache that does not carry that prefix, so the other ORTI apps' caches are untouched.
*/
const PREFIX = 'orti-hub-';
const VERSION = 'orti-hub-static-v1';
const FILES = [
  './',
  'index.html',
  'style.css',
  'core.js',
  'app.js',
  'manifest.webmanifest',
  'icon-192.png',
  'icon-512.png',
  'apple-touch-icon.png'
];

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(VERSION)
      .then((c) => c.addAll(FILES))
      .then(() => self.skipWaiting())
      .catch(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys
          .filter((k) => k.indexOf(PREFIX) === 0 && k !== VERSION)
          .map((k) => caches.delete(k))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;

  // Only handle requests inside this app's own scope. Anything belonging to another
  // app on the same origin is left completely alone.
  let scopePath;
  try { scopePath = new URL(self.registration.scope).pathname; } catch (_) { scopePath = '/'; }
  let urlPath;
  try { urlPath = new URL(req.url).pathname; } catch (_) { return; }
  if (urlPath.indexOf(scopePath) !== 0) return;

  if (req.mode === 'navigate') {
    e.respondWith(
      fetch(req)
        .then((r) => {
          const copy = r.clone();
          caches.open(VERSION).then((c) => c.put(req, copy)).catch(() => {});
          return r;
        })
        .catch(() => caches.match(req).then((r) => r || caches.match('index.html')))
    );
    return;
  }

  e.respondWith(
    caches.match(req, { ignoreSearch: true }).then((hit) => {
      if (hit) return hit;
      return fetch(req).then((r) => {
        if (r && r.status === 200 && r.type === 'basic') {
          const copy = r.clone();
          caches.open(VERSION).then((c) => c.put(req, copy)).catch(() => {});
        }
        return r;
      }).catch(() => caches.match('index.html'));
    })
  );
});
