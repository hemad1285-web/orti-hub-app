/* ORTI HUB service worker
   Version: v3 - offline hardening (2026-12-03)

   Rules this file must always keep:
   1) Cache names carry the "orti-hub-" prefix. This worker only reads, writes or deletes
      caches with that prefix, so the other ORTI apps' caches are never touched.
   2) It only intercepts requests inside its own scope (/orti-hub-app/).
   3) Every fetch path resolves to a real Response object. It never resolves to null or
      undefined, because that aborts the navigation with
      "FetchEvent.respondWith received an error: Returned response is null".

   Bump VERSION on every deploy so devices pick up the new files.
*/
const PREFIX = 'orti-hub-';
const VERSION = 'orti-hub-static-v3';

let SCOPE_URL;
try { SCOPE_URL = new URL(self.registration.scope); }
catch (_) { SCOPE_URL = new URL('./', self.location.href); }

const BASE_PATH = SCOPE_URL.pathname;                    // "/orti-hub-app/"
const ROOT_HREF = new URL('./', SCOPE_URL).href;         // ".../orti-hub-app/"
const INDEX_HREF = new URL('index.html', SCOPE_URL).href;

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

const abs = (p) => new URL(p, SCOPE_URL).href;

/* ---------- helpers ---------- */

async function openCache() {
  try { return await caches.open(VERSION); } catch (_) { return null; }
}

async function putSafe(cache, key, res) {
  if (!cache || !res) return false;
  try { await cache.put(key, res); return true; } catch (_) { return false; }
}

// Match by URL string first: the most compatible form on iOS Safari.
async function matchUrl(cache, href) {
  if (!cache || !href) return null;
  try {
    const r = await cache.match(href, { ignoreSearch: true });
    if (r) return r;
  } catch (_) {}
  try {
    const r = await cache.match(new Request(href), { ignoreSearch: true });
    if (r) return r;
  } catch (_) {}
  return null;
}

function fetchWithTimeout(input, ms) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) { settled = true; reject(new Error('timeout')); }
    }, ms);
    fetch(input).then((res) => {
      if (!settled) { settled = true; clearTimeout(timer); resolve(res); }
    }).catch((err) => {
      if (!settled) { settled = true; clearTimeout(timer); reject(err); }
    });
  });
}

// Bypass the browser's HTTP cache: GitHub Pages caches for 10 minutes, and a stale
// copy here would freeze old app files into the offline cache.
function freshInput(href) {
  try { return new Request(href, { cache: 'reload' }); } catch (_) { return href; }
}

// One file at a time: a single failed request must never leave the shell empty.
async function fetchAndStore(cache, href) {
  if (!cache) return false;
  try {
    const res = await fetch(freshInput(href));
    if (res && res.ok) { await putSafe(cache, href, res); return true; }
  } catch (_) {}
  try {
    const res = await fetch(href);
    if (res && res.ok) { await putSafe(cache, href, res); return true; }
  } catch (_) {}
  return false;
}

async function fillShell(cache) {
  if (!cache) return 0;
  let ok = 0;
  for (const f of FILES) {
    if (await fetchAndStore(cache, abs(f))) ok++;
  }
  // Keep the entry point reachable under both spellings of the app URL.
  const root = await matchUrl(cache, ROOT_HREF);
  const index = await matchUrl(cache, INDEX_HREF);
  if (root && !index) await putSafe(cache, INDEX_HREF, root.clone());
  if (index && !root) await putSafe(cache, ROOT_HREF, index.clone());
  return ok;
}

async function matchShell(cache, req) {
  const order = [req && req.url, ROOT_HREF, INDEX_HREF];
  for (const href of order) {
    const hit = await matchUrl(cache, href);
    if (hit) return hit;
  }
  // Last look: any cache of ours that still holds the shell.
  try {
    const keys = (await caches.keys()).filter((k) => k.indexOf(PREFIX) === 0);
    for (const k of keys) {
      const c = await caches.open(k);
      const hit = (await matchUrl(c, ROOT_HREF)) || (await matchUrl(c, INDEX_HREF));
      if (hit) return hit;
    }
  } catch (_) {}
  return null;
}

function offlinePage() {
  const html = '<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<title>ORTI HUB - غير متصل</title></head>' +
    '<body style="margin:0;background:#0b0b0c;color:#eee;font-family:system-ui,-apple-system,sans-serif;' +
    'display:flex;align-items:center;justify-content:center;min-height:100vh;text-align:center">' +
    '<div style="padding:24px;max-width:420px">' +
    '<h1 style="font-size:20px;margin:0 0 12px">ORTI HUB</h1>' +
    '<p style="line-height:1.7;color:#bbb">النسخة المحفوظة على الجهاز غير مكتملة، والتطبيق مش متصل بالإنترنت دلوقتي. ' +
    'افتح التطبيق مرة واحدة والنت شغال، وبعدها هيشتغل بدون نت.</p>' +
    '<button onclick="location.reload()" style="margin-top:16px;padding:10px 18px;border-radius:10px;' +
    'border:1px solid #444;background:#1a1a1d;color:#eee;font-size:15px">إعادة المحاولة</button>' +
    '</div></body></html>';
  return new Response(html, {
    status: 200,
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }
  });
}

/* ---------- lifecycle ---------- */

self.addEventListener('install', (e) => {
  e.waitUntil((async () => {
    try {
      const cache = await openCache();
      await fillShell(cache);
    } catch (_) {}
    try { await self.skipWaiting(); } catch (_) {}
  })());
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    try {
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter((k) => k.indexOf(PREFIX) === 0 && k !== VERSION)
          .map((k) => caches.delete(k))
      );
    } catch (_) {}

    // Self-heal: iOS Safari can drop cached data, and an interrupted install can
    // leave the shell empty. Refill it now, while there may still be a network.
    try {
      const cache = await openCache();
      const hasShell = (await matchUrl(cache, ROOT_HREF)) || (await matchUrl(cache, INDEX_HREF));
      if (!hasShell) await fillShell(cache);
    } catch (_) {}

    try { await self.clients.claim(); } catch (_) {}
  })());
});

// The app pings this on every launch while online, so a partly filled cache
// repairs itself instead of failing later in airplane mode.
self.addEventListener('message', (e) => {
  const data = e && e.data;
  if (!data || data.type !== 'ORTI_HUB_WARM') return;
  e.waitUntil((async () => {
    try {
      const cache = await openCache();
      if (!cache) return;
      for (const f of FILES) {
        const href = abs(f);
        if (!(await matchUrl(cache, href))) await fetchAndStore(cache, href);
      }
      const root = await matchUrl(cache, ROOT_HREF);
      const index = await matchUrl(cache, INDEX_HREF);
      if (root && !index) await putSafe(cache, INDEX_HREF, root.clone());
      if (index && !root) await putSafe(cache, ROOT_HREF, index.clone());
    } catch (_) {}
  })());
});

/* ---------- fetch ---------- */

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (!req || req.method !== 'GET') return;

  let url;
  try { url = new URL(req.url); } catch (_) { return; }

  // Other origins and other apps on the same origin are not ours to handle.
  if (url.origin !== SCOPE_URL.origin) return;
  if (url.pathname.indexOf(BASE_PATH) !== 0) return;
  if (req.headers && req.headers.get('range')) return;

  const isDocument = req.mode === 'navigate' || req.destination === 'document';
  e.respondWith(isDocument ? handleDocument(req) : handleAsset(req));
});

// Cache first, so an offline launch is served from the device immediately and
// never waits on a dead network. The copy is refreshed in the background.
async function handleDocument(req) {
  try {
    const cache = await openCache();
    const hit = await matchShell(cache, req);
    if (hit) {
      try {
        fetchWithTimeout(freshInput(ROOT_HREF), 8000)
          .then((res) => { if (res && res.ok) putSafe(cache, ROOT_HREF, res); })
          .catch(() => {});
      } catch (_) {}
      return hit;
    }

    const res = await fetchWithTimeout(freshInput(req.url), 8000);
    if (res && res.ok) {
      await putSafe(cache, ROOT_HREF, res.clone());
      return res;
    }
    if (res) return res;
  } catch (_) {}

  return offlinePage();
}

async function handleAsset(req) {
  try {
    const cache = await openCache();
    const hit = await matchUrl(cache, req.url);
    if (hit) return hit;

    const res = await fetch(req);
    if (res) {
      if (res.ok && res.type === 'basic') putSafe(cache, req.url, res.clone());
      return res;
    }
  } catch (_) {}

  // Offline and not in the cache: still a real Response, never null.
  return new Response('', { status: 504, statusText: 'Offline' });
}
