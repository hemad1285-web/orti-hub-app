'use strict';

/* ORTI HUB — core.js
   Data layer (IndexedDB), crypto (WebCrypto), activity log, storage.
   No external libraries. No secrets stored anywhere. */

const APP_VERSION = '2.0.0';
const SCHEMA_VERSION = 2;
const DB_NAME = 'orti-hub-db';
const DB_VERSION = 2;

/* Backup schema versions this build can restore. A file whose schema is not in this list
   is refused with a message naming the file's version and the accepted ones. Release B
   adds 2 here when the schema moves. */
const SUPPORTED_SCHEMA_VERSIONS = [1, 2];

const STORES = [
  'settings', 'ai_tools', 'tasks', 'results', 'notes',
  'activity_log', 'audit_log', 'integration_log', 'backup_meta',
  'projects',
  'pre_restore_snapshot'
];
const KV_STORES = ['settings', 'backup_meta'];
/* Stores that exist only on the device: build 2 created them, so no version 1 file and no
   pre-upgrade snapshot can speak for them. A restore keeps them, and so does a rollback. */
const DEVICE_ONLY_STORES = ['projects'];
const SNAPSHOT_STORE = 'pre_restore_snapshot';
/* Two records, never one: the data record holds the tables and is written once, the meta
   record holds only state and hashes and stays small. */
const SNAP_DATA_PREFIX = 'data:';
/* The snapshot taken during the upgrade is the one real rollback point, so it has a fixed name
   and pruning never touches it. A restore takes its own pre-restore snapshot under a fresh
   key, and cannot evict the record that existed before it. */
const SNAP_MIGRATION_ID = 'data:migration';
const SNAP_META_ID = 'meta';
const STATE_FRESH = 'تثبيت جديد';
const STATE_UNVERIFIED = 'قبل التحقق';
const STATE_HASHED = 'بصمات مثبتة';
const STATE_VERIFIED = 'متحقق';
const STATE_MISMATCH = 'عدم تطابق';
const STATE_ROLLED_BACK = 'مرجوع';
const STATE_ROLLBACK_FAILED = 'الرجوع فشل';
const STATE_LOCKED = 'مقفول';
const STATE_PRE_RESTORE = 'لقطة استعادة';
/* Test injection point. The whole declaration below is removed from the release build. */
/* The lock lives in the data layer, not in the interface: every read and write below
   checks it, and a lock recorded in the meta record survives a reload. */
let DB_LOCK = null;
let VERIFY_PENDING = false;
let INTERNAL_SCOPE = null;
let SCOPE_SEQ = 0;
/* The migration build registers its verification here, so any caller of initData - including
   the existing screens, which know nothing about migrations - gets a verified database or a
   typed refusal, and never a half-checked one. */
let VERIFY_HOOK = null;
function registerVerify(fn) { VERIFY_HOOK = fn; }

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

/* A faithful canonical form for the hashes this build writes: Date, NaN, infinities, -0,
   bigint and bytes keep their identity, so two different values can never hash the same.
   The legacy canonical() stays exactly as it was, for reading version 1 files. */
function canonicalV2(value) {
  const bytes = (buf) => '{"$bytes":"' + Array.from(buf).map((b) => b.toString(16).padStart(2, '0')).join('') + '"}';
  const enc = (v) => {
    if (v === null) return 'null';
    const t = typeof v;
    if (t === 'undefined') return '{"$undef":1}';
    if (t === 'boolean') return v ? 'true' : 'false';
    if (t === 'number') {
      if (Number.isNaN(v)) return '{"$num":"NaN"}';
      if (v === Infinity) return '{"$num":"Infinity"}';
      if (v === -Infinity) return '{"$num":"-Infinity"}';
      if (Object.is(v, -0)) return '{"$num":"-0"}';
      return JSON.stringify(v);
    }
    if (t === 'string') return JSON.stringify(v);
    if (t === 'bigint') return '{"$bigint":"' + v.toString() + '"}';
    if (v instanceof Date) return '{"$date":"' + (Number.isNaN(v.getTime()) ? 'Invalid' : v.toISOString()) + '"}';
    if (Array.isArray(v)) return '[' + v.map(enc).join(',') + ']';
    if (v instanceof ArrayBuffer) return bytes(new Uint8Array(v));
    if (ArrayBuffer.isView(v)) return bytes(new Uint8Array(v.buffer, v.byteOffset, v.byteLength));
    const keys = Object.keys(v).sort();
    return '{' + keys.map((k) => JSON.stringify(k) + ':' + enc(v[k])).join(',') + '}';
  };
  return enc(value);
}

function hashCanonical(schema) { return Number(schema) >= 2 ? canonicalV2 : canonical; }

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

/* ---------- lock and verification gate ---------- */

function lockedError(reason) {
  const e = new Error(reason);
  e.name = 'HubLockedError';
  e.code = 'DB_LOCKED';
  return e;
}

function verifyPendingError() {
  const e = new Error('ممنوع أي كتابة قبل ما التحقق من الترقية يخلص');
  e.name = 'HubVerifyPendingError';
  e.code = 'WRITE_DURING_VERIFY';
  return e;
}

/* A write is allowed while the database is locked or a verification is owed only when the
   caller holds the token of the one internal operation that is running. The token is handed
   out by withInternalWrite and passed down explicitly to the write itself, so a write from
   anywhere else - another screen, another tab, a stray callback - is refused even while an
   internal operation is open. */
function guardWrite(scope) {
  const inside = !!(scope && INTERNAL_SCOPE && scope === INTERNAL_SCOPE);
  if (DB_LOCK && !inside) throw lockedError(DB_LOCK.reason);
  if (VERIFY_PENDING && !inside) throw verifyPendingError();
}

/* One internal operation at a time. A nested internal call joins the open scope: it cannot
   come from an unrelated caller, because the scope is opened and closed inside one awaited
   operation and only code that was handed the token can write through it. */
async function withInternalWrite(purpose, fn) {
  if (INTERNAL_SCOPE) return await fn(INTERNAL_SCOPE);
  const token = { id: ++SCOPE_SEQ, purpose: String(purpose || 'internal'), at: nowISO() };
  INTERNAL_SCOPE = token;
  try { return await fn(token); } finally { INTERNAL_SCOPE = null; }
}

function guardRead() {
  /* Reads stay open on purpose. A locked device must still be able to take an encrypted
     backup and to roll back, and both need to read. The lock blocks writes. */
}

/* Locks the data layer and records the lock, so a reload cannot lose it. */
async function lockDB(reason, state) {
  DB_LOCK = { reason: reason, at: nowISO(), state: state || STATE_LOCKED };
  try {
    const meta = (await metaGet()) || { id: SNAP_META_ID, kind: 'migration' };
    meta.state = DB_LOCK.state;
    meta.reason = reason;
    meta.locked_at = DB_LOCK.at;
    await metaPut(meta);
  } catch (_) {}
  return DB_LOCK;
}

function unlockDB() { DB_LOCK = null; }

/* ---------- IndexedDB ---------- */

let _db = null;

/* The upgrade transaction was aborted (injected failure, or the browser killed it).
   Typed, so the boot can say plainly that the device stayed on its old version. */
function upgradeAborted(cause) {
  const e = new Error('الترقية اتوقفت قبل ما تخلص، والبيانات رجعت زي ما كانت');
  e.name = 'HubUpgradeAborted';
  e.code = 'UPGRADE_ABORTED';
  e.cause = cause ? String(cause.name || cause) : null;
  return e;
}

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

/* ---------- hashing and row shaping ---------- */

function pick(obj, keys) {
  const out = {};
  keys.forEach((k) => { out[k] = (obj && obj[k]) || []; });
  return out;
}

async function hashTables(tables) {
  const out = {};
  for (const name of Object.keys(tables)) out[name] = await sha256Hex(canonicalV2(tables[name] || []));
  return out;
}

/* One place where a row is shaped for writing. The whole row is written as it came, so a
   backup row that carries more than {k,v} keeps its extra fields and hashes the same after
   a restore. Kept as its own function so a test hook can never remove this definition. */
function normaliseRow(name, row) { return row; }

/* ---------- snapshot records ---------- */

function snapGet(id, dbArg) {
  const run = (db) => new Promise((resolve, reject) => {
    let tx;
    try { tx = db.transaction(SNAPSHOT_STORE, 'readonly'); } catch (e) { reject(e); return; }
    const req = tx.objectStore(SNAPSHOT_STORE).get(id);
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => reject(req.error);
  });
  return dbArg ? run(dbArg) : openDB().then(run);
}

function snapPut(record, dbArg) {
  const run = (db) => new Promise((resolve, reject) => {
    let tx;
    try { tx = db.transaction(SNAPSHOT_STORE, 'readwrite'); } catch (e) { reject(e); return; }
    tx.oncomplete = () => resolve(true);
    tx.onerror = () => reject(tx.error || new Error('فشلت كتابة سجل اللقطة'));
    tx.onabort = () => reject(tx.error || new Error('أُلغيت كتابة سجل اللقطة'));
    tx.objectStore(SNAPSHOT_STORE).put(record);
  });
  return dbArg ? run(dbArg) : openDB().then(run);
}

/* Unguarded on purpose: these are how the lock and the verification state are read and
   written, so they cannot sit behind the lock they carry. Snapshot store only. */
function metaGet(dbArg) { return snapGet(SNAP_META_ID, dbArg); }
function metaPut(record, dbArg) { return snapPut(record, dbArg); }
/* The data record is named after a nonce the meta record points at, so a new snapshot never
   overwrites the previous one before the meta is safely written. */
function newSnapId() { return SNAP_DATA_PREFIX + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10); }

async function dataGet(dbArg) {
  const meta = await metaGet(dbArg);
  if (meta && meta.data_id) return snapGet(meta.data_id, dbArg);
  return null;
}

/* Old data records are removed only after the meta points at the new one. */
/* Everything a finished backup has to record, in one transaction: the settings row, the
   backup_meta row, the activity line, the audit line and the meta flag. Either all of it lands
   or none of it does, so the app can never believe it has a backup that was never written. */
async function recordBackupMade(info, scope) {
  const at = (info && info.at) || nowISO();
  const db = await openDB();
  guardWrite(scope);
  return new Promise((resolve, reject) => {
    const tx = db.transaction(['settings', 'backup_meta', 'activity_log', 'audit_log', SNAPSHOT_STORE], 'readwrite');
    tx.oncomplete = () => resolve(true);
    tx.onerror = () => reject(tx.error || new Error('فشلت كتابة بيانات النسخة'));
    tx.onabort = () => reject(tx.error || new Error('أُلغيت كتابة بيانات النسخة'));
    tx.objectStore('settings').put({ k: 'last_backup_at', v: at });
    tx.objectStore('backup_meta').put({ k: 'last', v: {
      at: at,
      counts: (info && info.counts) || null,
      format_version: (info && info.format_version) || null,
      size_bytes: (info && info.size_bytes) || null
    } });
    tx.objectStore('activity_log').put({ id: uid(), ts: nowISO(), type: 'backup_created', detail: (info && info.name) || '' });
    tx.objectStore('audit_log').put({ id: uid(), ts: nowISO(), type: 'backup', detail: (info && info.name) || '' });
    const metaReq = tx.objectStore(SNAPSHOT_STORE).get(SNAP_META_ID);
    metaReq.onsuccess = () => {
      const meta = metaReq.result || { id: SNAP_META_ID };
      meta.backup_owed = false;
      meta.after_backup = { at: at, schema_version: (info && info.schema_version) || null, size_bytes: (info && info.size_bytes) || null };
      tx.objectStore(SNAPSHOT_STORE).put(meta);
    };
  });
}

/* Removes every record in the snapshot store. A wipe leaves nothing behind, including the
   rollback point: there is nothing left for it to roll back to. */
async function snapClearAll(scope) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(SNAPSHOT_STORE, 'readwrite');
    tx.oncomplete = () => resolve(true);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
    tx.objectStore(SNAPSHOT_STORE).clear();
  });
}

async function snapPruneData(keepId) {
  const db = await openDB();
  const ids = await new Promise((resolve, reject) => {
    const tx = db.transaction(SNAPSHOT_STORE, 'readonly');
    const req = tx.objectStore(SNAPSHOT_STORE).getAllKeys();
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => reject(req.error);
  });
  const drop = ids.filter((id) => typeof id === 'string' && id.indexOf(SNAP_DATA_PREFIX) === 0 &&
    id !== keepId && id !== SNAP_MIGRATION_ID);
  if (!drop.length) return 0;
  await new Promise((resolve, reject) => {
    const tx = db.transaction(SNAPSHOT_STORE, 'readwrite');
    tx.oncomplete = () => resolve(true);
    tx.onerror = () => reject(tx.error);
    drop.forEach((id) => tx.objectStore(SNAPSHOT_STORE).delete(id));
  });
  return drop.length;
}

/* One raw open at an explicit version. A missing database is created at that version with
   every store (oldVersion 0: a fresh install, no migration). A version 1 database runs the
   upgrade and captures the snapshot. A newer database is refused by the browser itself. */
function openRaw(version) {
  return new Promise((resolve, reject) => {
    const req = version === undefined ? indexedDB.open(DB_NAME) : indexedDB.open(DB_NAME, version);
    req.onupgradeneeded = (event) => {
      const db = req.result;
      const tx = req.transaction;
      const oldVersion = event.oldVersion;
      STORES.forEach((name) => {
        if (db.objectStoreNames.contains(name)) return;
        if (KV_STORES.indexOf(name) !== -1) db.createObjectStore(name, { keyPath: 'k' });
        else db.createObjectStore(name, { keyPath: 'id' });
      });
      if (oldVersion === 0) {
        /* Fresh install: nothing to migrate, so no snapshot and no verification cycle. */
        VERIFY_PENDING = false;
        tx.objectStore(SNAPSHOT_STORE).put({
          id: SNAP_META_ID, kind: 'fresh', state: STATE_FRESH, created_at: nowISO()
        });
        return;
      }
      if (oldVersion < 2) {
        /* Phase أ: everything read inside the upgrade transaction is an IndexedDB request.
           No promise that is not an IndexedDB request is awaited here, so the transaction is
           never left waiting while the browser auto-commits it. The data record is written
           once, here; the hashes are computed after this transaction has closed. */
        VERIFY_PENDING = true;
        const dataId = SNAP_MIGRATION_ID;
        const names = STORES.filter((n) => n !== SNAPSHOT_STORE);
        const captured = {};
        let left = names.length;
        const finish = () => {
          if (left !== 0) return;
          const data = {
            id: dataId,
            kind: 'migration',
            created_at: nowISO(),
            old_version: oldVersion,
            counts: countsOf(captured),
            tables: captured
          };
          tx.objectStore(SNAPSHOT_STORE).put(data);
          tx.objectStore(SNAPSHOT_STORE).put({
            id: SNAP_META_ID, kind: 'migration', state: STATE_UNVERIFIED, data_id: dataId,
            created_at: data.created_at, old_version: oldVersion, counts: data.counts
          });
        };
        if (!names.length) finish();
        names.forEach((n) => {
          const r = tx.objectStore(n).getAll();
          r.onsuccess = () => { captured[n] = r.result; left--; finish(); };
        });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => {
      try {
        const err = req.error;
        if (err && err.name === 'AbortError') reject(upgradeAborted(err));
        else reject(err || new Error('تعذر فتح قاعدة البيانات'));
      } catch (inner) {
        reject(upgradeAborted(inner));
      }
    };
    req.onblocked = () => reject(new Error('قاعدة البيانات مقفولة في تبويب آخر'));
  });
}

/* Opens without a version first, so the device decides: it upgrades only when the device
   is older than this build, refuses when the device is newer, and lets go of the
   connection when a newer build asks for an upgrade. */

/* Opens the device database and decides, once, whether a verification is owed. The lock and
   the pending flag are set here, before any caller can read or write. */
function probeVersion() {
  return new Promise((resolve) => {
    const req = indexedDB.open(DB_NAME);
    req.onsuccess = () => { const v = req.result.version; try { req.result.close(); } catch (_) {} resolve(v); };
    req.onerror = () => resolve(null);
  });
}

/* Opens the database at this build's version. The browser itself decides: a missing database
   is created at 2, a version 1 database is upgraded, a version 2 database opens as is, and a
   newer one is refused here with a clear typed error rather than a lock. */
async function openDB() {
  if (_db) return _db;
  let db;
  try {
    db = await openRaw(DB_VERSION);
  } catch (e) {
    if (e && e.name === 'VersionError') {
      const deviceVersion = await probeVersion();
      throw dbVersionTooNew(deviceVersion === null ? DB_VERSION + 1 : deviceVersion);
    }
    throw e;
  }
  if (db.version > DB_VERSION) {
    try { db.close(); } catch (_) {}
    throw dbVersionTooNew(db.version);
  }
  const meta = await metaGet(db);
  if (meta && meta.kind === 'migration' && meta.state !== STATE_VERIFIED && meta.state !== STATE_ROLLED_BACK) {
    VERIFY_PENDING = true;
  }
  if (meta && (meta.state === STATE_LOCKED || meta.state === STATE_ROLLBACK_FAILED) && meta.reason) {
    DB_LOCK = { reason: meta.reason, at: meta.locked_at || nowISO(), state: meta.state };
  }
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
  guardRead();
  return reqP(db.transaction(store, 'readonly').objectStore(store).getAll());
}
async function dbGet(store, key) {
  const db = await openDB();
  guardRead();
  return reqP(db.transaction(store, 'readonly').objectStore(store).get(key));
}
async function dbPut(store, value, scope) {
  const db = await openDB();
  guardWrite(scope);
  return reqP(db.transaction(store, 'readwrite').objectStore(store).put(value));
}
async function dbDel(store, key, scope) {
  const db = await openDB();
  guardWrite(scope);
  return reqP(db.transaction(store, 'readwrite').objectStore(store).delete(key));
}
async function dbCount(store) {
  const db = await openDB();
  guardRead();
  return reqP(db.transaction(store, 'readonly').objectStore(store).count());
}

/* Dump every store except the internal snapshot (never nested into a backup). */
/* Every store read in ONE readonly transaction, unguarded: the internal reader the public
   dumpAll and the verification phases both use, so no comparison spans two reads. */
function readAllRaw() {
  return openDB().then((db) => new Promise((resolve, reject) => {
    const names = STORES.filter((s) => s !== SNAPSHOT_STORE);
    let tx;
    try { tx = db.transaction(names, 'readonly'); } catch (e) { reject(e); return; }
    const out = {};
    tx.oncomplete = () => resolve(out);
    tx.onerror = () => reject(tx.error || new Error('فشلت قراءة القاعدة'));
    tx.onabort = () => reject(tx.error || new Error('أُلغيت قراءة القاعدة'));
    names.forEach((name) => {
      const req = tx.objectStore(name).getAll();
      req.onsuccess = () => { out[name] = req.result; };
    });
  }));
}

async function dumpAll() {
  await openDB();
  guardRead();
  return readAllRaw();
}

function countsOf(tables) {
  const c = {};
  Object.keys(tables).forEach((k) => { c[k] = (tables[k] || []).length; });
  return c;
}

/* Replace all stores atomically: one readwrite transaction across every store.
   Any failure aborts the whole transaction and the database is left unchanged. */
/* Replace stores atomically. Stores named in opts.exclude are neither cleared nor written,
   so a store the caller must keep (the projects store during an old restore) is never wiped,
   not even for a moment. */
async function replaceAll(tables, opts) {
  await openDB();
  guardWrite(opts && opts.scope);
  return replaceAllRaw(tables, opts);
}

async function replaceAllRaw(tables, opts) {
  const exclude = (opts && opts.exclude) || [];
  guardWrite(opts && opts.scope);
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const names = STORES.filter((s) => s !== SNAPSHOT_STORE && exclude.indexOf(s) === -1);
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
        rows.forEach((row) => { os.put(normaliseRow(name, row)); });
      });
    } catch (e) {
      try { tx.abort(); } catch (_) {}
      reject(e);
    }
  });
}

/* Stores this device has but the file does not carry are kept as they are. Returns the
   tables to write and the names of the stores that were preserved. */
async function mergePreserved(tables, opts) {
  const forced = (opts && opts.forcePreserve) || [];
  const current = await readAllRaw();
  const merged = {};
  const preserved = [];
  STORES.forEach((name) => {
    if (name === SNAPSHOT_STORE) return;
    const inFile = Object.prototype.hasOwnProperty.call(tables, name) && forced.indexOf(name) === -1;
    if (inFile) {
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
/* What a restore would change, so a caller can show it before anything is written. */
async function previewRestore(tables) {
  const current = await readAllRaw();
  const out = {};
  STORES.forEach((name) => {
    if (name === SNAPSHOT_STORE) return;
    const inFile = Object.prototype.hasOwnProperty.call(tables, name);
    if (!inFile) return;
    const device = (current[name] || []).length;
    const file = (tables[name] || []).length;
    out[name] = { device: device, file: file, drop: Math.max(0, device - file), add: Math.max(0, file - device) };
  });
  /* Same count is not the same data: a store whose rows change without the count changing
     must be named too, or the report says "nothing to report" while rows were replaced. */
  const changed = [];
  for (const name of Object.keys(out)) {
    if (out[name].drop || out[name].add) continue;
    const a = await sha256Hex(canonicalV2(current[name] || []));
    const b = await sha256Hex(canonicalV2(tables[name] || []));
    if (a !== b) changed.push(name);
    out[name].content_changed = a !== b;
  }
  /* Two separate things, never one: the stores carry store names only, and the list of
     stores whose content changed lives beside it. */
  return { stores: out, changed: changed };
}

/* Restore with its own proof: the stores the file carries must match it in count and in
   hash, and no row that was on the device in a kept store may disappear. */
async function restoreBackup(tables, opts) {
  const fileSchema = Number(opts && opts.fileSchema);
  const forcePreserve = (fileSchema && fileSchema < 2) ? ['projects'] : [];
  const before = await readAllRaw();
  const beforeHashes = await hashTables(before);
  const merged = await mergePreserved(tables, { forcePreserve: forcePreserve });
  const restored = Object.keys(merged.tables).filter((k) => merged.preserved.indexOf(k) === -1);
  const ignored = Object.keys(tables || {}).filter((k) => STORES.indexOf(k) === -1 || k === SNAPSHOT_STORE);
  await replaceAll(merged.tables, { exclude: merged.preserved, scope: opts && opts.scope });
  const after = await readAllRaw();
  const afterHashes = await hashTables(after);
  const expectedHashes = await hashTables(pick(tables, restored));
  const countBad = restored.filter((k) => (after[k] || []).length !== ((tables[k] || []).length));
  const hashBad = restored.filter((k) => (afterHashes[k] || '') !== (expectedHashes[k] || ''));
  const rowKey = (row) => (row && row.id !== undefined ? 'id:' + row.id : 'k:' + (row && row.k));
  const missing = [];
  merged.preserved.forEach((k) => {
    const beforeIds = new Set((before[k] || []).map(rowKey));
    const afterIds = new Set((after[k] || []).map(rowKey));
    beforeIds.forEach((id) => { if (!afterIds.has(id)) missing.push(k + ':' + id); });
  });
  if (countBad.length || hashBad.length || missing.length) {
    const e = new Error('عدم تطابق بعد الاستعادة: ' + Array.from(new Set(countBad.concat(hashBad).concat(missing))).join(','));
    e.code = 'RESTORE_MISMATCH';
    e.countBad = countBad;
    e.hashBad = hashBad;
    e.missing = missing;
    throw e;
  }
  return {
    restored: restored, preserved: merged.preserved, ignored: ignored,
    before_counts: countsOf(before), after_counts: countsOf(after),
    before_hashes: beforeHashes, after_hashes: afterHashes
  };
}

/* ---------- rollback ---------- */

/* Rolls back to the snapshot in the meta record. Runs through the internal write path so a
   locked device can recover, keeps every store the snapshot does not carry (the projects
   store), and needs counts and hashes to agree before it reports success. */
async function rollbackFromSnapshot() {
  const t0 = performance.now();
  const check = await verifySnapshot();
  if (!check.ok) return { ok: false, reason: check.reason };
  const data = check.snapshot;
  const meta = check.meta;
  /* A pre-restore snapshot taken while the database was locked holds data that failed
     verification. Rolling back to it would hand that data back with the lock off, which is the
     one thing the lock exists to prevent. The way out of that state is the encrypted backup. */
  if (data.kind === 'pre_restore' && (meta.was_locked || meta.locked_reason)) {
    return {
      ok: false, refused: true,
      reason: 'اللقطة دي اتاخدت والقاعدة مقفولة، فمحتواها بيانات ما عدّتش التحقق. الرجوع ليها مش آمن. استعد نسختك المشفرة من قسم النسخ والاستعادة.',
      counts_after: countsOf(await readAllRaw())
    };
  }
  const exclude = STORES.filter((s) => s !== SNAPSHOT_STORE &&
    (!Object.prototype.hasOwnProperty.call(data.tables, s) || DEVICE_ONLY_STORES.indexOf(s) !== -1));
  let writeError = null;
  try {
    await withInternalWrite('rollback', async (scope) => {
      await replaceAllRaw(data.tables, { exclude: exclude, scope: scope });
    });
  } catch (e) {
    writeError = String((e && e.message) || e);
    await lockDB('الرجوع لم يكتمل: ' + writeError, STATE_ROLLBACK_FAILED);
    return { ok: false, error: writeError, counts_after: countsOf(await readAllRaw()) };
  }
  const after = await readAllRaw();
  const compared = (k) => exclude.indexOf(k) === -1;
  const countBad = Object.keys(data.counts || {}).filter((k) => compared(k) && (after[k] || []).length !== (data.counts[k] || 0));
  const afterHashes = await hashTables(after);
  const expected = (meta.hashes && Object.keys(meta.hashes).length) ? meta.hashes : await hashTables(data.tables || {});
  const hashBad = Object.keys(expected).filter((k) => compared(k) && afterHashes[k] !== expected[k]);
  const ok = !countBad.length && !hashBad.length;
  if (ok) {
    unlockDB();
    VERIFY_PENDING = false;
    meta.id = SNAP_META_ID;
    meta.state = STATE_ROLLED_BACK;
    meta.kind = 'rollback';
    meta.locked_reason = null;
    meta.locked_state = null;
    meta.was_locked = false;
    meta.note = 'data rolled back; the database stays on version 2';
    /* the device is on schema 2 with version 1 data back in place: a fresh backup is owed,
       and the stored kind says what actually happened instead of still claiming a migration */
    meta.backup_owed = true;
    meta.rolled_back_at = nowISO();
    await metaPut(meta);
  } else {
    await lockDB('الرجوع لم يكتمل: ' + Array.from(new Set(countBad.concat(hashBad))).join(','), STATE_ROLLBACK_FAILED);
  }
  return {
    ok: ok, count_bad: countBad, hash_bad: hashBad, kept: exclude,
    counts_after: countsOf(after), ms: Math.round(performance.now() - t0),
    locked: DB_LOCK ? DB_LOCK.reason : null,
    state: ok ? STATE_ROLLED_BACK : STATE_ROLLBACK_FAILED,
    note: ok ? 'the data is back and the database stays on version 2' : null
  };
}

/* ---------- settings ---------- */

async function getSetting(key, def) {
  const row = await dbGet('settings', key);
  return row && row.v !== undefined ? row.v : def;
}
async function setSetting(key, value, scope) {
  await dbPut('settings', { k: key, v: value }, scope);
}

/* ---------- activity / audit log ---------- */

async function pruneActivity(scope) {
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
    for (const r of rows) if (!keepIds.has(r.id)) await dbDel('activity_log', r.id, scope);
    await dbPut('activity_log', {
      id: uid(), ts: nowISO(), type: 'log_pruned',
      detail: 'تم حذف ' + removed + ' حدث قديم حسب سياسة الاحتفاظ'
    }, scope);
  }
  return removed;
}

/* detail must never contain task text, money values, passwords or AI results. */
async function logActivity(type, detail, scope) {
  await dbPut('activity_log', { id: uid(), ts: nowISO(), type: type, detail: detail || '' }, scope);
  try { await pruneActivity(scope); } catch (_) {}
}

async function logAudit(type, detail, scope) {
  await dbPut('audit_log', { id: uid(), ts: nowISO(), type: type, detail: detail || '' }, scope);
  const rows = await dbAll('audit_log');
  if (rows.length > AUDIT_MAX) {
    rows.sort((a, b) => new Date(a.ts) - new Date(b.ts));
    const drop = rows.slice(0, rows.length - AUDIT_MAX);
    for (const r of drop) await dbDel('audit_log', r.id, scope);
    await logActivity('audit_pruned', 'تم حذف ' + drop.length + ' حدث تدقيق قديم', scope);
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
  body.payload_sha256 = await sha256Hex(hashCanonical(SCHEMA_VERSION)({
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
  const actual = await sha256Hex(hashCanonical(Number(body.schema_version))({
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
  if (fileSchema < 2 && Object.prototype.hasOwnProperty.call(body.tables, 'projects')) {
    throw new Error('الملف مكتوب عليه مخطط 1 وفيه مخزن المشاريع، وده مش متوقع في ملف قديم');
  }
  body.schema_version = fileSchema;
  return body;
}

/* ---------- pre-restore snapshot ---------- */

/* A pre-restore snapshot: the data record is written under a fresh nonce, then the meta
   record points at it, then the previous data record is removed. If any step fails, the meta
   still points at the previous, intact data record. */
async function writeSnapshot() {
  const tables = await readAllRaw();
  const dataId = newSnapId();
  const data = {
    id: dataId,
    kind: 'pre_restore',
    created_at: nowISO(),
    counts: countsOf(tables),
    tables: tables
  };
  await snapPut(data);
  const meta = {
    id: SNAP_META_ID,
    kind: 'pre_restore',
    state: STATE_PRE_RESTORE,
    data_id: dataId,
    created_at: data.created_at,
    counts: data.counts,
    integrity: await sha256Hex(canonicalV2(tables)),
    /* If the database was locked when this snapshot was taken, the lock and its reason travel
       with the snapshot. A restore that fails after this point must leave the device locked,
       not hand it back a normal screen over data nobody verified. */
    locked_reason: DB_LOCK ? DB_LOCK.reason : null,
    locked_state: DB_LOCK ? DB_LOCK.state : null,
    locked_at: DB_LOCK ? DB_LOCK.at : null,
    was_locked: !!DB_LOCK
  };
  await metaPut(meta);
  await snapPruneData(dataId);
  return { data: data, meta: meta };
}

/* Returns {ok, snapshot, reason}. Verifies the snapshot before anyone relies on it. */
/* The data record is the rollback point and it is checked on its own: the tables must be
   there and every count must match its array. The meta integrity hash is checked when it
   exists, and its absence (a failed hash phase) does not remove the rollback path. */
async function verifySnapshot() {
  const meta = await metaGet();
  const data = await dataGet();
  if (!data || !data.tables) return { ok: false, reason: 'لا توجد لقطة بيانات داخلية' };
  if (!meta || !meta.data_id || meta.data_id !== data.id) return { ok: false, reason: 'سجل اللقطة لا يطابق سجل الحالة' };
  if (!data.counts || typeof data.counts !== 'object') return { ok: false, reason: 'اللقطة ناقصة' };
  const bad = Object.keys(data.counts).filter((k) => (data.tables[k] || []).length !== data.counts[k]);
  if (bad.length) return { ok: false, reason: 'اللقطة ناقصة: ' + bad.join(',') };
  if (meta.integrity) {
    const actual = await sha256Hex(canonicalV2(data.tables));
    if (actual !== meta.integrity) return { ok: false, reason: 'فحص سلامة اللقطة فشل' };
  }
  return { ok: true, snapshot: data, meta: meta, integrity_checked: !!meta.integrity };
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
  /* Nothing writes into the nine stores before the migration verification is done. If a
     verification is owed, it runs here, before the first write of the first screen. */
  if (VERIFY_PENDING && VERIFY_HOOK) {
    const r = await VERIFY_HOOK();
    if (r && r.mode === 'locked') {
      const e = lockedError(r.locked || 'التحقق من الترقية لم يكتمل');
      e.code = 'DB_LOCKED';
      throw e;
    }
    if (r && r.mode === 'upgrade_aborted') {
      const e = new Error(r.message || 'الترقية اتوقفت، وبياناتك زي ما هي');
      e.name = 'HubUpgradeAborted';
      e.code = 'UPGRADE_ABORTED';
      throw e;
    }
  }
  guardWrite();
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

