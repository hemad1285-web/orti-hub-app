'use strict';
/* ORTI HUB build 2 — phases ب, ج and د, the restore flow, and the boot wrapper.
   Phase أ lives in core2.js inside the upgrade transaction. Hashing, the restore gate and the
   rollback live in core2.js as well, so every caller - the screens included - gets them. */

/* Phase ب: the hashes of the captured data record, computed after the upgrade transaction
   has closed. Nothing is written here. */
async function phaseB() {
  const data = await dataGet();
  if (!data || !data.tables) return { ok: false, reason: 'لا يوجد سجل بيانات للقطة، مفيش حاجة نتحقق منها' };
  const hashes = await hashTables(data.tables || {});
  if (!Object.keys(hashes).length) return { ok: false, reason: 'اللقطة فاضية من كل المخازن' };
  return { ok: true, hashes: hashes, stores: Object.keys(hashes).length };
}

/* Phase ج: the hashes and the integrity hash are pinned into the small meta record in one
   write. An empty hash set is never pinned: without hashes there is nothing to verify. */
async function phaseC(hashes) {
  const meta = (await metaGet()) || { id: SNAP_META_ID, kind: 'migration' };
  if (meta.state === STATE_HASHED || meta.state === STATE_VERIFIED) return { skipped: 'already pinned' };
  if (!hashes || !Object.keys(hashes).length) {
    await lockDB('لا توجد بصمات تُحفظ للتحقق');
    return { ok: false, reason: 'empty hashes' };
  }
  const data = await dataGet();
  meta.hashes = hashes;
  meta.integrity = await sha256Hex(canonicalV2((data && data.tables) || {}));
  meta.state = STATE_HASHED;
  meta.hashed_at = nowISO();
  await metaPut(meta);
  return { stores: Object.keys(meta.hashes).length };
}

/* Phase د: one fresh read of every store, hashes computed after that read closed, then the
   comparison against the pinned snapshot. Every store the snapshot counted must have a pinned
   hash, and an empty pin set is a failure, not a pass. */
async function phaseD() {
  const meta = await metaGet();
  const data = await dataGet();
  if (!meta || !data) {
    await lockDB('اللقطة أو سجل الحالة غير موجود');
    return { ok: false, reason: 'missing snapshot' };
  }
  if (!meta.hashes || !Object.keys(meta.hashes).length) {
    await lockDB('اللقطة بلا بصمات، مفيش تحقق ممكن');
    return { ok: false, reason: 'no pinned hashes' };
  }
  const tables = await readAllRaw();
  const hashes = await hashTables(tables);
  const countBad = [];
  const hashBad = [];
  Object.keys(data.counts || {}).forEach((k) => { if ((tables[k] || []).length !== data.counts[k]) countBad.push(k); });
  Object.keys(meta.hashes).forEach((k) => { if (hashes[k] !== meta.hashes[k]) hashBad.push(k); });
  const uncovered = Object.keys(data.counts || {}).filter((k) => !Object.prototype.hasOwnProperty.call(meta.hashes, k));
  const ok = !countBad.length && !hashBad.length && !uncovered.length;
  meta.state = ok ? STATE_VERIFIED : STATE_MISMATCH;
  meta.verified_at = nowISO();
  meta.after = { counts: countsOf(tables), hashes: hashes };
  await metaPut(meta);
  if (!ok) await lockDB('التحقق فشل: ' + Array.from(new Set(countBad.concat(hashBad).concat(uncovered))).join(','));
  return { ok: ok, count_mismatch: countBad, hash_mismatch: hashBad, uncovered: uncovered };
}

/* The plan's step 11, in the data layer so it happens in real use and not only in a test:
   the upgrade is written to the audit log, and a schema 2 encrypted copy is marked as owed
   (the password is the person's, so the copy itself is made when they supply it). */
async function postUpgradeBookkeeping() {
  const meta = await metaGet();
  if (!meta || meta.kind !== 'migration' || meta.state !== STATE_VERIFIED || meta.upgrade_logged) return false;
  await logActivity('upgrade_done', 'ترقية قاعدة البيانات إلى إصدار 2');
  await logAudit('upgrade', 'إصدار ' + APP_VERSION + ' · مخطط ' + SCHEMA_VERSION);
  meta.upgrade_logged = true;
  meta.upgrade_logged_at = nowISO();
  meta.backup_owed = true;
  await metaPut(meta);
  return true;
}

async function needsPostUpgradeBackup() {
  const meta = await metaGet();
  return !!(meta && meta.backup_owed);
}

/* Called by the backup screen once a schema 2 copy has been written and read back. */
async function noteBackupMade(info, scope) {
  void scope;                      /* the meta record is the control plane: never lock-guarded */
  const meta = (await metaGet()) || {};
  meta.backup_owed = false;
  meta.after_backup = Object.assign({ at: nowISO() }, info || {});
  await metaPut(meta);
  return meta.after_backup;
}

async function postUpgradeBackup(password) {
  const file = await buildBackup(password);
  const text = JSON.stringify(file);
  const body = await readBackup(text, password);
  return noteBackupMade({ schema_version: file.schema_version, size_bytes: text.length, payload_sha256: body.payload_sha256 });
}

/* Boot: open, then decide once. Any throw from a phase locks the data layer and records the
   lock, so the screens show the recovery path instead of a bare exception. A database newer
   than this build is a clear typed error, never a lock. */
async function migrationBoot() {
  const out = { mode: 'unknown' };
  const t0 = performance.now();
  try {
    const db = await openDB();
    out.device_version = db.version;
    out.build_version = DB_VERSION;
    out.open_ms = Math.round(performance.now() - t0);
    if (DB_LOCK) {
      out.mode = 'locked';
      out.locked = DB_LOCK.reason;
      return out;
    }
    const meta = await metaGet();
    out.meta = meta ? { kind: meta.kind || null, state: meta.state || null, hashed: !!meta.hashes, integrity: !!meta.integrity } : null;
    if (!meta) { VERIFY_PENDING = false; out.mode = 'fresh'; return out; }
    if (meta.kind === 'fresh') { VERIFY_PENDING = false; out.mode = 'fresh'; return out; }
    if (meta.kind === 'rollback') {
      VERIFY_PENDING = false;
      out.mode = 'normal';
      out.note = 'rolled back: the data is back and the database stays on version 2';
      return out;
    }
    if (meta.kind === 'restored') {
      VERIFY_PENDING = false;
      out.mode = 'normal';
      out.note = 'restored from an encrypted backup: the database stays on version 2';
      return out;
    }
    if (meta.kind === 'pre_restore' && (meta.locked_reason || meta.was_locked)) {
      /* the snapshot was taken while the database was locked, and the restore that wrote it
         did not finish: the lock is still the truth about this data */
      await lockDB(meta.locked_reason || 'القفل اللي كان قبل الاستعادة', meta.locked_state || STATE_LOCKED);
      out.mode = 'locked';
      out.locked = DB_LOCK.reason;
      return out;
    }
    if (meta.kind !== 'migration') {
      VERIFY_PENDING = false;
      out.mode = 'normal';
      out.note = 'snapshot record is a pre-restore snapshot, not a migration snapshot';
      return out;
    }
    if (meta.state === STATE_VERIFIED) {
      VERIFY_PENDING = false;
      out.upgrade_logged = await postUpgradeBookkeeping();
      out.mode = 'normal';
      return out;
    }
    if (meta.state === STATE_ROLLED_BACK) {
      VERIFY_PENDING = false;
      out.mode = 'normal';
      out.note = 'rolled back from the snapshot: the data is back and the database stays on version 2';
      return out;
    }
    if (meta.state === STATE_MISMATCH || meta.state === STATE_LOCKED || meta.state === STATE_ROLLBACK_FAILED) {
      await lockDB(meta.reason || 'الحالة مقفولة', meta.state);
      out.mode = 'locked';
      out.locked = DB_LOCK.reason;
      return out;
    }
    const b = meta.state === STATE_HASHED ? { skipped: 'already pinned' } : await phaseB();
    out.phase_b = b;
    if (b.ok === false) {
      out.mode = 'locked';
      out.locked = DB_LOCK ? DB_LOCK.reason : 'لا توجد بصمات';
      return out;
    }
    const c = meta.state === STATE_HASHED ? { skipped: 'already pinned' } : await phaseC(b.hashes);
    out.phase_c = c;
    if (c.ok === false) {
      out.mode = 'locked';
      out.locked = DB_LOCK ? DB_LOCK.reason : 'لا توجد بصمات';
      return out;
    }
    const d = await phaseD();
    out.phase_d = d;
    if (d.ok) {
      /* The window closes only when the comparison passed. */
      VERIFY_PENDING = false;
      out.upgrade_logged = await postUpgradeBookkeeping();
    }
    out.mode = d.ok ? 'normal' : 'locked';
    out.locked = DB_LOCK ? DB_LOCK.reason : null;
    return out;
  } catch (e) {
    const message = String((e && e.message) || e);
    if (e && e.code === 'DB_VERSION_TOO_NEW') {
      out.mode = 'too_new';
      out.message = message;
      out.device_version = e.deviceVersion || null;
      return out;
    }
    if (e && e.code === 'UPGRADE_ABORTED') {
      out.mode = 'upgrade_aborted';
      out.message = message;
      out.error = message;
      return out;
    }
    await lockDB('فشل التحقق: ' + message);
    out.mode = 'locked';
    out.locked = DB_LOCK.reason;
    out.error = message;
    return out;
  }
}

/* The whole boot: verification first, then the first-run seed. Kept as one call so a test can
   drive exactly what the screens drive. */
async function appBoot(password) {
  const out = await migrationBoot();
  if (out.mode === 'fresh') {
    try { await initData(); out.init = 'ok'; } catch (e) { out.init = 'refused: ' + String((e && e.message) || e); }
    return out;
  }
  if (out.mode !== 'normal') return out;
  if (password) out.backup_after = await postUpgradeBackup(password);
  try {
    await initData();
    out.init = 'ok';
  } catch (e) {
    out.init = 'refused: ' + String((e && e.message) || e);
  }
  return out;
}

/* The restore the screens run: preview, snapshot, verify the snapshot, replace with the gate,
   then the two log lines. Returns what changed, including the rows the device has that the
   file does not, so the screen can say it before and after. */
async function applyRestore(body) {
  const preview = await previewRestore(body.tables);
  const stores = preview.stores;
  const drops = Object.keys(stores).filter((k) => stores[k].drop > 0);
  const changed = preview.changed || [];
  const extra = (drops.length ? ' · سجلات على الجهاز أكتر من الملف: ' + drops.map((k) => k + ':' + stores[k].drop).join(',') : '') +
                (changed.length ? ' · جداول بنفس العدد ومحتواها اتغير: ' + changed.join(',') : '');
  const wasLocked = DB_LOCK ? { reason: DB_LOCK.reason, state: DB_LOCK.state, at: DB_LOCK.at } : null;

  /* A failed restore must put the device back exactly where it was: if it was locked, it stays
     locked with the same reason, so the guard the user is relying on never disappears because a
     rescue attempt failed. */
  const keepLocked = async () => {
    if (wasLocked) await lockDB(wasLocked.reason, wasLocked.state || STATE_LOCKED);
  };

  return await withInternalWrite('restore', async (scope) => {
    /* No safety snapshot, no restore: if the rollback point cannot be written, nothing else is
       attempted and nothing on the device changes. */
    try {
      await writeSnapshot();
    } catch (e) {
      const message = String((e && e.message) || e);
      await keepLocked();
      await logActivity('restore_failed', ('تعذر تجهيز لقطة الأمان: ' + message).slice(0, 120), scope);
      return { ok: false, error: 'ما قدرناش ناخد لقطة أمان قبل الاستعادة، فما اتغيّرش أي حاجة: ' + message, preview: stores, drops: drops, changed: changed, no_snapshot: true };
    }
    const check = await verifySnapshot();
    if (!check.ok) {
      await keepLocked();
      await logActivity('restore_failed', 'فحص اللقطة فشل: ' + check.reason, scope);
      return { ok: false, reason: check.reason, preview: stores, drops: drops, changed: changed };
    }
    let res;
    try {
      res = await restoreBackup(body.tables, { fileSchema: body.schema_version, scope: scope });
    } catch (e) {
      const message = String((e && e.message) || e);
      await keepLocked();
      await logActivity('restore_failed', message.slice(0, 120), scope);
      return {
        ok: false, error: message, preview: stores, drops: drops, changed: changed,
        count_bad: e.countBad || [], hash_bad: e.hashBad || [], missing: e.missing || [],
        mismatched: e.countBad || [], hash_mismatch: e.hashBad || [], preserved_missing: e.missing || []
      };
    }
    const detail = 'استعادة نسخة من ' + String(body.exported_at || '').slice(0, 10) + ' · ' + res.restored.length +
      ' جدول من الملف' + (res.preserved.length ? ' · محفوظ من الجهاز: ' + res.preserved.join(',') : '') +
      (res.ignored.length ? ' · في الملف وما اتستخدمش: ' + res.ignored.join(',') : '') + extra;
    /* The state record is written before the log lines and before the unlock: if it cannot be
       written, the device stays locked (the rollback point is still there) and the result says
       so, instead of the exception reaching the screen as "the restore failed". */
    const meta = (await metaGet()) || { id: SNAP_META_ID };
    meta.kind = 'restored';
    meta.state = STATE_VERIFIED;
    meta.reason = null;
    meta.locked_at = null;
    meta.locked_reason = null;
    meta.locked_state = null;
    meta.was_locked = false;
    meta.restored_at = nowISO();
    meta.backup_owed = true;
    let stateWriteError = null;
    try { await metaPut(meta); } catch (e) { stateWriteError = String((e && e.message) || e); }
    if (stateWriteError) {
      await keepLocked();
      await logActivity('restore_failed', ('تعذر تسجيل حالة الاستعادة: ' + stateWriteError).slice(0, 120), scope);
      return {
        ok: false, error: 'اتكتبت البيانات بس الحالة ما اتسجلتش: ' + stateWriteError,
        preview: stores, drops: drops, changed: changed, state_write_error: stateWriteError,
        data_replaced: true, locked: DB_LOCK ? DB_LOCK.reason : null
      };
    }
    unlockDB();
    VERIFY_PENDING = false;
    /* The data is in and the state is recorded: from here nothing may turn this into a failure.
       A quota error on the log line must not tell the user the restore did not happen. */
    let logError = null;
    try {
      await logActivity('restore_done', detail, scope);
      await logAudit('restore', 'استعادة نسخة ' + body.exported_at, scope);
    } catch (e) {
      logError = String((e && e.message) || e);
    }
    const afterLog = await readAllRaw();
    const db = await openDB();
    return {
      ok: true, report_line: detail, preview: stores, drops: drops, changed: changed, ignored: res.ignored,
      file_schema: body.schema_version, file_counts: body.counts,
      before_counts: res.before_counts, after_counts: res.after_counts,
      before_hashes: res.before_hashes, after_hashes: res.after_hashes,
      restored: res.restored, preserved: res.preserved,
      device_version: db.version, unlocked: true, log_error: logError,
      counts_after_logging: countsOf(afterLog),
      activity_tail_after_logging: (afterLog.activity_log || []).slice(-2),
      audit_tail_after_logging: (afterLog.audit_log || []).slice(-1),
      snapshot_after: meta ? { kind: meta.kind || null, state: meta.state || null, counts: meta.counts, created_at: meta.created_at } : null
    };
  });
}

async function restoreFlow(text, password) {
  const body = await readBackup(text, password);
  return applyRestore(body);
}

/* Kept as the name the harness uses; the work is in the data layer so the screens get it. */
async function migRollback() { return rollbackFromSnapshot(); }

/* Hand the verification to the data layer, so the screens never have to know about it. */
if (typeof registerVerify === 'function') registerVerify(migrationBoot);
