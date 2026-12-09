'use strict';

/* ORTI HUB — core.js
   Data layer (IndexedDB), crypto (WebCrypto), activity log, storage.
   No external libraries. No secrets stored anywhere. */

const APP_VERSION = '1.0.4';
const SCHEMA_VERSION = 1;
const DB_NAME = 'orti-hub-db';
const DB_VERSION = 1;

/* Backup schema versions this build can restore. A file whose schema is not in this list
   is refused with a message naming the file's version and the accepted ones. Release B
   adds 2 here when the schema moves. */
const SUPPORTED_SCHEMA_VERSIONS = [1];

const STORES = [
  'settings', 'ai_tools', 'tasks', 'results', 'notes',
  'activity_log', 'audit_log', 'integration_log', 'backup_meta',
  'pre_restore_snapshot'
];
const KV_STORES = ['settings', 'backup_meta'];
const SNAPSHOT_STORE = 'pre_restore_snapshot';
const SNAPSHOT_ID = 'latest';

const ACTIVITY_MAX = 500;
const ACTIVITY_DAYS = 90;
const AUDIT_MAX = 100;

const KDF_ITERATIONS = 600000;
const BACKUP_FORMAT = 'orti-hub-backup';
const BACKUP_FORMAT_VERSION = 1;

/* The four apps. URLs are the verified live links. */
const APPS = [
  { id: 'rotini',   name: 'ROTINI — روتيني',   desc: 'المهام اليومية والأولويات والمشاريع والإنجاز وBrain Dump', url: 'https://hemad1285-web.github.io/rotini-app/' },
  { id: 'hisabati', name: 'HISABATI — حساباتي', desc: 'الإيرادات والمصروفات ورأس المال والتحويلات والالتزامات', url: 'https://hemad1285-web.github.io/hisabati-app/' },
  { id: 'warshti',  name: 'WARSHTI — ورشتي',   desc: 'الإنشاءات والتشطيبات والغرف والمهام والمشتريات والفواتير', url: 'https://hemad1285-web.github.io/warshti-app/' },
  { id: 'afkari',   name: 'AFKARI — أفكاري',   desc: 'استقبال الأفكار والتسجيلات الصوتية ومساحة التفكير والمرفقات', url: 'https://hemad1285-web.github.io/afkari-app/' }
];

/* AI tools agreed for the directory. Phase 2 stores them read-only;
   the interactive directory and manual handoff arrive in phase 3. */
const AI_TOOLS_SEED = [
  { id: 'chatgpt',  name: 'ChatGPT',       category: 'نصوص ومحادثة', mode: 'manual', status: 'planned' },
  { id: 'claude',   name: 'Claude',        category: 'نصوص ومحادثة', mode: 'manual', status: 'planned' },
  { id: 'gemini',   name: 'Gemini',        category: 'نصوص ومحادثة', mode: 'manual', status: 'planned' },
  { id: 'grok',     name: 'Grok',          category: 'نصوص ومحادثة', mode: 'manual', status: 'planned' },
  { id: 'runway',   name: 'Runway',        category: 'فيديو',        mode: 'manual', status: 'planned' },
  { id: 'flow',     name: 'Flow',          category: 'فيديو',        mode: 'manual', status: 'planned' },
  { id: 'klingai',  name: 'KLINGAI',       category: 'فيديو',        mode: 'manual', status: 'planned' },
  { id: 'banana',   name: 'Banana Pro',    category: 'صور',          mode: 'manual', status: 'planned' },
  { id: 'aexpress', name: 'Adobe Express', category: 'تصميم',        mode: 'manual', status: 'planned' },
  { id: 'lovable',  name: 'Lovable',       category: 'بناء تطبيقات', mode: 'manual', status: 'planned' }
];

/* ---------- small utilities ---------- */

function uid() {
  const rnd = (crypto.getRandomValues(new Uint8Array(6))).reduce((s, b) => s + b.toString(16).padStart(2, '0'), '');
  return Date.now().toString(36) + '-' + rnd;
}

function nowISO() { return new Date().toISOString(); }

function fmtDate(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '—';
  try {
    return d.toLocaleString('ar-EG', {
      year: 'numeric', month: 'short', day: 'numeric',
      hour: '2-digit', minute: '2-digit'
    });
  } catch (_) { return d.toISOString().slice(0, 16).replace('T', ' '); }
}

function fmtDay(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '—';
  try { return d.toLocaleDateString('ar-EG', { year: 'numeric', month: 'long', day: 'numeric' }); }
  catch (_) { return d.toISOString().slice(0, 10); }
}

function daysSince(iso) {
  if (!iso) return null;
  const d = new Date(iso).getTime();
  if (isNaN(d)) return null;
  return Math.floor((Date.now() - d) / 86400000);
}

function fmtBytes(n) {
  if (n === null || n === undefined || isNaN(n)) return '—';
  const u = ['بايت', 'كيلوبايت', 'ميجابايت', 'جيجابايت'];
  let i = 0, v = n;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
  return (v < 10 ? v.toFixed(1) : Math.round(v)) + ' ' + u[i];
}

function esc(s) {
  return String(s === null || s === undefined ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/* Stable JSON: object keys sorted, so hashes are reproducible. */
function canonical(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  const keys = Object.keys(value).sort();
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + canonical(value[k])).join(',') + '}';
}

/* ---------- base64 ---------- */

function b64FromBuf(buf) {
  const bytes = new Uint8Array(buf);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

function bufFromB64(str) {
  const bin = atob(str);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/* ---------- IndexedDB ---------- */

let _db = null;

/* The device database is newer than this build. Typed, so the app can show its own
   message and a reload button instead of the generic error card. */
function dbVersionTooNew(deviceVersion) {
  const e = new Error('قاعدة البيانات على هذا الجهاز أحدث من هذه النسخة من التطبيق');
  e.name = 'HubVersionError';
  e.code = 'DB_VERSION_TOO_NEW';
  e.deviceVersion = deviceVersion;
  e.buildVersion = DB_VERSION;
  return e;
}

/* One raw open. Without a version it opens whatever the device already has, and creates
   the database at version 1 the first time; with a version it runs the upgrade. */
function openRaw(version) {
  return new Promise((resolve, reject) => {
    const req = version === undefined ? indexedDB.open(DB_NAME) : indexedDB.open(DB_NAME, version);
    req.onupgradeneeded = () => {
      const db = req.result;
      STORES.forEach((name) => {
        if (db.objectStoreNames.contains(name)) return;
        if (KV_STORES.indexOf(name) !== -1) db.createObjectStore(name, { keyPath: 'k' });
        else db.createObjectStore(name, { keyPath: 'id' });
      });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('تعذر فتح قاعدة البيانات'));
    req.onblocked = () => reject(new Error('قاعدة البيانات مقفولة في تبويب آخر'));
  });
}

/* Opens without a version first, so the device decides: it upgrades only when the device
   is older than this build, refuses when the device is newer, and lets go of the
   connection when a newer build asks for an upgrade. */
async function openDB() {
  if (_db) return _db;
  let db = await openRaw();
  const deviceVersion = db.version;
  if (deviceVersion > DB_VERSION) {
    try { db.close(); } catch (_) {}
    throw dbVersionTooNew(deviceVersion);
  }
  if (deviceVersion < DB_VERSION) {
    try { db.close(); } catch (_) {}
    db = await openRaw(DB_VERSION);
  }
  // A newer build is asking to upgrade: release the connection so it is not blocked.
  db.onversionchange = () => {
    try { db.close(); } catch (_) {}
    if (_db === db) _db = null;
  };
  db.onclose = () => { if (_db === db) _db = null; };
  _db = db;
  return db;
}

function reqP(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function dbAll(store) {
  const db = await openDB();
  return reqP(db.transaction(store, 'readonly').objectStore(store).getAll());
}
async function dbGet(store, key) {
  const db = await openDB();
  return reqP(db.transaction(store, 'readonly').objectStore(store).get(key));
}
async function dbPut(store, value) {
  const db = await openDB();
  return reqP(db.transaction(store, 'readwrite').objectStore(store).put(value));
}
async function dbDel(store, key) {
  const db = await openDB();
  return reqP(db.transaction(store, 'readwrite').objectStore(store).delete(key));
}
async function dbCount(store) {
  const db = await openDB();
  return reqP(db.transaction(store, 'readonly').objectStore(store).count());
}

/* Dump every store except the internal snapshot (never nested into a backup). */
async function dumpAll() {
  const out = {};
  for (const s of STORES) {
    if (s === SNAPSHOT_STORE) continue;
    out[s] = await dbAll(s);
  }
  return out;
}

function countsOf(tables) {
  const c = {};
  Object.keys(tables).forEach((k) => { c[k] = (tables[k] || []).length; });
  return c;
}

/* Replace all stores atomically: one readwrite transaction across every store.
   Any failure aborts the whole transaction and the database is left unchanged. */
async function replaceAll(tables) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const names = STORES.filter((s) => s !== SNAPSHOT_STORE);
    let tx;
    try { tx = db.transaction(names, 'readwrite'); }
    catch (e) { reject(e); return; }

    tx.oncomplete = () => resolve(true);
    tx.onerror = () => reject(tx.error || new Error('فشلت المعاملة'));
    tx.onabort = () => reject(tx.error || new Error('أُلغيت المعاملة'));

    try {
      names.forEach((name) => {
        const os = tx.objectStore(name);
        os.clear();
        const rows = tables[name] || [];
        rows.forEach((row) => {
          if (KV_STORES.indexOf(name) !== -1) os.put({ k: row.k, v: row.v });
          else os.put(row);
        });
      });
    } catch (e) {
      try { tx.abort(); } catch (_) {}
      reject(e);
    }
  });
}

/* Stores this device has but the file does not carry are kept as they are. Returns the
   tables to write and the names of the stores that were preserved. */
async function mergePreserved(tables) {
  const current = await dumpAll();
  const merged = {};
  const preserved = [];
  STORES.forEach((name) => {
    if (name === SNAPSHOT_STORE) return;
    if (Object.prototype.hasOwnProperty.call(tables, name)) {
      merged[name] = tables[name] || [];
    } else {
      merged[name] = current[name] || [];
      preserved.push(name);
    }
  });
  return { tables: merged, preserved: preserved };
}

/* Restore through one atomic replaceAll, after merging in the stores the file does not
   carry. Returns what came from the file and what stayed on the device. */
async function restoreBackup(tables) {
  const merged = await mergePreserved(tables);
  await replaceAll(merged.tables);
  const restored = Object.keys(merged.tables).filter((k) => merged.preserved.indexOf(k) === -1);
  return { restored: restored, preserved: merged.preserved };
}

/* ---------- settings ---------- */

async function getSetting(key, def) {
  const row = await dbGet('settings', key);
  return row && row.v !== undefined ? row.v : def;
}
async function setSetting(key, value) {
  await dbPut('settings', { k: key, v: value });
}

/* ---------- activity / audit log ---------- */

async function pruneActivity() {
  const rows = await dbAll('activity_log');
  const cutoff = Date.now() - ACTIVITY_DAYS * 86400000;
  let kept = rows.filter((r) => new Date(r.ts).getTime() >= cutoff);
  kept.sort((a, b) => new Date(a.ts) - new Date(b.ts));
  let removed = rows.length - kept.length;
  if (kept.length > ACTIVITY_MAX) {
    removed += kept.length - ACTIVITY_MAX;
    kept = kept.slice(kept.length - ACTIVITY_MAX);
  }
  if (removed > 0) {
    const keepIds = new Set(kept.map((r) => r.id));
    for (const r of rows) if (!keepIds.has(r.id)) await dbDel('activity_log', r.id);
    await dbPut('activity_log', {
      id: uid(), ts: nowISO(), type: 'log_pruned',
      detail: 'تم حذف ' + removed + ' حدث قديم حسب سياسة الاحتفاظ'
    });
  }
  return removed;
}

/* detail must never contain task text, money values, passwords or AI results. */
async function logActivity(type, detail) {
  await dbPut('activity_log', { id: uid(), ts: nowISO(), type: type, detail: detail || '' });
  try { await pruneActivity(); } catch (_) {}
}

async function logAudit(type, detail) {
  await dbPut('audit_log', { id: uid(), ts: nowISO(), type: type, detail: detail || '' });
  const rows = await dbAll('audit_log');
  if (rows.length > AUDIT_MAX) {
    rows.sort((a, b) => new Date(a.ts) - new Date(b.ts));
    const drop = rows.slice(0, rows.length - AUDIT_MAX);
    for (const r of drop) await dbDel('audit_log', r.id);
    await logActivity('audit_pruned', 'تم حذف ' + drop.length + ' حدث تدقيق قديم');
  }
}

/* ---------- crypto ---------- */

async function sha256Hex(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function deriveKey(password, salt, iterations) {
  const base = await crypto.subtle.importKey(
    'raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey']
  );
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt: salt, iterations: iterations, hash: 'SHA-256' },
    base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']
  );
}

/* Build the encrypted backup object (format v1). */
async function buildBackup(password) {
  const tables = await dumpAll();
  const counts = countsOf(tables);
  const body = {
    schema_version: SCHEMA_VERSION,
    app_version: APP_VERSION,
    exported_at: nowISO(),
    counts: counts,
    tables: tables
  };
  body.payload_sha256 = await sha256Hex(canonical({
    schema_version: body.schema_version,
    app_version: body.app_version,
    exported_at: body.exported_at,
    counts: body.counts,
    tables: body.tables
  }));

  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const header = {
    format: BACKUP_FORMAT,
    format_version: BACKUP_FORMAT_VERSION,
    kdf: { name: 'PBKDF2-HMAC-SHA256', iterations: KDF_ITERATIONS, salt: b64FromBuf(salt) },
    cipher: { name: 'AES-GCM-256', iv: b64FromBuf(iv) }
  };
  const key = await deriveKey(password, salt, KDF_ITERATIONS);
  const aad = new TextEncoder().encode(canonical(header));
  const ct = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: iv, additionalData: aad }, key,
    new TextEncoder().encode(canonical(body))
  );

  return {
    format: BACKUP_FORMAT,
    format_version: BACKUP_FORMAT_VERSION,
    created_at: body.exported_at,
    app_version: APP_VERSION,
    schema_version: SCHEMA_VERSION,
    table_counts: counts,
    header: header,
    ciphertext: b64FromBuf(ct)
  };
}

/* Read and fully verify a backup file. Throws with a clear Arabic message. */
async function readBackup(text, password) {
  let file;
  try { file = JSON.parse(text); }
  catch (_) { throw new Error('الملف ليس ملف نسخة احتياطية صالح (تعذر قراءة JSON)'); }

  if (!file || file.format !== BACKUP_FORMAT) throw new Error('الملف ليس نسخة احتياطية من ORTI HUB');
  if (file.format_version !== BACKUP_FORMAT_VERSION) throw new Error('إصدار صيغة النسخة غير مدعوم: ' + file.format_version);
  const h = file.header || {};
  if (!h.kdf || !h.cipher) throw new Error('ترويسة الملف ناقصة');
  const iter = Number(h.kdf.iterations);
  if (!iter || iter < 100000 || iter > 5000000) throw new Error('معاملات اشتقاق المفتاح غير مقبولة');
  if (!h.kdf.salt || !h.cipher.iv) throw new Error('ترويسة الملف ناقصة');
  if (!file.ciphertext) throw new Error('الملف لا يحتوي بيانات مشفرة');

  let salt, iv, ct;
  try { salt = bufFromB64(h.kdf.salt); iv = bufFromB64(h.cipher.iv); ct = bufFromB64(file.ciphertext); }
  catch (_) { throw new Error('الملف تالف (ترميز غير صالح)'); }
  if (salt.length !== 16) throw new Error('طول الملح غير صحيح');
  if (iv.length !== 12) throw new Error('طول IV غير صحيح');

  const header = {
    format: file.format,
    format_version: file.format_version,
    kdf: { name: h.kdf.name, iterations: iter, salt: h.kdf.salt },
    cipher: { name: h.cipher.name, iv: h.cipher.iv }
  };
  const key = await deriveKey(password, salt, iter);
  let plainBuf;
  try {
    plainBuf = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: iv, additionalData: new TextEncoder().encode(canonical(header)) },
      key, ct
    );
  } catch (_) {
    throw new Error('فك التشفير فشل: كلمة المرور خاطئة، أو الملف تالف أو تم التلاعب به');
  }

  let body;
  try { body = JSON.parse(new TextDecoder().decode(plainBuf)); }
  catch (_) { throw new Error('محتوى النسخة غير صالح'); }

  const expected = body.payload_sha256;
  const actual = await sha256Hex(canonical({
    schema_version: body.schema_version,
    app_version: body.app_version,
    exported_at: body.exported_at,
    counts: body.counts,
    tables: body.tables
  }));
  if (!expected || expected !== actual) throw new Error('فحص سلامة المحتوى فشل: الملف تالف أو ناقص');
  if (!body.tables || typeof body.tables !== 'object') throw new Error('النسخة لا تحتوي جداول بيانات');
  const fileSchema = Number(body.schema_version);
  if (SUPPORTED_SCHEMA_VERSIONS.indexOf(fileSchema) === -1) {
    throw new Error('إصدار مخطط البيانات في الملف غير مدعوم: ' + body.schema_version +
      ' والمقبول في هذه النسخة: ' + SUPPORTED_SCHEMA_VERSIONS.join('، '));
  }
  body.schema_version = fileSchema;
  return body;
}

/* ---------- pre-restore snapshot ---------- */

async function writeSnapshot() {
  const tables = await dumpAll();
  const snap = {
    id: SNAPSHOT_ID,
    created_at: nowISO(),
    counts: countsOf(tables),
    integrity: await sha256Hex(canonical(tables)),
    tables: tables
  };
  await dbPut(SNAPSHOT_STORE, snap);
  return snap;
}

/* Returns {ok, snapshot, reason}. Verifies the snapshot before anyone relies on it. */
async function verifySnapshot() {
  const snap = await dbGet(SNAPSHOT_STORE, SNAPSHOT_ID);
  if (!snap) return { ok: false, reason: 'لا توجد لقطة أمان داخلية' };
  if (!snap.tables || !snap.integrity) return { ok: false, reason: 'اللقطة ناقصة' };
  const actual = await sha256Hex(canonical(snap.tables));
  if (actual !== snap.integrity) return { ok: false, reason: 'فحص سلامة اللقطة فشل' };
  return { ok: true, snapshot: snap };
}

/* ---------- storage ---------- */

async function storageInfo() {
  const out = { supported: false, usage: null, quota: null, persisted: null };
  try {
    if (navigator.storage && navigator.storage.estimate) {
      const est = await navigator.storage.estimate();
      out.supported = true;
      out.usage = est.usage;
      out.quota = est.quota;
    }
    if (navigator.storage && navigator.storage.persisted) {
      out.persisted = await navigator.storage.persisted();
    }
  } catch (_) {}
  return out;
}

async function requestPersist() {
  try {
    if (navigator.storage && navigator.storage.persist) return await navigator.storage.persist();
  } catch (_) {}
  return false;
}

/* ---------- first run ---------- */

async function initData() {
  await openDB();
  const seeded = await getSetting('seeded', false);
  if (!seeded) {
    await setSetting('seeded', true);
    await setSetting('reminder_enabled', true);
    await setSetting('reminder_days', 7);
    await setSetting('app_status', {});
    for (const t of AI_TOOLS_SEED) await dbPut('ai_tools', Object.assign({}, t));
    await logActivity('first_run', 'تهيئة ORTI HUB لأول مرة');
    await logAudit('install', 'إصدار ' + APP_VERSION);
  }
  return true;
}
