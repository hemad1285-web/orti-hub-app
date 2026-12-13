'use strict';

/* ORTI HUB — app.js  (phase 2: dashboard, applications center, navigation,
   settings, local storage, encrypted backup and restore)
   The AI workspace screens are phase 3 and are shown as planned, not built. */

const NAV = [
  { id: 'home',     label: 'الرئيسية', ic: '◉' },
  { id: 'apps',     label: 'التطبيقات', ic: '▦' },
  { id: 'ai',       label: 'مساحة AI', ic: '✦' },
  { id: 'backup',   label: 'النسخ',    ic: '⛨' },
  { id: 'settings', label: 'الإعدادات', ic: '⚙' }
];

let ROUTE = 'home';
let PENDING_RESTORE = null;   // {body, source}
let BUSY = false;

const $ = (s) => document.querySelector(s);
const appEl = () => $('#app');

/* ---------- toast ---------- */
let toastTimer = null;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('on'), 2600);
}

/* ---------- update bar ---------- */
/* A new worker took over while this page was open. The page keeps running the code it
   loaded with, so the reload is offered and never forced. */
function showUpdateBar() {
  if (document.getElementById('update-bar')) return;
  const bar = document.createElement('div');
  bar.id = 'update-bar';
  bar.className = 'update-bar';
  bar.setAttribute('role', 'status');
  bar.innerHTML = '<span>نسخة جديدة من التطبيق جاهزة.</span>' +
    '<button class="btn primary sm" data-act="update-now">تحديث</button>';
  /* Inside the page container, at its top: fixed on a phone (the rule puts it above the
     tabs), and on a wide screen the sticky rule can only pin it if it is in the flow of
     the page rather than appended after it. */
  const host = document.getElementById('app') || document.body;
  host.insertBefore(bar, host.firstChild);
}

/* ---------- navigation ---------- */
function currentRoute() {
  const h = (location.hash || '').replace(/^#\/?/, '');
  return NAV.some((n) => n.id === h) ? h : 'home';
}

function renderTabs() {
  const el = $('#tabs');
  el.innerHTML = NAV.map((n) =>
    '<a href="#/' + n.id + '" class="' + (ROUTE === n.id ? 'on' : '') + '" aria-current="' + (ROUTE === n.id ? 'page' : 'false') + '">' +
      '<span class="ic">' + n.ic + '</span><span>' + n.label + '</span>' +
    '</a>'
  ).join('');
}

function lockBannerHtml() {
  if (!DB_LOCK) return '';
  return '<div class="card" style="border-color:#e5484d"><h2>القاعدة مقفولة</h2>' +
    '<p class="sub">' + esc(DB_LOCK.reason || '') + '</p>' +
    '<p class="tiny">أي كتابة على القاعدة مرفوضة لحد ما تفتح القفل. البيانات اللي على الجهاز زي ما هي.</p>' +
    '<button class="btn primary" data-act="rollback-snapshot">رجوع من اللقطة</button></div>';
}

async function render() {
  ROUTE = currentRoute();
  renderTabs();
  const root = appEl();
  try {
    if (ROUTE === 'home') root.innerHTML = await viewHome();
    else if (ROUTE === 'apps') root.innerHTML = await viewApps();
    else if (ROUTE === 'ai') root.innerHTML = await viewAI();
    else if (ROUTE === 'backup') root.innerHTML = await viewBackup();
    else root.innerHTML = await viewSettings();
    /* A tab that was opened before the lock must not keep drawing a healthy app over a
       database that refuses every write: the lock travels with every screen. */
    if (DB_LOCK) root.innerHTML = lockBannerHtml() + root.innerHTML;
    window.scrollTo(0, 0);
  } catch (e) {
    root.innerHTML = '<div class="card"><h2>حصل خطأ</h2><p class="sub">' + esc(e && e.message ? e.message : e) + '</p>' +
      '<button class="btn ghost" data-act="reload">إعادة المحاولة</button></div>';
  }
}

/* ---------- shared bits ---------- */
function header(sub) {
  return '<div class="top">' +
    '<div class="brand"><div class="logo">OH</div>' +
      '<div><h1>ORTI HUB</h1><div class="tiny">' + esc(sub || 'مركز التحكم') + '</div></div>' +
    '</div>' +
    '<div class="chip off">v' + APP_VERSION + '</div>' +
  '</div>';
}

async function backupStatus() {
  const last = await getSetting('last_backup_at', null);
  const days = daysSince(last);
  const enabled = await getSetting('reminder_enabled', true);
  const limit = await getSetting('reminder_days', 7);
  const stale = enabled && (days === null || days >= Number(limit));
  return { last: last, days: days, enabled: enabled, limit: Number(limit), stale: stale };
}

/* ================= HOME ================= */
async function viewHome() {
  const [tasks, results, notes, backup, storage, acts, appStatus] = await Promise.all([
    dbCount('tasks'), dbCount('results'), dbCount('notes'),
    backupStatus(), storageInfo(), dbAll('activity_log'),
    getSetting('app_status', {})
  ]);
  const recent = acts.sort((a, b) => new Date(b.ts) - new Date(a.ts)).slice(0, 5);

  let html = header('مركز التحكم');

  if (backup.stale) {
    html += '<div class="note warn" style="margin-bottom:12px">' +
      (backup.last
        ? 'آخر نسخة احتياطية كانت من ' + backup.days + ' يوم. خد نسخة مشفرة النهارده.'
        : 'لسه مفيش نسخة احتياطية. ابدأ واحدة مشفرة من قسم النسخ.') +
      ' <a href="#/backup">افتح النسخ</a></div>';
  }

  html += '<div class="grid2">' +
    '<div class="stat hero"><span class="sub">المهام</span><b>' + tasks + '</b><span class="tiny">مساحة العمل</span></div>' +
    '<div class="stat"><span class="sub">النتائج</span><b>' + results + '</b><span class="tiny">قيد المراجعة والمحفوظة</span></div>' +
    '<div class="stat"><span class="sub">الملاحظات</span><b>' + notes + '</b><span class="tiny">محفوظة محليًا</span></div>' +
    '<div class="stat"><span class="sub">آخر نسخة</span><b style="font-size:20px">' +
      (backup.last ? (backup.days === 0 ? 'اليوم' : backup.days + ' يوم') : '—') +
      '</b><span class="tiny">' + (backup.last ? esc(fmtDay(backup.last)) : 'لم تُنشأ بعد') + '</span></div>' +
  '</div>';

  html += '<div class="sect-head"><h2>التطبيقات</h2><a class="tiny" href="#/apps">الكل</a></div>';
  html += '<div class="grid2">' + APPS.map((a) => {
    const st = appStatus[a.id];
    const dot = st ? (st.ok ? '<span class="chip ok">يفتح</span>' : '<span class="chip bad">لا يفتح</span>') : '<span class="chip off">لم يُفحص</span>';
    return '<a class="stat" href="' + a.url + '" target="_blank" rel="noopener noreferrer" style="text-decoration:none;color:inherit">' +
      '<span class="sub">' + esc(a.name.split(' — ')[0]) + '</span>' +
      '<b style="font-size:17px;font-weight:700">' + esc(a.name.split(' — ')[1] || '') + '</b>' +
      '<span class="tiny">' + dot + '</span></a>';
  }).join('') + '</div>';

  html += '<div class="sect-head"><h2>مساحة الذكاء الاصطناعي</h2><a class="tiny" href="#/ai">التفاصيل</a></div>';
  html += '<a class="card" href="#/ai" style="display:block;text-decoration:none;color:inherit">' +
    '<div class="row"><div><h3>التسليم اليدوي</h3>' +
    '<div class="sub">دليل الأدوات والمهام ومراجعة النتائج — المرحلة الثالثة</div></div>' +
    '<span class="chip plan">مخطط</span></div></a>';

  html += '<div class="card tight">' +
    '<div class="row"><span class="sub">التكامل المباشر (API)</span><span class="chip off">معطل</span></div>' +
    '<div class="tiny" style="margin-top:6px">لا يوجد أي مزود متصل، ولا مفاتيح API في هذا التطبيق، ولا اتصال شبكي خارجي مسموح.</div>' +
  '</div>';

  html += '<div class="card tight">' +
    '<div class="row"><span class="sub">التخزين المحلي</span>' +
      '<span class="chip ' + (storage.persisted ? 'ok' : 'off') + '">' +
      (storage.persisted === null ? 'غير معروف' : (storage.persisted ? 'دائم' : 'غير دائم')) + '</span></div>' +
    '<div class="tiny" style="margin-top:6px">' +
      (storage.supported
        ? 'المستخدم: ' + fmtBytes(storage.usage) + ' من ' + fmtBytes(storage.quota)
        : 'المتصفح لا يوفر معلومات المساحة') +
    '</div></div>';

  html += '<div class="sect-head"><h2>آخر الأنشطة</h2></div>';
  html += recent.length
    ? '<div class="list">' + recent.map((r) =>
        '<div class="item"><div class="t">' + esc(activityLabel(r.type)) +
        (r.detail ? ' <span class="tiny">— ' + esc(r.detail) + '</span>' : '') +
        '</div><span class="tiny">' + esc(fmtDate(r.ts)) + '</span></div>').join('') + '</div>'
    : '<div class="empty">مفيش نشاط مسجل لسه.</div>';

  return html;
}

function activityLabel(type) {
  const map = {
    first_run: 'تهيئة أول مرة',
    backup_created: 'نسخة احتياطية',
    backup_failed: 'فشل إنشاء نسخة',
    restore_done: 'استعادة نسخة',
    restore_failed: 'فشل استعادة',
    restore_cancelled: 'إلغاء استعادة',
    snapshot_created: 'لقطة أمان داخلية',
    snapshot_rollback: 'رجوع إلى لقطة الأمان',
    log_pruned: 'تنظيف سجل الأنشطة',
    audit_pruned: 'تنظيف سجل التدقيق',
    settings_changed: 'تغيير إعدادات',
    app_link_checked: 'فحص رابط تطبيق',
    data_cleared: 'مسح كل البيانات',
    persist_requested: 'طلب تخزين دائم'
  };
  return map[type] || type;
}

/* ================= APPS ================= */
async function viewApps() {
  const appStatus = await getSetting('app_status', {});
  let html = header('مركز التطبيقات');
  html += '<div class="note" style="margin-bottom:12px">الروابط دي متحقق منها. الفحص بيثبت إن الرابط بيفتح فقط، ومش بيثبت إن التطبيق شغال أو إن بياناته سليمة. ORTI HUB مش بيقرأ بيانات أي تطبيق تاني.</div>';

  html += APPS.map((a) => {
    const st = appStatus[a.id];
    const chip = st
      ? (st.ok ? '<span class="chip ok">الرابط يفتح · ' + st.status + '</span>'
               : '<span class="chip bad">تعذر الوصول' + (st.status ? ' · ' + st.status : '') + '</span>')
      : '<span class="chip off">لم يُفحص</span>';
    return '<div class="appcard">' +
      '<div class="nm">' + esc(a.name) + '</div>' +
      '<div class="ds">' + esc(a.desc) + '</div>' +
      '<div class="ft">' +
        '<div>' + chip + (st && st.at ? ' <span class="tiny">' + esc(fmtDate(st.at)) + '</span>' : '') + '</div>' +
        '<div class="actions" style="flex:0 0 auto">' +
          '<button class="btn sm ghost" data-act="check-app" data-id="' + a.id + '">فحص</button>' +
          '<a class="btn sm primary" href="' + a.url + '" target="_blank" rel="noopener noreferrer">فتح</a>' +
        '</div>' +
      '</div>' +
      '<div class="mono" style="margin-top:8px;color:var(--ink2)">' + esc(a.url) + '</div>' +
    '</div>';
  }).join('');

  html += '<div class="card tight"><div class="row"><span class="sub">التكامل مع بيانات التطبيقات</span><span class="chip off">غير منفذ</span></div>' +
    '<div class="tiny" style="margin-top:6px">مفيش أي تكامل يقرأ أو يعدل بيانات التطبيقات الأربعة في هذه المرحلة.</div></div>';
  return html;
}

async function checkApp(id) {
  const app = APPS.find((a) => a.id === id);
  if (!app) return;
  const btn = document.querySelector('[data-act="check-app"][data-id="' + id + '"]');
  if (btn) { btn.disabled = true; btn.textContent = 'جارٍ…'; }
  let rec;
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 12000);
    const res = await fetch(app.url, { method: 'GET', cache: 'no-store', signal: ctrl.signal, redirect: 'follow' });
    clearTimeout(timer);
    rec = { ok: res.ok, status: res.status, at: nowISO() };
  } catch (e) {
    rec = { ok: false, status: 0, at: nowISO(), error: String(e && e.name || 'error') };
  }
  const all = await getSetting('app_status', {});
  all[id] = rec;
  await setSetting('app_status', all);
  await logActivity('app_link_checked', app.name.split(' — ')[0] + ': ' + (rec.ok ? 'يفتح' : 'تعذر'));
  toast(rec.ok ? 'الرابط يفتح (' + rec.status + ')' : 'تعذر الوصول للرابط');
  await render();
}

/* ================= AI (phase 3) ================= */
async function viewAI() {
  const tools = await dbAll('ai_tools');
  const byCat = {};
  tools.forEach((t) => { (byCat[t.category] = byCat[t.category] || []).push(t); });

  let html = header('مساحة الذكاء الاصطناعي');
  html += '<div class="note warn" style="margin-bottom:12px"><b>المرحلة الثالثة.</b> الشاشات التفاعلية (إضافة وتعديل وحذف أداة، تجهيز المهمة، النسخ، إعادة النتيجة، مراجعة النتيجة، إعدادات التكامل) لسه مش منفذة. اللي موجود هنا هو قائمة الأدوات المعتمدة محفوظة محليًا فقط، ومفيش أي ادعاء إن أي أداة متصلة.</div>';

  html += '<div class="card tight"><div class="row"><span class="sub">التسليم اليدوي</span><span class="chip plan">مخطط</span></div>' +
    '<div class="tiny" style="margin-top:6px">هيشتغل بدون أي API: تجهيز نص المهمة، مراجعته، نسخه، وإعادة النتيجة يدويًا.</div></div>';

  html += '<div class="card tight"><div class="row"><span class="sub">التكامل المباشر</span><span class="chip off">معطل</span></div>' +
    '<div class="tiny" style="margin-top:6px">محتاج خادم وسيط لحماية أي مفتاح، ومش هيتفعل غير بموافقة مستقلة على البنية والتكلفة.</div></div>';

  html += '<div class="sect-head"><h2>الأدوات المعتمدة</h2><span class="tiny">' + tools.length + ' أداة · كلها تسليم يدوي</span></div>';
  Object.keys(byCat).forEach((cat) => {
    html += '<div class="card"><h3>' + esc(cat) + '</h3>' +
      '<div class="actions">' + byCat[cat].map((t) =>
        '<span class="chip off">' + esc(t.name) + '</span>').join('') + '</div></div>';
  });
  html += '<div class="tiny" style="margin-top:8px">كل أداة مسجلة بحالة «مخطط». مفيش أداة هتتعرض كـ«متصلة» قبل تكامل حقيقي مختبر.</div>';
  return html;
}

/* ================= BACKUP ================= */
async function viewBackup() {
  const backup = await backupStatus();
  const snap = await verifySnapshot();
  const storage = await storageInfo();

  let html = header('النسخ والاستعادة');

  html += '<div class="card tight">' +
    '<div class="row"><span class="sub">آخر نسخة احتياطية</span>' +
      '<span class="chip ' + (backup.stale ? 'warn' : 'ok') + '">' +
      (backup.last ? esc(fmtDate(backup.last)) : 'لا توجد') + '</span></div>' +
    (backup.last ? '<div class="tiny" style="margin-top:6px">من ' + backup.days + ' يوم · تذكير كل ' + backup.limit + ' يوم</div>' : '') +
  '</div>';

  html += '<div class="sect-head"><h2>إنشاء نسخة مشفرة</h2></div>';
  html += '<div class="card">' +
    '<div class="field"><label for="pw1">كلمة مرور النسخة</label>' +
      '<input id="pw1" type="password" autocomplete="new-password" placeholder="8 أحرف على الأقل"></div>' +
    '<div class="field"><label for="pw2">تأكيد كلمة المرور</label>' +
      '<input id="pw2" type="password" autocomplete="new-password" placeholder="اكتبها تاني"></div>' +
    '<button class="btn primary" data-act="do-backup">إنشاء وتنزيل النسخة</button>' +
    '<div class="tiny" style="margin-top:10px">كلمة المرور مش بتتخزن في التطبيق ولا في قاعدة البيانات. لو نسيتها، النسخة مش هتفتح.</div>' +
  '</div>';

  html += '<div class="sect-head"><h2>استعادة نسخة</h2></div>';
  html += '<div class="card">' +
    '<div class="field"><label for="impw">كلمة مرور النسخة</label>' +
      '<input id="impw" type="password" autocomplete="current-password" placeholder="كلمة مرور النسخة المستعادة"></div>' +
    '<div class="actions">' +
      '<button class="btn ghost" data-act="pick-file">اختيار ملف النسخة</button>' +
      '<button class="btn ghost" data-act="inspect-backup">فحص النسخة</button>' +
    '</div>' +
    '<div id="impfile-name" class="tiny" style="margin-top:10px">لم يتم اختيار ملف</div>' +
    '<div id="restore-preview"></div>' +
  '</div>';

  html += '<div class="sect-head"><h2>لقطة الأمان الداخلية</h2></div>';
  html += '<div class="card">' +
    '<div class="row"><span class="sub">الحالة</span>' +
      (snap.ok
        ? '<span class="chip ok">سليمة</span>'
        : '<span class="chip off">' + esc(snap.reason) + '</span>') + '</div>' +
    (snap.ok
      ? '<div class="tiny" style="margin-top:6px">آخر لقطة: ' + esc(fmtDate(snap.snapshot.created_at)) +
        ' · ' + snap.snapshot.counts.tasks + ' مهمة، ' + snap.snapshot.counts.notes + ' ملاحظة</div>' +
        '<button class="btn ghost" style="margin-top:10px" data-act="rollback-snapshot">رجوع إلى اللقطة</button>'
      : '') +
    '<div class="note" style="margin-top:10px">اللقطة دي أمان داخلي للاستعادة الغلط، وليست نسخة احتياطية مستقلة: هي في نفس المتصفح اللي ممكن يمسح بياناته. النسخة المشفرة خارج الجهاز هي وسيلة الحماية الأساسية.</div>' +
  '</div>';

  html += '<div class="sect-head"><h2>حماية البيانات</h2></div>';
  html += '<div class="card">' +
    '<div class="kv"><span>المساحة المستخدمة</span><b>' + (storage.supported ? fmtBytes(storage.usage) + ' / ' + fmtBytes(storage.quota) : 'غير متاح') + '</b></div>' +
    '<div class="kv"><span>التخزين الدائم</span><b>' + (storage.persisted === null ? 'غير معروف' : (storage.persisted ? 'مفعّل' : 'غير مفعّل')) + '</b></div>' +
    '<button class="btn ghost" style="margin-top:10px" data-act="persist">طلب تخزين دائم</button>' +
    '<div class="note warn" style="margin-top:10px">التخزين المحلي في المتصفح مش ضمان. احتفظ بأكثر من نسخة مشفرة خارج الجهاز، في أماكن منفصلة. على iPhone، سفاري ممكن يمسح بيانات المواقع غير المستخدمة.</div>' +
  '</div>';

  return html;
}

async function doBackup() {
  if (BUSY) return;
  const pw1 = ($('#pw1') || {}).value || '';
  const pw2 = ($('#pw2') || {}).value || '';
  if (pw1.length < 8) return toast('كلمة المرور لازم 8 أحرف على الأقل');
  if (pw1 !== pw2) return toast('كلمتا المرور غير متطابقتين');

  BUSY = true;
  const btn = document.querySelector('[data-act="do-backup"]');
  if (btn) { btn.disabled = true; btn.textContent = 'جارٍ التشفير…'; }
  /* Taking a backup is the safest thing a user can do, so it works on a locked device too: the
     whole operation - encrypt, record the bookkeeping, then download - runs in one internal
     scope. The order matters: the bookkeeping is written first, so a file is only handed over
     when the app has already recorded that it exists. If the bookkeeping fails, nothing is
     downloaded and the message says why. */
  let downloaded = false;
  try {
    await withInternalWrite('backup', async (scope) => {
      const obj = await buildBackup(pw1);
      const name = 'orti-hub-backup-' + obj.created_at.slice(0, 10) + '.json';
      const text = JSON.stringify(obj, null, 2);
      /* all five records in one transaction: either the app knows about this backup or it
         knows nothing about it, never half of it */
      await recordBackupMade({
        at: obj.created_at, name: name, counts: obj.table_counts,
        format_version: obj.format_version, schema_version: obj.schema_version, size_bytes: text.length
      }, scope);

      const blob = new Blob([text], { type: 'application/json' });
      const file = new File([blob], name, { type: 'application/json' });
      let shared = false;
      if (navigator.canShare && navigator.canShare({ files: [file] })) {
        try { await navigator.share({ files: [file], title: 'ORTI HUB backup' }); shared = true; }
        catch (_) { shared = false; }
      }
      if (!shared) {
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url; a.download = name;
        document.body.appendChild(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 5000);
      }
      downloaded = true;
    });
    /* The anchor click cannot be confirmed by the page, so the message does not claim the file
       is safe: it says it was downloaded and asks him to confirm where it landed. */
    toast('الملف اتنزّل. أكّد إنه في المكان اللي بتحفظ فيه نسخك، وياريت في مكانين.');
    await render();
  } catch (e) {
    const message = String((e && e.message) || e);
    try {
      await withInternalWrite('backup-failed', async (scope) => {
        await logActivity('backup_failed', message.slice(0, 120), scope);
      });
    } catch (_) { /* the message below is what matters */ }
    toast('فشل إنشاء النسخة: ' + message + (downloaded ? '' : ' · ما اتنزّلش أي ملف'));
    await render();
  } finally {
    BUSY = false;
    if (btn) { btn.disabled = false; btn.textContent = 'إنشاء وتنزيل النسخة'; }
  }
}

let PICKED_TEXT = null;

function pickFile() {
  const input = $('#impfile');
  input.value = '';
  input.onchange = async () => {
    const f = input.files && input.files[0];
    if (!f) return;
    const el = $('#impfile-name');
    try {
      PICKED_TEXT = await f.text();
      PENDING_RESTORE = null;
      const box = $('#restore-preview');
      if (box) box.innerHTML = '';
      if (el) el.textContent = 'تم اختيار: ' + f.name + ' (' + fmtBytes(f.size) + ')';
    } catch (e) {
      PICKED_TEXT = null;
      if (el) el.textContent = 'تعذر قراءة الملف';
    }
  };
  input.click();
}

function previewRowsHtml(current, counts) {
  const has = (k) => Object.prototype.hasOwnProperty.call(counts, k);
  const keys = Array.from(new Set(Object.keys(current).concat(Object.keys(counts))));
  return keys.map((k) => '<tr><td>' + esc(storeLabel(k)) + '</td><td>' + (current[k] || 0) + '</td><td>' +
    (has(k) ? (counts[k] || 0) : '<span class="tiny">هذا الجدول غير موجود في النسخة</span>') + '</td></tr>').join('');
}

async function inspectBackup() {
  const pw = ($('#impw') || {}).value || '';
  const box = $('#restore-preview');
  if (!PENDING_RESTORE && !PICKED_TEXT) return toast('اختار ملف النسخة الأول');
  if (!pw) return toast('اكتب كلمة مرور النسخة');
  if (box) box.innerHTML = '<div class="tiny">جارٍ فحص الملف…</div>';

  try {
    const body = await readBackup(PICKED_TEXT, pw);
    const current = countsOf(await dumpAll());
    const rows = previewRowsHtml(current, body.counts);
    // Stores this device has and the file does not carry: a restore keeps them as they are.
    const kept = Object.keys(current).filter((k) => !Object.prototype.hasOwnProperty.call(body.counts, k));

    PENDING_RESTORE = { body: body };
    if (box) {
      const keptNote = kept.length
        ? '<div class="note" style="margin-top:10px">مخازن موجودة على الجهاز ومش في النسخة، وهتتحفظ زي ما هي: ' +
          esc(kept.map(storeLabel).join('، ')) + '</div>'
        : '';
      const warn = kept.length
        ? 'الاستعادة هتستبدل جداول النسخة بس، والمخازن المذكورة فوق هتسيب زي ما هي. قبل البدء هتتعمل لقطة أمان داخلية تلقائيًا.'
        : 'الاستعادة هتستبدل كل البيانات الحالية بمحتوى النسخة. قبل البدء هتتعمل لقطة أمان داخلية تلقائيًا.';
      box.innerHTML = '<div class="note" style="margin-top:12px"><b>الملف سليم وتم فك تشفيره.</b><br>' +
        'تاريخ النسخة: ' + esc(fmtDate(body.exported_at)) + ' · إصدار التطبيق: ' + esc(body.app_version) + '</div>' +
        '<table style="margin-top:10px"><thead><tr><th>الجدول</th><th>الحالي</th><th>في النسخة</th></tr></thead><tbody>' + rows + '</tbody></table>' +
        keptNote +
        '<div class="note bad" style="margin-top:10px">' + warn + '</div>' +
        '<button class="btn primary" style="margin-top:10px" data-act="confirm-restore">تأكيد الاستعادة</button>';
    }
  } catch (e) {
    PENDING_RESTORE = null;
    if (box) box.innerHTML = '<div class="note bad" style="margin-top:12px">' + esc(e && e.message ? e.message : String(e)) + '</div>';
  }
}

function storeLabel(k) {
  const m = {
    settings: 'الإعدادات', ai_tools: 'أدوات AI', tasks: 'المهام', results: 'النتائج',
    notes: 'الملاحظات', activity_log: 'سجل الأنشطة', audit_log: 'سجل التدقيق',
    integration_log: 'سجل التكاملات', backup_meta: 'بيانات النسخ'
  };
  return m[k] || k;
}

async function confirmRestore() {
  if (!PENDING_RESTORE || BUSY) return;
  BUSY = true;
  try {
    /* applyRestore carries the whole path: preview, safety snapshot, snapshot check, the
       gated replace (counts and hashes), then the two log lines. */
    const res = await applyRestore(PENDING_RESTORE.body);
    if (!res.ok) {
      toast('فشلت الاستعادة: ' + (res.error || res.reason || 'عدم تطابق بعد الاستعادة'));
      await render();
      return;
    }
    PENDING_RESTORE = null;
    PICKED_TEXT = null;
    toast('تمت الاستعادة: ' + res.restored.length + ' جدول من الملف' +
      ((res.changed && res.changed.length) ? '، و' + res.changed.length + ' جدول محتواه اتغير' : '') +
      (res.preserved.length ? '، و' + res.preserved.length + ' جدول اتحفظ من الجهاز' : '') +
      (res.drops.length ? '، وفي ' + res.drops.length + ' جدول سجلات على الجهاز أكتر من النسخة' : '') +
      '. الأعداد والبصمات مطابقة.');
    await render();
  } catch (e) {
    /* applyRestore logs its own failures inside its scope. This path only has to speak to the
       user, and it must not throw on the way to doing it. */
    try { toast('فشلت الاستعادة: ' + (e && e.message ? e.message : e)); } catch (_) {}
  } finally {
    BUSY = false;
  }
}

async function rollbackSnapshot() {
  if (BUSY) return;
  const check = await verifySnapshot();
  if (!check.ok) return toast(check.reason);
  const s = check.snapshot;
  const ok = confirm('هترجع البيانات إلى لقطة ' + fmtDate(s.created_at) +
    ' (' + s.counts.tasks + ' مهمة، ' + s.counts.notes + ' ملاحظة).\n\n' +
    'البيانات الحالية هتتستبدل، ومخزن المشاريع هيفضل زي ما هو. تكمل؟');
  if (!ok) return;

  BUSY = true;
  try {
    const res = await rollbackFromSnapshot();
    if (!res.ok) {
      toast('فشل الرجوع: ' + (res.reason || res.error || 'عدم تطابق') + '. القاعدة هتفضل مقفولة.');
      return;
    }
    await logActivity('snapshot_rollback', 'رجوع إلى لقطة ' + String(s.created_at).slice(0, 10));
    await logAudit('snapshot_rollback', s.created_at);
    const db = await openDB();
    toast('تم الرجوع إلى لقطة الأمان. قاعدة البيانات فضلت إصدار ' + db.version +
      '، والمشاريع اتحفظت (' + ((await dbAll('projects')).length) + ').');
    await render();
  } catch (e) {
    toast('فشل الرجوع: ' + (e && e.message ? e.message : e));
  } finally {
    BUSY = false;
  }
}

/* ================= SETTINGS ================= */
async function viewSettings() {
  const reminderEnabled = await getSetting('reminder_enabled', true);
  const reminderDays = await getSetting('reminder_days', 7);
  const acts = await dbAll('activity_log');
  const audits = await dbAll('audit_log');
  const storage = await storageInfo();

  let html = header('الإعدادات');
  if (typeof needsPostUpgradeBackup === 'function' && await needsPostUpgradeBackup()) {
    html += '<div class="note bad" style="margin-bottom:12px">الترقية تمت. محتاج نسخة مشفرة جديدة بمخطط 2، ' +
      'عشان النسخة القديمة تفضل مرجع الرجوع الوحيد.</div>';
  }

  html += '<div class="sect-head"><h2>تذكير النسخ الاحتياطي</h2></div>';
  html += '<div class="card">' +
    '<div class="field"><label for="rdays">التذكير كل (أيام)</label>' +
      '<input id="rdays" type="number" min="1" max="90" value="' + Number(reminderDays) + '"></div>' +
    '<div class="row" style="margin-bottom:12px"><span class="sub">تفعيل التذكير</span>' +
      '<label style="display:flex;align-items:center;gap:8px"><input id="ren" type="checkbox" ' + (reminderEnabled ? 'checked' : '') + ' style="width:22px;height:22px;min-height:0"></label></div>' +
    '<button class="btn ghost" data-act="save-reminder">حفظ</button>' +
    '<div class="tiny" style="margin-top:10px">التنبيه يظهر داخل التطبيق عند فتحه فقط. مفيش إشعارات خلفية على iPhone في هذه المرحلة.</div>' +
  '</div>';

  html += '<div class="sect-head"><h2>روابط التطبيقات</h2></div>';
  html += '<div class="card">' + APPS.map((a) =>
    '<div class="kv"><span>' + esc(a.name) + '</span><b class="mono">' + esc(a.url.replace('https://', '')) + '</b></div>'
  ).join('') + '<div class="tiny" style="margin-top:8px">الروابط ثابتة في هذه المرحلة ومتحقق منها.</div></div>';

  html += '<div class="sect-head"><h2>سجل الأنشطة</h2></div>';
  html += '<div class="card">' +
    '<div class="kv"><span>عدد الأحداث</span><b>' + acts.length + ' / ' + ACTIVITY_MAX + '</b></div>' +
    '<div class="kv"><span>الاحتفاظ</span><b>' + ACTIVITY_DAYS + ' يوم</b></div>' +
    '<div class="kv"><span>سجل التدقيق</span><b>' + audits.length + ' / ' + AUDIT_MAX + '</b></div>' +
    '<div class="actions" style="margin-top:10px">' +
      '<button class="btn ghost" data-act="export-activity">تصدير السجل</button>' +
      '<button class="btn ghost" data-act="prune-now">تشغيل التنظيف</button>' +
    '</div>' +
    '<div class="tiny" style="margin-top:10px">السجل مش بيحفظ نص مهام ولا قيم مالية ولا كلمات مرور. التنظيف مسجل ومش صامت.</div>' +
  '</div>';

  html += '<div class="sect-head"><h2>التخزين</h2></div>';
  html += '<div class="card">' +
    '<div class="kv"><span>المستخدم</span><b>' + (storage.supported ? fmtBytes(storage.usage) : 'غير متاح') + '</b></div>' +
    '<div class="kv"><span>المتاح</span><b>' + (storage.supported ? fmtBytes(storage.quota) : 'غير متاح') + '</b></div>' +
    '<div class="kv"><span>دائم</span><b>' + (storage.persisted === null ? 'غير معروف' : (storage.persisted ? 'نعم' : 'لا')) + '</b></div>' +
    '<button class="btn ghost" style="margin-top:10px" data-act="persist">طلب تخزين دائم</button>' +
  '</div>';

  html += '<div class="sect-head"><h2>عن التطبيق</h2></div>';
  html += '<div class="card">' +
    '<div class="kv"><span>الإصدار</span><b>v' + APP_VERSION + '</b></div>' +
    '<div class="kv"><span>إصدار المخطط</span><b>' + SCHEMA_VERSION + '</b></div>' +
    '<div class="kv"><span>قاعدة البيانات</span><b class="mono">' + DB_NAME + '</b></div>' +
    '<div class="kv"><span>التكامل المباشر</span><b>معطل</b></div>' +
    '<div class="kv"><span>خدمات خارجية</span><b>لا يوجد</b></div>' +
    '<div class="note" style="margin-top:10px">حدود معروفة: التطبيقات الخمسة على نفس النطاق، فالفصل بينها تنظيمي وليس حاجزًا أمنيًا كاملًا. ORTI HUB لا يفتح ولا يقرأ ولا يعدل أي قاعدة بيانات غير <span class="mono">orti-hub-db</span>.</div>' +
  '</div>';

  html += '<div class="sect-head"><h2>منطقة الخطر</h2></div>';
  html += '<div class="card"><button class="btn danger" data-act="wipe">مسح كل بيانات ORTI HUB</button>' +
    '<div class="tiny" style="margin-top:10px">مش بيلمس بيانات التطبيقات الأربعة. خد نسخة مشفرة قبل التنفيذ.</div></div>';

  return html;
}

async function saveReminder() {
  const days = Number(($('#rdays') || {}).value || 7);
  const enabled = !!(($('#ren') || {}).checked);
  if (!days || days < 1 || days > 90) return toast('المدة لازم بين 1 و 90 يوم');
  await setSetting('reminder_days', days);
  await setSetting('reminder_enabled', enabled);
  await logActivity('settings_changed', 'تذكير النسخ: ' + (enabled ? 'كل ' + days + ' يوم' : 'موقوف'));
  toast('تم الحفظ');
  await render();
}

async function exportActivity() {
  const acts = await dbAll('activity_log');
  const audits = await dbAll('audit_log');
  const payload = { exported_at: nowISO(), app_version: APP_VERSION, activity_log: acts, audit_log: audits };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = 'orti-hub-logs-' + nowISO().slice(0, 10) + '.json';
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
  toast('تم تصدير السجل');
}

async function pruneNow() {
  const removed = await pruneActivity();
  toast(removed > 0 ? 'تم حذف ' + removed + ' حدث قديم' : 'مفيش أحداث قديمة تحتاج حذف');
  await render();
}

async function wipeAll() {
  if (!confirm('ده هيمسح كل بيانات ORTI HUB من المتصفح. بيانات التطبيقات الأربعة مش هتتأثر.\n\nتكمل؟')) return;
  if (!confirm('تأكيد أخير: مفيش رجوع بعد المسح إلا من نسخة مشفرة. نكمل؟')) return;
  /* The wipe is the last way out from inside the app, including on a locked device: it runs
     in one internal scope, it clears the lock with the data, and any failure is said out loud
     instead of leaving an unhandled rejection and a button that does nothing. */
  try {
    await withInternalWrite('wipe', async (scope) => {
      await replaceAllRaw({}, { scope: scope });
      await setSetting('seeded', true, scope);
      await setSetting('reminder_enabled', true, scope);
      await setSetting('reminder_days', 7, scope);
      await setSetting('app_status', {}, scope);
      await logActivity('data_cleared', 'مسح كل البيانات محليًا', scope);
      await snapClearAll(scope);
      const meta = (await metaGet()) || { id: SNAP_META_ID };
      meta.kind = 'fresh';
      meta.state = STATE_FRESH;
      meta.reason = null;
      meta.locked_at = null;
      meta.data_id = null;
      meta.integrity = null;
      meta.hashes = null;
      meta.backup_owed = false;
      await metaPut(meta);
    });
    unlockDB();
    VERIFY_PENDING = false;
    toast('تم مسح البيانات');
    await render();
  } catch (e) {
    toast('المسح ما اتمش: ' + String((e && e.message) || e));
    await render();
  }
}

/* ---------- global events ---------- */
document.addEventListener('click', async (ev) => {
  const el = ev.target.closest('[data-act]');
  if (!el) return;
  const act = el.getAttribute('data-act');
  const id = el.getAttribute('data-id');

  if (act === 'reload') { await render(); return; }
  if (act === 'reload-app' || act === 'update-now') { location.reload(); return; }
  if (act === 'check-app') { await checkApp(id); return; }
  if (act === 'do-backup') { await doBackup(); return; }
  if (act === 'pick-file') { pickFile(); return; }
  if (act === 'inspect-backup') { await inspectBackup(); return; }
  if (act === 'confirm-restore') { await confirmRestore(); return; }
  if (act === 'open-restore') { location.hash = '#/backup'; await render(); return; }
  if (act === 'rollback-snapshot') { await rollbackSnapshot(); return; }
  if (act === 'save-reminder') { await saveReminder(); return; }
  if (act === 'export-activity') { await exportActivity(); return; }
  if (act === 'prune-now') { await pruneNow(); return; }
  if (act === 'wipe') { await wipeAll(); return; }
  if (act === 'persist') {
    const ok = await requestPersist();
    await logActivity('persist_requested', ok ? 'تم تفعيل التخزين الدائم' : 'المتصفح لم يمنح التخزين الدائم');
    toast(ok ? 'تم تفعيل التخزين الدائم' : 'المتصفح لم يمنح التخزين الدائم');
    await render();
    return;
  }
});

window.addEventListener('hashchange', render);

/* ---------- boot ---------- */
(async function boot() {
  try {
    /* Verification first: no screen writes before the migration is proven, and a locked
       database shows the way back instead of the normal screens. */
    const mig = (typeof migrationBoot === 'function') ? await migrationBoot() : null;
    if (mig && mig.mode === 'locked') {
      appEl().innerHTML = '<div class="card"><h2>القاعدة مقفولة</h2>' +
        '<p class="sub">التحقق من الترقية لم يكتمل: ' + esc(mig.locked || '') + '</p>' +
        '<p class="tiny">البيانات اللي على الجهاز زي ما هي لحد ما تختار. ارجع من اللقطة اللي اتاخدت ' +
        'قبل الترقية، أو استعد نسختك المشفرة.</p>' +
        '<button class="btn primary" data-act="rollback-snapshot">رجوع من اللقطة</button>' +
        '<button class="btn" data-act="open-restore">استعادة نسخة مشفرة</button>' +
        '<button class="btn" data-act="reload-app">تحديث الصفحة</button></div>';
      return;
    }
    if (mig && mig.mode === 'upgrade_aborted') {
      appEl().innerHTML = '<div class="card"><h2>الترقية اتوقفت</h2>' +
        '<p class="sub">' + esc(mig.message || 'الترقية اتوقفت، وبياناتك زي ما هي') + '</p>' +
        '<p class="tiny">مفيش أي سجل اتغير. إعادة المحاولة بتعيد الترقية من أولها، ولو اتكررت استخدم نسختك المشفرة.</p>' +
        '<button class="btn primary" data-act="reload-app">إعادة المحاولة</button></div>';
      return;
    }
    if (mig && mig.mode === 'too_new') {
      appEl().innerHTML = '<div class="card"><h2>التطبيق محتاج تحديث</h2>' +
        '<p class="sub">' + esc(mig.message || 'قاعدة البيانات على هذا الجهاز أحدث من هذه النسخة من التطبيق.') + '</p>' +
        '<button class="btn primary" data-act="reload-app">إعادة تحميل</button></div>';
      return;
    }
    await initData();
  } catch (e) {
    const versionClash = e && (e.name === 'HubVersionError' || e.code === 'DB_VERSION_TOO_NEW' || e.name === 'VersionError');
    if (versionClash) {
      // The device database is newer than this build. Do not touch it: offer the reload.
      appEl().innerHTML = '<div class="card"><h2>التطبيق محتاج تحديث</h2>' +
        '<p class="sub">قاعدة البيانات على هذا الجهاز أحدث من هذه النسخة من التطبيق، فمش هتفتح عليها عشان مايحصلش أي فقد للبيانات.</p>' +
        '<p class="tiny">اقفل تابات ORTI HUB المفتوحة، وبعدين اضغط إعادة تحميل لتحميل أحدث نسخة.</p>' +
        '<button class="btn primary" data-act="reload-app">إعادة تحميل</button></div>';
      return;
    }
    appEl().innerHTML = '<div class="card"><h2>تعذر تهيئة التخزين المحلي</h2>' +
      '<p class="sub">' + esc(e && e.message ? e.message : e) + '</p>' +
      '<p class="tiny">لو بتستخدم سفاري في وضع التصفح الخاص، اقفل الوضع ده وحاول تاني.</p></div>';
    return;
  }
  await render();

  if ('serviceWorker' in navigator) {
    try {
      // If this page was already controlled, a controllerchange means a new worker took
      // over under an open page: offer the reload, never force it.
      const hadController = !!navigator.serviceWorker.controller;
      const reg = await navigator.serviceWorker.register('sw.js', { scope: './' });
      // Ask the worker to top up any missing offline files while we are online.
      const warm = () => {
        try {
          const sw = navigator.serviceWorker.controller || reg.active || reg.waiting || reg.installing;
          if (sw && sw.postMessage) sw.postMessage({ type: 'ORTI_HUB_WARM' });
        } catch (_) {}
      };
      warm();
      navigator.serviceWorker.addEventListener('controllerchange', () => {
        warm();
        if (hadController) showUpdateBar();
      });
    } catch (_) { /* offline caching unavailable; app still works online */ }
  }
})();

