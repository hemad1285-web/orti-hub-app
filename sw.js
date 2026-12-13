/* ORTI HUB service worker
   Version: v4 - source-bound cache retirement (2026-12-08)
   Newer-version protection: a cache newer than this one is never deleted.

   Rules this file must always keep:
   1) Cache names carry the "orti-hub-" prefix. This worker only reads, writes or deletes
      caches with that prefix, so the other ORTI apps' caches are never touched.
   2) It only intercepts requests inside its own scope (/orti-hub-app/).
   3) Every fetch path resolves to a real Response object. It never resolves to null or
      undefined, because that aborts the navigation with
      "FetchEvent.respondWith received an error: Returned response is null".
   4) Core files must all store, otherwise the new version is not adopted. Optional files
      are best effort and never sink the install.
   5) The previous cache is NOT deleted by the activation that installs this version.
      It is removed only after this version is proven complete and has served the app.
   6) Only caches strictly OLDER than this version are ever retired. A cache whose version
      number is above this version's is never deleted, whatever else happens.

   Bump VERSION on every deploy so devices pick up the new files.
*/
const PREFIX = 'orti-hub-';
const VERSION = 'orti-hub-static-v7';

let SCOPE_URL;
try { SCOPE_URL = new URL(self.registration.scope); }
catch (_) { SCOPE_URL = new URL('./', self.location.href); }

const BASE_PATH = SCOPE_URL.pathname;                    // "/orti-hub-app/"
const ROOT_HREF = new URL('./', SCOPE_URL).href;         // ".../orti-hub-app/"
const INDEX_HREF = new URL('index.html', SCOPE_URL).href;

// Without these the app cannot run at all. "./" is the app root itself.
const CORE = ['./', 'index.html', 'style.css', 'core2.release.js', 'mig.release.js', 'app.js'];
// Nice to have; a failure here must not block anything.
const OPTIONAL = ['manifest.webmanifest', 'icon-192.png', 'icon-512.png', 'apple-touch-icon.png'];
const FILES = CORE.concat(OPTIONAL);

const abs = (p) => new URL(p, SCOPE_URL).href;

// Numeric order of a cache name: "orti-hub-static-v7" -> 7. Anything that does not carry
// a readable number returns null and is never treated as older.
function versionNum(name) {
  const m = /^orti-hub-static-v(\d+)$/.exec(String(name || ''));
  return m ? parseInt(m[1], 10) : null;
}

/* ---------- helpers ---------- */

async function openCache(name) {
  try { return await caches.open(name || VERSION); } catch (_) { return null; }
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
// True only when the response is ok AND it is actually stored.
async function fetchAndStore(cache, href) {
  if (!cache) return false;
  try {
    const res = await fetch(freshInput(href));
    if (res && res.ok) return await putSafe(cache, href, res);
  } catch (_) {}
  try {
    const res = await fetch(href);
    if (res && res.ok) return await putSafe(cache, href, res);
  } catch (_) {}
  return false;
}

// Fills every core file. Returns the name of the first one that could not be stored,
// or null when the core is whole.
async function fillCore(cache) {
  if (!cache) return CORE[0];
  for (const f of CORE) {
    if (!(await fetchAndStore(cache, abs(f)))) return f;
  }
  await ensureShellKeys(cache);
  return null;
}

// Best effort. Returns the names that did not store, so the install can record them
// without failing over them.
async function fillOptional(cache) {
  const failed = [];
  if (!cache) return OPTIONAL.slice();
  for (const f of OPTIONAL) {
    try {
      if (!(await fetchAndStore(cache, abs(f)))) failed.push(f);
    } catch (_) { failed.push(f); }
  }
  await ensureShellKeys(cache);
  return failed;
}

// Refill everything, best effort, exactly as the live v3 does it. Used by activate.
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

async function isComplete(cache) {
  if (!cache) return false;
  for (const f of CORE) {
    const hit = await matchUrl(cache, abs(f));
    if (!hit || !hit.ok) return false;
  }
  return true;
}

// Complete is not the same as usable: the shell itself has to be a real HTML page,
// not an error page and not an empty body.
async function shellServable(cache) {
  if (!cache) return false;
  const hit = (await matchUrl(cache, ROOT_HREF)) || (await matchUrl(cache, INDEX_HREF));
  if (!hit || !hit.ok) return false;
  const type = (hit.headers && hit.headers.get('content-type')) || '';
  if (type && type.indexOf('text/html') === -1) return false;
  try {
    const body = await hit.clone().text();
    return body.length > 0 && /<html|<!doctype/i.test(body);
  } catch (_) { return false; }
}

// The shell lives under both "/orti-hub-app/" and "/orti-hub-app/index.html".
async function ensureShellKeys(cache) {
  const idx = await matchUrl(cache, INDEX_HREF);
  const root = await matchUrl(cache, ROOT_HREF);
  if (idx && !root) await putSafe(cache, ROOT_HREF, idx.clone());
  if (root && !idx) await putSafe(cache, INDEX_HREF, root.clone());
}

// Returns the response AND where it came from. "previous" means the page was served by
// another cache of ours, which is never proof that this version works.
async function matchShell(cache, req) {
  const order = [req && req.url, ROOT_HREF, INDEX_HREF];
  for (const href of order) {
    const hit = await matchUrl(cache, href);
    if (hit) return { res: hit, source: 'current' };
  }
  // Last look: any other cache of ours that still holds the shell.
  try {
    const keys = (await caches.keys()).filter((k) => k.indexOf(PREFIX) === 0 && k !== VERSION);
    for (const k of keys) {
      const c = await caches.open(k);
      const hit = (await matchUrl(c, ROOT_HREF)) || (await matchUrl(c, INDEX_HREF));
      if (hit) return { res: hit, source: 'previous' };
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

/* ---------- retirement ---------- */

let cleanupDone = false;
// A proof (a page served from this version's own complete, usable cache) only arms a
// timer. The deletion itself runs in that timer's own task, never inside a request that
// serves a page, and only after a quiet window in which no page was served from the old
// cache. If the worker is terminated before the timer runs, nothing is deleted and the
// next proven load arms it again: the failure direction is always "the old cache stays".
let retireProven = false;
let retireTimer = null;
let docInFlight = 0;
// Bumped by every page request, so a retirement that was already awaiting can tell that
// a request happened in between.
let docEpoch = 0;
const RETIRE_QUIET_MS = 8000;

function armRetire() {
  if (cleanupDone || !retireProven) return;
  if (retireTimer) { try { clearTimeout(retireTimer); } catch (_) {} }
  retireTimer = setTimeout(() => { retireTimer = null; retireNow(); }, RETIRE_QUIET_MS);
}

// Runs in its own task. Nothing outside the "orti-hub-" prefix is ever touched, and
// nothing newer than this version is ever deleted.
async function retireNow() {
  if (cleanupDone) return false;
  // Entry guard: a page request is being served right now.
  if (docInFlight > 0) { armRetire(); return false; }
  const epoch = docEpoch;
  try {
    const cache = await openCache(VERSION);
    if (!(await isComplete(cache)) || !(await shellServable(cache))) return false;
    const keys = await caches.keys();
    // Newer-version protection: only a cache this version can prove is older may be
    // retired. A cache numbered above VERSION (a rollback to an older worker, or a newer
    // worker that already installed) stays, and so does a name with no readable number.
    const mine = versionNum(VERSION);
    const retirable = keys.filter((k) => {
      if (k.indexOf(PREFIX) !== 0 || k === VERSION) return false;
      const n = versionNum(k);
      return mine !== null && n !== null && n < mine;
    });
    if (!retirable.length) { cleanupDone = true; return true; }
    // Last gate. Nothing awaits between this check and the delete calls below, so no
    // page request can start in that gap; the epoch catches a request that started and
    // finished while this function was awaiting.
    if (docInFlight > 0 || docEpoch !== epoch) { armRetire(); return false; }
    await Promise.all(retirable.map((k) => caches.delete(k)));
    cleanupDone = true;
    return true;
  } catch (_) {
    return false;
  }
}

/* ---------- lifecycle ---------- */

self.addEventListener('install', (e) => {
  e.waitUntil((async () => {
    const cache = await openCache(VERSION);
    // Core first: if any of them fails to store, this install fails and the running
    // version stays in place instead of being replaced by a broken one.
    const badCore = await fillCore(cache);
    if (badCore) throw new Error('core file failed to cache: ' + badCore);
    // Optional: best effort, recorded, never blocks adoption.
    const failed = await fillOptional(cache);
    if (failed.length) {
      try { console.warn('orti-hub: optional files not cached: ' + failed.join(',')); } catch (_) {}
    }
    try { await self.skipWaiting(); } catch (_) {}
  })());
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    // Deliberately deletes nothing. The previous cache stays as a safety net until this
    // version is proven complete and has served the app at least once; the removal itself
    // happens in retireNow, in its own task, and never here.
    try {
      const cache = await openCache(VERSION);
      if (!(await isComplete(cache))) await fillShell(cache);
    } catch (_) {}
    try { await self.clients.claim(); } catch (_) {}
  })());
});

// The app pings this on every launch while online, so a partly filled cache
// repairs itself instead of failing later in airplane mode.
// It only ever refills this version's own cache: it deletes nothing and it is not proof
// that this version works, so it never arms or resets the retirement.
self.addEventListener('message', (e) => {
  const data = e && e.data;
  if (!data || data.type !== 'ORTI_HUB_WARM') return;
  e.waitUntil((async () => {
    try {
      const cache = await openCache(VERSION);
      if (!cache) return;
      for (const f of CORE) {
        const href = abs(f);
        if (!(await matchUrl(cache, href))) await fetchAndStore(cache, href);
      }
      for (const f of OPTIONAL) {
        const href = abs(f);
        if (!(await matchUrl(cache, href))) {
          try { await fetchAndStore(cache, href); } catch (_) {}
        }
      }
      await ensureShellKeys(cache);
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
  docInFlight += 1;
  docEpoch += 1;
  try {
    const cache = await openCache(VERSION);
    const hit = await matchShell(cache, req);
    if (hit) {
      try {
        fetchWithTimeout(freshInput(ROOT_HREF), 8000)
          .then((res) => { if (res && res.ok) putSafe(cache, ROOT_HREF, res); })
          .catch(() => {});
      } catch (_) {}
      // Completeness is decided once, at serve time. A refill that finishes later in this
      // same request must not retroactively become a reason to retire the old version.
      const complete = await isComplete(cache);
      if (!cleanupDone) {
        // Only a page this version served itself proves it usable. A page that came from
        // another cache of ours means this version is not proven yet, so the other cache
        // stays as the safety net.
        if (hit.source === 'current' && complete) {
          if (!retireProven) retireProven = await shellServable(cache);
          if (retireProven) armRetire();
        } else if (retireProven) {
          // This page came from an older cache, so it is still needed: restart the window.
          armRetire();
        }
      }
      return hit.res;
    }

    const res = await fetchWithTimeout(freshInput(req.url), 8000);
    if (res && res.ok) {
      await putSafe(cache, ROOT_HREF, res.clone());
      await ensureShellKeys(cache);
      return res;
    }
    if (res) return res;
  } catch (_) {}
  finally { docInFlight -= 1; }

  return offlinePage();
}

async function handleAsset(req) {
  try {
    const cache = await openCache(VERSION);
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
