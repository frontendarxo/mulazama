// مُلازَمة — клиентская логика (Supabase Auth + Postgres с RLS)
(() => {
const CFG = window.MULAZAMA_CONFIG || {};
const DEPTS = {tafsir:'التفسير والحديث', fiqh:'الفقه وأصوله', lugha:'اللغة العربية وآدابها'};
const ROLES = {student:'الطالب', sup:'المرشد المباشر', head:'رئيس القسم'};
const ROLE_D = {student:'تسجيل الحضور والمهام اليومية', sup:'مراجعة سجلات الطلبة والإرسال', head:'استلام التقارير وإحالتها'};
const DAYS = ['الأحد','الاثنين','الثلاثاء','الأربعاء','الخميس','الجمعة','السبت'];
const MONTHS = ['يناير','فبراير','مارس','أبريل','مايو','يونيو','يوليو','أغسطس','سبتمبر','أكتوبر','نوفمبر','ديسمبر'];
const UP = 'عمادة كلية الشريعة والدراسات الإسلامية';
const app = document.getElementById('app'), whoEl = document.getElementById('who');
const LOGO = document.querySelector('header img').src;

const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const pad = n => String(n).padStart(2, '0');
const ymd = d => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
const parse = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d || 1); };
const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
const monday = d => { const x = new Date(d.getFullYear(), d.getMonth(), d.getDate()); x.setDate(x.getDate() - ((x.getDay() + 6) % 7)); return x; };
const isWork = d => d.getDay() >= 1 && d.getDay() <= 4;
const nowHM = () => { const d = new Date(); return pad(d.getHours()) + ':' + pad(d.getMinutes()); };
const hrs = (a, b) => { if (!a || !b) return 0; const [h1, m1] = a.split(':').map(Number), [h2, m2] = b.split(':').map(Number); const m = h2 * 60 + m2 - h1 * 60 - m1; return m > 0 ? Math.round(m / 6) / 10 : 0; };
const fmtD = s => { const d = parse(s); return d.getDate() + ' ' + MONTHS[d.getMonth()]; };
const fmtM = m => { const d = parse(m + '-01'); return MONTHS[d.getMonth()] + ' ' + d.getFullYear(); };
const fmtTs = t => { try { return t ? new Date(t).toLocaleString('ar-AE-u-nu-latn', {dateStyle:'medium', timeStyle:'short'}) : ''; } catch (e) { return ''; } };
const today = () => ymd(new Date());
const toast = m => { const t = document.createElement('div'); t.className = 'toast'; t.textContent = m; document.body.appendChild(t); setTimeout(() => t.remove(), 3200); };
const redirectTo = () => CFG.SITE_URL || (location.origin + location.pathname);

if (!CFG.SUPABASE_URL || !CFG.SUPABASE_ANON_KEY || CFG.SUPABASE_URL.includes('YOUR-PROJECT') || !window.supabase) {
  app.innerHTML = `<div class="card empty-st"><h2>لم يُضبط الاتصال بقاعدة البيانات</h2><p>افتح الملف <b dir="ltr">config.js</b> وضع فيه رابط مشروع Supabase والمفتاح العام (anon key).</p></div>`;
  return;
}
const sb = window.supabase.createClient(CFG.SUPABASE_URL, CFG.SUPABASE_ANON_KEY, {auth: {persistSession: true, autoRefreshToken: true, detectSessionInUrl: true}});

// --- ошибки Supabase → понятный арабский текст ---
function arErr(e) {
  const m = (e && (e.message || e.error_description)) || '';
  if (/[؀-ۿ]/.test(m)) return m;                                   // наши сообщения из SQL уже на арабском
  if (/Invalid login credentials/i.test(m)) return 'البريد الإلكتروني أو كلمة المرور غير صحيحة.';
  if (/Email not confirmed/i.test(m)) return 'لم يُؤكَّد البريد الإلكتروني بعد. افتح رسالة التأكيد في بريدك.';
  if (/Password should be at least/i.test(m)) return 'كلمة المرور قصيرة جدًا.';
  if (/rate limit|too many|security purposes/i.test(m)) return 'محاولات كثيرة. انتظر قليلًا ثم حاول مرة أخرى.';
  if (/same.*password|different from the old/i.test(m)) return 'كلمة المرور الجديدة يجب أن تختلف عن القديمة.';
  if (/weak|pwned/i.test(m)) return 'كلمة المرور ضعيفة. اختر كلمة أقوى.';
  if (/row-level security|permission denied/i.test(m)) return 'ليست لديك صلاحية لهذا الإجراء.';
  if (/Failed to fetch|NetworkError/i.test(m)) return 'تعذّر الاتصال بالخادم. تحقّق من الإنترنت.';
  console.error(e);
  return 'حدث خطأ غير متوقع، حاول مرة أخرى.';
}
const must = ({data, error}) => { if (error) throw error; return data; };

// --- состояние ---
const st = {
  me: null, user: null, authMode: 'login', role: 'student', q1: null, range: 'week', anchor: new Date(),
  month: today().slice(0, 7), editRow: null, view: null, arg: null, headTab: 'sent', editToday: false,
  recovering: /type=recovery/.test(location.hash + location.search), sentTo: '', cur: null,
};
let holidays = {};

function header() {
  if (!st.me) { whoEl.innerHTML = st.user ? `<button class="btn sm ghost" data-act="logout">خروج</button>` : ''; return; }
  const m = st.me, extra = m.role === 'head' ? DEPTS[m.dept] : (m.role === 'student' ? m.number : '');
  whoEl.innerHTML = `<span class="chip">${esc(ROLES[m.role])}${extra ? ' · ' + esc(extra) : ''}</span><span class="nm">${esc(m.full_name)}</span><button class="btn sm ghost" data-act="logout">خروج</button>`;
}
const VIEWS = {};
async function go(view, arg) {
  st.view = view; st.arg = arg; st.editRow = null; header(); window.scrollTo({top: 0});
  try { await VIEWS[view](arg); } catch (e) { fail(e); }
  animate();
}
function animate() { app.classList.remove('enter'); void app.offsetWidth; app.classList.add('enter'); }
async function rerender() { try { await VIEWS[st.view](st.arg); } catch (e) { fail(e); } }
function fail(e) {
  app.innerHTML = `<div class="card empty-st"><p>${esc(arErr(e))}</p><button class="btn" data-act="reload">إعادة المحاولة</button></div>`;
}

/* ================= AUTH ================= */
const seal = `<aside class="seal"><img src="${LOGO}" alt=""><h2>مُلازَمة</h2><p>ملازمة الطالب لمرشده، مسجّلةً يومًا بيوم</p>
  <ol class="steps"><li><i>١</i><span><b>الطالب</b> يجيب كل يوم دوام: هل حضر وراجع المرشد؟ وما الذي أنجزه؟</span></li>
  <li><i>٢</i><span><b>المرشد المباشر</b> يراجع، يصحّح عند الحاجة، ويكتب ملاحظته على كل أسبوع.</span></li>
  <li><i>٣</i><span><b>رئيس القسم</b> يستلم تقرير الشهر ويحيله إلى العمادة.</span></li></ol></aside>`;
const pw = (name, label, ac) => `<label class="f"><span>${label}</span><div class="pw"><input type="password" name="${name}" required minlength="8" autocomplete="${ac}" dir="ltr"><button type="button" class="btn sm ghost" data-act="showpw" aria-label="إظهار كلمة المرور">إظهار</button></div></label>`;

VIEWS.auth = mode => {
  st.authMode = mode || st.authMode;
  const m = st.authMode;
  let body;
  if (m === 'login') body = `<form data-form="login" class="card" novalidate>
      <label class="f"><span>البريد الإلكتروني</span><input type="email" name="email" required autocomplete="email" dir="ltr"></label>
      ${pw('password', 'كلمة المرور', 'current-password')}
      <button class="btn primary wide">دخول</button>
      <p class="err"></p>
      <div class="row" style="margin-top:6px"><button type="button" class="btn ghost sm" data-act="authMode" data-v="forgot">نسيت كلمة المرور؟</button><button type="button" class="btn ghost sm sp" data-act="resend" hidden>إعادة إرسال رسالة التأكيد</button></div></form>`;
  else if (m === 'signup') body = `<form data-form="signup" class="card" novalidate>
      <label class="f"><span>البريد الإلكتروني</span><input type="email" name="email" required autocomplete="email" dir="ltr"></label>
      ${pw('password', 'كلمة المرور (8 أحرف على الأقل)', 'new-password')}
      ${pw('password2', 'تأكيد كلمة المرور', 'new-password')}
      <p class="hint">سنرسل رابط تأكيد إلى بريدك. لا يُفعَّل الحساب إلا بعد فتح الرابط، فلا يستطيع أحد غيرك التسجيل ببريدك.</p>
      <button class="btn primary wide">إنشاء الحساب</button><p class="err"></p></form>`;
  else if (m === 'forgot') body = `<form data-form="forgot" class="card" novalidate><h2>استعادة كلمة المرور</h2>
      <p class="sub">اكتب بريدك، وسنرسل إليه رابطًا لتعيين كلمة مرور جديدة.</p>
      <label class="f"><span>البريد الإلكتروني</span><input type="email" name="email" required autocomplete="email" dir="ltr"></label>
      <button class="btn primary wide">إرسال الرابط</button><p class="err"></p>
      <button type="button" class="btn ghost sm" data-act="authMode" data-v="login">العودة إلى الدخول</button></form>`;
  else if (m === 'recover') body = `<form data-form="recover" class="card" novalidate><h2>تعيين كلمة مرور جديدة</h2>
      <p class="sub">${esc(st.user?.email || '')}</p>
      ${pw('password', 'كلمة المرور الجديدة', 'new-password')}${pw('password2', 'تأكيد كلمة المرور', 'new-password')}
      <button class="btn primary wide">حفظ كلمة المرور</button><p class="err"></p></form>`;
  else body = `<div class="card"><h2>تحقّق من بريدك</h2>
      <p>أرسلنا رسالة إلى <b dir="ltr">${esc(st.sentTo)}</b>. افتح الرابط الذي فيها لإكمال العملية.</p>
      <p class="hint">إن لم تصلك الرسالة خلال دقائق فتفقّد مجلد الرسائل غير المرغوب فيها. وإن كان البريد مسجّلًا من قبل فاستخدم «دخول» أو «نسيت كلمة المرور».</p>
      <button class="btn" data-act="authMode" data-v="login">العودة إلى الدخول</button></div>`;
  const tabs = (m === 'login' || m === 'signup') ? `<div class="tabs" role="tablist" style="margin-bottom:14px;width:max-content;max-width:100%">
      <button role="tab" class="${m === 'login' ? 'on' : ''}" aria-selected="${m === 'login'}" data-act="authMode" data-v="login">دخول</button>
      <button role="tab" class="${m === 'signup' ? 'on' : ''}" aria-selected="${m === 'signup'}" data-act="authMode" data-v="signup">حساب جديد</button></div>` : '';
  app.innerHTML = `<div class="login"><div><h1>سجل الحضور اليومي والمهام المنجزة</h1>
    <p class="sub">لطلبة الدراسات العليا في كلية الشريعة والدراسات الإسلامية: يسجّل الطالب حضوره وإنجازه، ويراجع المرشد المباشر، ويستلم رئيس القسم التقارير.</p>
    ${tabs}${body}</div>${seal}</div>`;
  header();
  app.querySelector('input')?.focus();
};

// Профиль ещё не создан: выбор роли и данных (после подтверждения почты)
VIEWS.onboard = () => {
  const r = st.role;
  const dept = `<label class="f"><span>القسم</span><select name="dept" required>${Object.entries(DEPTS).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select></label>`;
  const f = r === 'student'
    ? `${dept}<label class="f"><span>الاسم الكامل بالعربية</span><input type="text" name="name" required autocomplete="name"></label>
       <label class="f"><span>الرقم الجامعي</span><input type="text" name="number" required placeholder="M26110959" dir="ltr"></label>
       <p class="hint">يحدّد رئيس القسم مرشدك المباشر، ولا حاجة لإدخاله هنا.</p>`
    : `<label class="f"><span>الاسم الكامل</span><input type="text" name="name" required></label>
       <label class="f"><span>الرقم الوظيفي</span><input type="text" name="number" required dir="ltr"></label>${dept}
       <p class="hint">يُقبل هذا الدور فقط إن كان بريدك <b dir="ltr">${esc(st.user?.email)}</b> مسجّلًا لدى إدارة الكلية لهذا الدور والقسم.</p>`;
  app.innerHTML = `<div class="login"><div><h1>إكمال بيانات الحساب</h1>
    <p class="sub">تمّ تأكيد بريدك <b dir="ltr">${esc(st.user?.email)}</b>. اختر دورك وأكمل البيانات مرة واحدة.</p>
    <div class="roles" role="radiogroup" aria-label="الدور">${Object.keys(ROLES).map(k => `<button type="button" class="role${k === r ? ' on' : ''}" role="radio" aria-checked="${k === r}" data-act="role" data-v="${k}"><b>${ROLES[k]}</b><span>${ROLE_D[k]}</span></button>`).join('')}</div>
    <form data-form="onboard" class="card" novalidate>${f}
      <label class="ack"><input type="checkbox" name="ack"><span>أقرّ بأن هذه البيانات صحيحة وتخصّني.</span></label>
      <button class="btn primary wide">حفظ ومتابعة</button><p class="err"></p></form></div>${seal}</div>`;
  header();
};
async function fillSups() {
  const f = app.querySelector('form[data-form=onboard]'); if (!f || !f.sup) return;
  try {
    const list = must(await sb.rpc('list_supervisors', {p_dept: f.dept.value}));
    document.getElementById('sups').innerHTML = list.map(s => `<option value="${esc(s.number)}">${esc(s.full_name)}</option>`).join('');
  } catch (e) { /* список не обязателен */ }
}

async function loadProfile() {
  const {data: {user}} = await sb.auth.getUser();
  st.user = user;
  if (!user) { st.me = null; return go('auth', 'login'); }
  const p = must(await sb.from('profiles').select('*').eq('id', user.id).maybeSingle());
  st.me = p;
  if (!p) return go('onboard');
  go(p.role === 'student' ? 'student' : p.role === 'sup' ? 'sup' : 'head');
}

/* ================= TABLE (общий для всех ролей) ================= */
const norm = e => ({...e, date: e.day, sup: e.sup_edited ? {edited: true, at: e.sup_edited_at, original: e.original_task} : null});
const byDate = rows => Object.fromEntries((rows || []).map(norm).map(e => [e.date, e]));
const byWeek = rows => Object.fromEntries((rows || []).map(n => [n.week, n]));
async function loadHolidays() {
  try { holidays = Object.fromEntries(must(await sb.from('holidays').select('day,label')).map(h => [h.day, h.label])); } catch (e) {}
}
function weeksIn(from, to) { const out = []; let m = monday(from); while (m <= to) { out.push(m); m = addDays(m, 7); } return out; }

function renderLog(map, notes, from, to, mode) {
  const t = today(); let html = '';
  for (const wk of weeksIn(from, to)) {
    const wkey = ymd(wk), days = [0, 1, 2, 3].map(i => addDays(wk, i)).filter(d => d >= from && d <= to);
    if (!days.length) continue; let tot = 0;
    const rows = days.map(d => {
      const k = ymd(d), e = map[k], fut = k > t;
      if (mode === 'sup' && st.editRow === k) return `<tr class="edit"><td colspan="7"><form data-form="row" data-date="${k}">
        <div class="row" style="margin-bottom:10px"><b>${DAYS[d.getDay()]} ${fmtD(k)}</b>
        <label class="row" style="gap:6px"><input type="checkbox" name="att" ${e?.attended !== false ? 'checked' : ''} style="width:18px;height:18px;accent-color:var(--gold)"> حاضر</label></div>
        <div class="grid2"><label class="f"><span>وقت الحضور</span><input type="time" name="arrive" value="${esc(e?.arrive || '')}"></label>
        <label class="f"><span>وقت الانصراف</span><input type="time" name="depart" value="${esc(e?.depart || '')}"></label></div>
        <label class="f"><span>المهمة المنجزة</span><textarea name="task">${esc(e?.task || '')}</textarea></label>
        <div class="row"><button class="btn primary sm">حفظ التعديل</button><button type="button" class="btn sm" data-act="cancelRow">إلغاء</button></div></form></td></tr>`;
      const h = e?.attended ? hrs(e.arrive, e.depart) : 0; tot += h;
      const status = !e ? (fut ? '' : (holidays[k] ? `<span class="badge b-none">إجازة</span>` : `<span class="badge b-none">لم يُسجَّل</span>`))
        : e.attended ? `<span class="badge b-ok">حاضر</span>` : `<span class="badge b-no">غائب</span>`;
      const ed = e?.sup?.edited ? `<div style="margin-top:6px"><span class="badge b-ed">عُدِّل من المرشد المباشر · ${esc(fmtTs(e.sup.at))}</span></div>${e.sup.original != null ? `<details class="orig"><summary>النص الأصلي للطالب</summary>${esc(e.sup.original || '—')}</details>` : ''}` : '';
      const act = mode === 'sup' && !fut ? `<button class="btn sm" data-act="editRow" data-date="${k}">${e ? 'تعديل' : 'إضافة'}</button>` : '';
      return `<tr class="${fut ? 'future' : ''}"><td>${DAYS[d.getDay()]}</td><td class="n">${fmtD(k)}</td><td class="n">${esc(e?.attended ? e.arrive || '—' : '—')}</td><td class="n">${esc(e?.attended ? e.depart || '—' : '—')}</td><td class="n">${h || '—'}</td><td class="task">${e?.task ? esc(e.task) : ''}${ed}</td><td>${status} ${act}</td></tr>`;
    }).join('');
    const n = notes[wkey];
    const note = mode === 'sup'
      ? `<form class="note" data-form="note" data-week="${wkey}"><label class="f" style="margin:0 0 8px"><span>ملاحظات المرشد على هذا الأسبوع</span><textarea name="text" style="min-height:70px">${esc(n?.text || '')}</textarea></label><button class="btn sm">حفظ الملاحظة</button>${n?.updated_at ? ` <small style="color:var(--muted)">آخر حفظ: ${esc(fmtTs(n.updated_at))}</small>` : ''}</form>`
      : `<div class="note"><b>ملاحظات المرشد:</b> ${n?.text ? `<p>${esc(n.text)}</p>` : '<span class="empty">لا توجد ملاحظات.</span>'}</div>`;
    html += `<section class="week"><h3>الأسبوع من ${fmtD(ymd(days[0]))} إلى ${fmtD(ymd(days[days.length - 1]))}</h3>
      <table class="stack"><thead><tr><th>اليوم</th><th>التاريخ</th><th>وقت الحضور</th><th>وقت الانصراف</th><th>الساعات الفعلية</th><th>المهمة المنجزة</th><th>الحالة</th></tr></thead>
      <tbody>${rows}<tr class="tot"><td colspan="4">مجموع الساعات الفعلية خلال الأسبوع</td><td class="n">${Math.round(tot * 10) / 10}</td><td colspan="2"></td></tr></tbody></table>${note}</section>`;
  }
  return html || '<p class="empty-st">لا توجد أيام دوام في هذه الفترة.</p>';
}
function statsOf(map, from, to) {
  const t = today(); let work = 0, pres = 0, h = 0;
  for (let d = new Date(from); d <= to; d = addDays(d, 1)) {
    const k = ymd(d); if (!isWork(d) || k > t || holidays[k]) continue;
    work++; const e = map[k]; if (e?.attended) { pres++; h += hrs(e.arrive, e.depart); }
  }
  return `<div class="stats"><div><small>أيام الحضور</small><b>${pres} / ${work}</b></div><div><small>الساعات الفعلية</small><b>${Math.round(h * 10) / 10}</b></div><div><small>أيام الغياب أو دون تسجيل</small><b>${work - pres}</b></div></div>`;
}
const monthRange = m => { const a = parse(m + '-01'); return [a, new Date(a.getFullYear(), a.getMonth() + 1, 0)]; };
const shiftMonth = (m, n) => { const a = parse(m + '-01'); a.setMonth(a.getMonth() + n); return ymd(a).slice(0, 7); };

/* ================= STUDENT ================= */
VIEWS.student = async () => {
  const me = st.me; await loadHolidays();
  const [en, no] = await Promise.all([
    sb.from('entries').select('*').eq('student_id', me.id).order('day'),
    sb.from('weeknotes').select('*').eq('student_id', me.id),
  ]).then(rs => rs.map(must));
  const map = byDate(en), notes = byWeek(no);
  const t = today(), td = new Date(), e = map[t]; let card;
  if (!isWork(td)) card = `<h2>اليوم ${DAYS[td.getDay()]} — ليس يوم دوام</h2><p class="sub" style="margin:0">أيام الدوام من الاثنين إلى الخميس. يمكنك مراجعة سجلك أدناه.</p>`;
  else if (holidays[t]) card = `<h2>اليوم إجازة: ${esc(holidays[t])}</h2><p class="sub" style="margin:0">لا يلزم التسجيل اليوم.</p>`;
  else if (e && !st.editToday) {
    card = `<div class="row" style="margin-bottom:14px"><h2>سجلّ اليوم · ${DAYS[td.getDay()]} ${fmtD(t)}</h2><span class="sp">${e.attended ? '<span class="badge b-ok">حاضر</span>' : '<span class="badge b-no">غائب</span>'}</span></div>
      ${e.attended ? `<div class="done"><div class="kv"><small>وقت الحضور</small><b>${esc(e.arrive || '—')}</b></div><div class="kv"><small>وقت الانصراف</small><b>${esc(e.depart || '—')}</b></div><div class="kv"><small>الساعات</small><b>${hrs(e.arrive, e.depart) || '—'}</b></div>
      <div class="kv t"><small>العمل المنجز</small><div style="white-space:pre-wrap">${esc(e.task)}</div></div></div>` : '<p style="margin:0">سُجّل أنك لم تحضر اليوم.</p>'}
      ${e.sup?.edited ? '<p><span class="badge b-ed">عدّل المرشد المباشر هذا اليوم</span></p>' : ''}
      <div class="row" style="margin-top:16px">${e.attended && !e.depart && !e.sup?.edited ? '<button class="btn primary" data-act="leaveNow">تسجيل وقت الانصراف الآن</button>' : ''}${!e.sup?.edited ? '<button class="btn" data-act="editToday">تعديل سجل اليوم</button>' : ''}</div>`;
  } else {
    const q1 = st.q1 ?? (e ? (e.attended ? 'yes' : 'no') : null);
    card = `<p class="sub" style="margin:0 0 6px">${DAYS[td.getDay()]} ${fmtD(t)}</p><p class="q">هل حضرت اليوم وراجعت المرشد المباشر؟</p>
      <div class="yn"><button class="btn${q1 === 'yes' ? ' on' : ''}" data-act="q1" data-v="yes">نعم</button><button class="btn${q1 === 'no' ? ' on' : ''}" data-act="q1" data-v="no">لا</button></div>
      ${q1 === 'yes' ? `<form data-form="today"><p class="q">ما هو العمل الذي أنجزته اليوم؟</p>
        <label class="f"><span class="sr">العمل المنجز</span><textarea name="task" required placeholder="مثال: متابعة الأعمال البحثية، تخريج أحاديث الفصل الثاني…">${esc(e?.task || '')}</textarea></label>
        <div class="grid2"><label class="f"><span>وقت الحضور</span><input type="time" name="arrive" value="${esc(e?.arrive || nowHM())}"></label><label class="f"><span>وقت الانصراف (يمكن تسجيله لاحقًا)</span><input type="time" name="depart" value="${esc(e?.depart || '')}"></label></div>
        <label class="ack"><input type="checkbox" name="ack"><span>أقرّ بأن ما سجّلته صحيح، وأنني راجعته قبل الإرسال، وأتحمّل مسؤوليته.</span></label>
        <button class="btn primary">حفظ سجل اليوم</button><p class="err"></p></form>` : ''}
      ${q1 === 'no' ? `<form data-form="absent"><label class="ack"><input type="checkbox" name="ack"><span>أقرّ بأنني لم أحضر اليوم، وأتحمّل مسؤولية هذا التسجيل.</span></label><button class="btn primary">تسجيل الغياب</button><p class="err"></p></form>` : ''}`;
  }
  let from, to, label; const a = st.anchor;
  if (st.range === 'week') { from = monday(a); to = addDays(from, 3); label = `${fmtD(ymd(from))} – ${fmtD(ymd(to))}`; }
  else if (st.range === 'month') { [from, to] = monthRange(ymd(a).slice(0, 7)); label = fmtM(ymd(a).slice(0, 7)); }
  else { const first = en[0]?.day; from = first ? parse(first) : parse(String(me.created_at).slice(0, 10)); to = new Date(); label = 'منذ بداية التسجيل'; }
  const fresh = must(await sb.from('profiles').select('*').eq('id', me.id).maybeSingle()); if (fresh) Object.assign(me, fresh);
  let supName = '';
  if (me.supervisor_no) { try { supName = (must(await sb.rpc('list_supervisors', {p_dept: me.dept})).find(x => x.number === me.supervisor_no) || {}).full_name || ''; } catch (e) {} }
  app.innerHTML = `<h1>أهلًا، ${esc(me.full_name)}</h1><p class="sub">${esc(DEPTS[me.dept])} · الرقم الجامعي ${esc(me.number)} · ${me.supervisor_no ? `المرشد المباشر: ${esc(supName || me.supervisor_no)}` : 'لم يحدّد رئيس القسم مرشدك المباشر بعد'}</p>
    <section class="card">${card}</section>
    <section class="card"><div class="row"><h2>نشاطي</h2><div class="tabs sp" role="tablist">${[['week', 'أسبوع'], ['month', 'شهر'], ['all', 'الفصل كله']].map(([k, v]) => `<button role="tab" aria-selected="${st.range === k}" class="${st.range === k ? 'on' : ''}" data-act="range" data-v="${k}">${v}</button>`).join('')}</div></div>
    <div class="row" style="margin-top:12px">${st.range !== 'all' ? `<div class="nav"><button class="btn sm" data-act="shift" data-v="-1" aria-label="الفترة السابقة">السابق</button><b>${label}</b><button class="btn sm" data-act="shift" data-v="1" aria-label="الفترة التالية">التالي</button></div>` : `<b>${label}</b>`}</div>
    ${statsOf(map, from, to)}${renderLog(map, notes, from, to, 'student')}</section>`;
};

/* ================= SUPERVISOR ================= */
VIEWS.sup = async () => {
  const me = st.me, t = today(), m = t.slice(0, 7);
  const [studs, todays, reps] = await Promise.all([
    sb.from('profiles').select('id,full_name,number,dept,email').eq('role', 'student').eq('supervisor_no', me.number).order('full_name'),
    sb.from('entries').select('student_id,attended').eq('day', t),
    sb.from('reports').select('student_id,month,status').eq('month', m),
  ]).then(rs => rs.map(must));
  const tmap = Object.fromEntries(todays.map(e => [e.student_id, e])), rmap = Object.fromEntries(reps.map(r => [r.student_id, r]));
  app.innerHTML = `<h1>طلبتي</h1><p class="sub">${esc(me.full_name)} · ${esc(DEPTS[me.dept])} · الرقم الوظيفي <b dir="ltr">${esc(me.number)}</b> — يُسند رئيسُ القسم الطلبةَ إليك.</p>
    <section class="card">${studs.length ? `<table class="list stack"><thead><tr><th>الطالب</th><th>الرقم الجامعي</th><th>القسم</th><th>اليوم</th><th>تقرير ${fmtM(m)}</th></tr></thead><tbody>
    ${studs.map(s => { const e = tmap[s.id], r = rmap[s.id]; return `<tr class="click" data-act="openStud" data-v="${esc(s.id)}" tabindex="0"><td><b>${esc(s.full_name)}</b></td><td class="n">${esc(s.number)}</td><td>${esc(DEPTS[s.dept] || '')}</td>
      <td>${e ? (e.attended ? '<span class="badge b-ok">حاضر</span>' : '<span class="badge b-no">غائب</span>') : '<span class="badge b-none">لم يُسجَّل</span>'}</td>
      <td>${r ? (r.status === 'forwarded' ? '<span class="badge b-ok">أُحيل إلى العمادة</span>' : '<span class="badge b-ed">أُرسل إلى رئيس القسم</span>') : '<span class="badge b-none">لم يُرسل</span>'}</td></tr>`; }).join('')}</tbody></table>`
    : `<div class="empty-st"><p>لا يوجد طلبة مرتبطون بك بعد.</p><p>يظهر الطلبة هنا بعد أن يُسندهم رئيس القسم إليك.</p></div>`}</section>`;
};
VIEWS.supStudent = async sid => {
  await loadHolidays();
  const [s, en, no, rep] = await Promise.all([
    sb.from('profiles').select('*').eq('id', sid).maybeSingle(),
    sb.from('entries').select('*').eq('student_id', sid).order('day'),
    sb.from('weeknotes').select('*').eq('student_id', sid),
    sb.from('reports').select('id,status,sent_at,forwarded_at').eq('student_id', sid).eq('month', st.month).maybeSingle(),
  ]).then(rs => rs.map(must));
  if (!s) return go('sup');
  const map = byDate(en), notes = byWeek(no), [from, to] = monthRange(st.month), locked = rep?.status === 'forwarded';
  st.cur = {s, sid, map, notes, from, to};
  app.innerHTML = `<button class="btn sm ghost back" data-act="goSup">العودة إلى قائمة الطلبة</button>
    <h1>${esc(s.full_name)}</h1><p class="sub">الرقم الجامعي ${esc(s.number)} · ${esc(DEPTS[s.dept] || '')} · <span dir="ltr">${esc(s.email || '')}</span></p>
    <section class="card"><div class="row"><div class="nav"><button class="btn sm" data-act="month" data-v="-1" aria-label="الشهر السابق">السابق</button><b>${fmtM(st.month)}</b><button class="btn sm" data-act="month" data-v="1" aria-label="الشهر التالي">التالي</button></div>
    <div class="sp">${rep ? (locked ? `<span class="badge b-ok">أحاله رئيس القسم إلى العمادة · ${esc(fmtTs(rep.forwarded_at))}</span>` : `<span class="badge b-ed">أُرسل إلى رئيس القسم · ${esc(fmtTs(rep.sent_at))}</span>`) : ''}</div>
    <button class="btn primary" data-act="sendRep" ${locked ? 'disabled' : ''}>${rep && !locked ? 'إعادة إرسال التقرير' : 'إرسال تقرير الشهر إلى رئيس القسم'}</button></div>
    ${statsOf(map, from, to)}${renderLog(map, notes, from, to, 'sup')}</section>`;
};

/* ================= HEAD ================= */
VIEWS.head = async () => {
  const me = st.me; await loadHolidays();
  const reps = must(await sb.from('reports').select('id,student_name,sno,sup_name,month,sent_at,status').eq('dept', me.dept).order('sent_at', {ascending: false}));
  const isSent = r => r.status !== 'forwarded';
  const list = reps.filter(r => (st.headTab === 'sent') === isSent(r));
  const hol = Object.entries(holidays).sort();
  const [studs, sups] = await Promise.all([
    sb.from('profiles').select('id,full_name,number,supervisor_no').eq('role', 'student').eq('dept', me.dept).order('full_name'),
    sb.rpc('list_supervisors', {p_dept: me.dept}),
  ]).then(rs => rs.map(must));
  const unassigned = studs.filter(s => !s.supervisor_no || !sups.some(x => x.number === s.supervisor_no)).length;
  const assign = `<section class="card"><h2>توزيع الطلبة على المرشدين</h2><p class="sub">اختر المرشد المباشر لكل طالب في القسم، ويُحفظ الاختيار فورًا.${unassigned ? ` الطلبة دون مرشد: <b>${unassigned}</b>.` : ''}</p>
    ${!studs.length ? '<p class="empty-st">لم يسجّل أي طالب من هذا القسم بعد.</p>' : !sups.length ? '<p class="empty-st">لم يسجّل أي مرشد من هذا القسم بعد.</p>' : `<table class="list stack"><thead><tr><th>الطالب</th><th>الرقم الجامعي</th><th>المرشد المباشر</th></tr></thead><tbody>
    ${studs.map(s => `<tr><td><b>${esc(s.full_name)}</b></td><td class="n">${esc(s.number)}</td><td><select data-assign="${esc(s.id)}" aria-label="المرشد المباشر للطالب ${esc(s.full_name)}" style="min-height:40px"><option value="">— لم يُحدَّد —</option>${sups.map(x => `<option value="${esc(x.number)}"${x.number === s.supervisor_no ? ' selected' : ''}>${esc(x.full_name)} (${esc(x.number)})</option>`).join('')}</select></td></tr>`).join('')}</tbody></table>`}</section>`;
  app.innerHTML = `<h1>تقارير قسم ${esc(DEPTS[me.dept])}</h1><p class="sub">${esc(me.full_name)} · رئيس القسم</p>
    <section class="card"><div class="tabs" role="tablist" style="width:max-content;max-width:100%">${[['sent', 'الواردة'], ['fwd', 'المُحالة إلى العمادة']].map(([k, v]) => `<button role="tab" class="${st.headTab === k ? 'on' : ''}" aria-selected="${st.headTab === k}" data-act="htab" data-v="${k}">${v} (${reps.filter(r => (k === 'sent') === isSent(r)).length})</button>`).join('')}</div>
    ${list.length ? `<table class="list stack" style="margin-top:14px"><thead><tr><th>الطالب</th><th>الرقم الجامعي</th><th>المرشد المباشر</th><th>الشهر</th><th>تاريخ الإرسال</th><th>الحالة</th></tr></thead><tbody>
    ${list.map(r => `<tr class="click" data-act="openRep" data-v="${esc(r.id)}" tabindex="0"><td><b>${esc(r.student_name)}</b></td><td class="n">${esc(r.sno)}</td><td>${esc(r.sup_name)}</td><td>${esc(fmtM(r.month))}</td><td class="n">${esc(fmtTs(r.sent_at))}</td><td>${r.status === 'forwarded' ? '<span class="badge b-ok">أُحيل</span>' : '<span class="badge b-ed">بانتظار المراجعة</span>'}</td></tr>`).join('')}</tbody></table>`
    : '<p class="empty-st">لا توجد تقارير هنا.</p>'}</section>
    ${assign}
    <section class="card"><h2>الإجازات الرسمية</h2><p class="sub">في أيام الإجازة لا يُطلب من الطلبة التسجيل.</p>
    <form data-form="hol" class="row" style="align-items:flex-end"><label class="f" style="margin:0;flex:1 1 160px"><span>التاريخ</span><input type="date" name="date" required></label><label class="f" style="margin:0;flex:2 1 220px"><span>المناسبة</span><input type="text" name="label" placeholder="مثال: اليوم الوطني"></label><button class="btn">إضافة</button></form>
    ${hol.length ? `<ul style="padding-inline-start:20px;margin:16px 0 0">${hol.map(([d, l]) => `<li>${esc(fmtD(d))} ${d.slice(0, 4)} — ${esc(l)} <button class="btn sm ghost" data-act="delHol" data-v="${esc(d)}">حذف</button></li>`).join('')}</ul>` : ''}</section>`;
};
VIEWS.headReport = async id => {
  await loadHolidays();
  const r = must(await sb.from('reports').select('*').eq('id', id).maybeSingle()); if (!r) return go('head');
  const map = byDate(r.entries), notes = byWeek(r.notes), [from, to] = monthRange(r.month);
  app.innerHTML = `<button class="btn sm ghost back" data-act="goHead">العودة إلى التقارير</button>
    <h1>${esc(r.student_name)} — ${esc(fmtM(r.month))}</h1><p class="sub">الرقم الجامعي ${esc(r.sno)} · المرشد المباشر: ${esc(r.sup_name)} · أُرسل ${esc(fmtTs(r.sent_at))}</p>
    <section class="card">${statsOf(map, from, to)}${renderLog(map, notes, from, to, 'read')}</section>
    <section class="card">${r.status === 'forwarded' ? `<h2>أُحيل إلى ${UP}</h2><p class="sub" style="margin:0">${esc(fmtTs(r.forwarded_at))} · ${esc(r.head_name)}${r.head_note ? `<br>ملاحظة رئيس القسم: ${esc(r.head_note)}` : ''}</p>`
    : `<form data-form="fwd" data-id="${esc(id)}"><h2>إحالة التقرير إلى ${UP}</h2><label class="f" style="margin-top:12px"><span>ملاحظة رئيس القسم (اختيارية)</span><textarea name="note" style="min-height:80px"></textarea></label>
      <label class="ack"><input type="checkbox" name="ack"><span>أقرّ بأنني اطّلعت على جميع ما في هذا التقرير وراجعته قبل إحالته.</span></label><button class="btn primary">إحالة التقرير</button><p class="err"></p></form>`}</section>`;
};

function sendModal() {
  const c = st.cur; if (!c) return;
  const n = Object.values(c.map).filter(e => e.date >= ymd(c.from) && e.date <= ymd(c.to)).length;
  const m = document.createElement('div'); m.className = 'modal';
  m.innerHTML = `<form class="card" data-form="send" role="dialog" aria-modal="true"><h2>إرسال تقرير ${fmtM(st.month)}</h2>
    <p class="sub">الطالب: ${esc(c.s.full_name)} · ${n} يومًا مسجّلًا · يُرسل إلى رئيس قسم ${esc(DEPTS[c.s.dept] || '')}.</p>
    <label class="ack"><input type="checkbox" name="ack"><span>أقرّ بأنني قرأت جميع ما يُرسَل في هذا التقرير وراجعته، وأتحمّل مسؤولية صحته.</span></label>
    <div class="row"><button class="btn primary">إرسال</button><button type="button" class="btn" data-act="closeModal">إلغاء</button></div><p class="err"></p></form>`;
  document.body.appendChild(m);
}

/* ================= EVENTS ================= */
document.addEventListener('click', async ev => {
  const b = ev.target.closest('[data-act]'); if (!b) return; const a = b.dataset.act, v = b.dataset.v;
  try {
    if (a === 'authMode') go('auth', v);
    else if (a === 'showpw') { const i = b.previousElementSibling; i.type = i.type === 'password' ? 'text' : 'password'; b.textContent = i.type === 'password' ? 'إظهار' : 'إخفاء'; }
    else if (a === 'resend') {
      const email = app.querySelector('[name=email]')?.value.trim(); if (!email) return;
      must(await sb.auth.resend({type: 'signup', email, options: {emailRedirectTo: redirectTo()}}));
      st.sentTo = email; go('auth', 'sent');
    }
    else if (a === 'role') { st.role = v; VIEWS.onboard(); }
    else if (a === 'logout') { await sb.auth.signOut(); }
    else if (a === 'reload') rerender();
    else if (a === 'q1') { st.q1 = v; rerender(); }
    else if (a === 'editToday') { st.editToday = true; st.q1 = null; rerender(); }
    else if (a === 'leaveNow') { must(await sb.from('entries').update({depart: nowHM()}).eq('student_id', st.me.id).eq('day', today())); toast('سُجّل وقت الانصراف.'); rerender(); }
    else if (a === 'range') { st.range = v; st.anchor = new Date(); rerender(); }
    else if (a === 'shift') { const n = +v; st.anchor = st.range === 'week' ? addDays(st.anchor, 7 * n) : new Date(st.anchor.getFullYear(), st.anchor.getMonth() + n, 1); rerender(); }
    else if (a === 'openStud') { st.month = today().slice(0, 7); go('supStudent', v); }
    else if (a === 'goSup') go('sup');
    else if (a === 'goHead') go('head');
    else if (a === 'month') { st.month = shiftMonth(st.month, +v); go('supStudent', st.arg); }
    else if (a === 'editRow') { st.editRow = b.dataset.date; await VIEWS.supStudent(st.arg); app.querySelector('form[data-form=row] textarea')?.focus(); }
    else if (a === 'cancelRow') { st.editRow = null; rerender(); }
    else if (a === 'sendRep') sendModal();
    else if (a === 'closeModal') b.closest('.modal').remove();
    else if (a === 'htab') { st.headTab = v; rerender(); }
    else if (a === 'openRep') go('headReport', v);
    else if (a === 'delHol') { must(await sb.from('holidays').delete().eq('day', v)); toast('حُذفت الإجازة.'); rerender(); }
  } catch (e) { toast(arErr(e)); }
});
document.addEventListener('keydown', ev => { if (ev.key === 'Enter' && ev.target.matches('tr.click')) ev.target.click(); });
document.addEventListener('change', async ev => {
  const t = ev.target;
  if (t.dataset && t.dataset.assign && st.me?.role === 'head') {
    t.disabled = true;
    try { must(await sb.rpc('assign_supervisor', {p_student: t.dataset.assign, p_sup_number: t.value || null})); toast(t.value ? 'حُفظ المرشد المباشر للطالب.' : 'أُلغي إسناد المرشد.'); }
    catch (e) { toast(arErr(e)); rerender(); }
    finally { t.disabled = false; }
  }
});

const emailOk = s => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s);
document.addEventListener('submit', async ev => {
  ev.preventDefault();
  const f = ev.target, k = f.dataset.form, err = f.querySelector('.err');
  const btn = f.querySelector('button:not([type=button])'); if (btn) btn.disabled = true;
  const bad = m => { if (err) err.textContent = m; else toast(m); };
  if (err) err.textContent = '';
  try {
    if (k === 'login') {
      const email = f.email.value.trim();
      if (!emailOk(email) || !f.password.value) return bad('اكتب البريد الإلكتروني وكلمة المرور.');
      const {error} = await sb.auth.signInWithPassword({email, password: f.password.value});
      if (error) { if (/not confirmed/i.test(error.message)) app.querySelector('[data-act=resend]').hidden = false; return bad(arErr(error)); }
      // дальше сработает onAuthStateChange → SIGNED_IN
    } else if (k === 'signup') {
      const email = f.email.value.trim();
      if (!emailOk(email)) return bad('البريد الإلكتروني غير صحيح.');
      if (f.password.value.length < 8) return bad('كلمة المرور يجب أن تكون 8 أحرف على الأقل.');
      if (f.password.value !== f.password2.value) return bad('كلمتا المرور غير متطابقتين.');
      if (CFG.ALLOWED_EMAIL_DOMAIN && !email.toLowerCase().endsWith('@' + CFG.ALLOWED_EMAIL_DOMAIN.toLowerCase())) return bad('يُقبل البريد الجامعي فقط (@' + CFG.ALLOWED_EMAIL_DOMAIN + ').');
      must(await sb.auth.signUp({email, password: f.password.value, options: {emailRedirectTo: redirectTo()}}));
      st.sentTo = email; go('auth', 'sent');
    } else if (k === 'forgot') {
      const email = f.email.value.trim(); if (!emailOk(email)) return bad('البريد الإلكتروني غير صحيح.');
      must(await sb.auth.resetPasswordForEmail(email, {redirectTo: redirectTo()}));
      st.sentTo = email; go('auth', 'sent');
    } else if (k === 'recover') {
      if (f.password.value.length < 8) return bad('كلمة المرور يجب أن تكون 8 أحرف على الأقل.');
      if (f.password.value !== f.password2.value) return bad('كلمتا المرور غير متطابقتين.');
      must(await sb.auth.updateUser({password: f.password.value}));
      st.recovering = false; history.replaceState(null, '', location.pathname);
      toast('حُفظت كلمة المرور الجديدة.'); loadProfile();
    } else if (k === 'onboard') {
      if (!f.ack.checked) return bad('يلزم الإقرار بصحة البيانات.');
      must(await sb.rpc('create_profile', {p_role: st.role, p_dept: f.dept.value, p_full_name: f.name.value, p_number: f.number.value, p_supervisor_no: null}));
      toast('تمّ إنشاء الحساب.'); loadProfile();
    } else if (k === 'today' || k === 'absent') {
      if (k === 'today' && !f.task.value.trim()) return bad('يرجى كتابة العمل الذي أنجزته.');
      if (!f.ack.checked) return bad('يلزم الإقرار قبل الحفظ.');
      const row = k === 'today'
        ? {student_id: st.me.id, day: today(), attended: true, arrive: f.arrive.value || null, depart: f.depart.value || null, task: f.task.value.trim()}
        : {student_id: st.me.id, day: today(), attended: false, arrive: null, depart: null, task: ''};
      must(await sb.from('entries').upsert(row, {onConflict: 'student_id,day'}));
      st.q1 = null; st.editToday = false; toast('حُفظ سجل اليوم.'); rerender();
    } else if (k === 'row') {
      const c = st.cur, date = f.dataset.date, old = c.map[date];
      const n = {student_id: c.sid, day: date, attended: f.att.checked, arrive: f.arrive.value || null, depart: f.depart.value || null, task: f.task.value.trim()};
      const changed = !old || old.attended !== n.attended || (old.arrive || null) !== n.arrive || (old.depart || null) !== n.depart || (old.task || '') !== n.task;
      if (changed) must(await sb.from('entries').upsert(n, {onConflict: 'student_id,day'}));
      st.editRow = null; toast(changed ? 'حُفظ التعديل ووُسم اليوم بأنه معدَّل من المرشد.' : 'لا تغييرات.'); rerender();
    } else if (k === 'note') {
      const c = st.cur;
      must(await sb.from('weeknotes').upsert({student_id: c.sid, week: f.dataset.week, text: f.text.value.trim()}, {onConflict: 'student_id,week'}));
      toast('حُفظت الملاحظة.'); rerender();
    } else if (k === 'send') {
      if (!f.ack.checked) return bad('يلزم الإقرار قبل الإرسال.');
      const c = st.cur, from = ymd(c.from), to = ymd(c.to);
      // свежие данные прямо перед отправкой
      const [en, no] = await Promise.all([
        sb.from('entries').select('*').eq('student_id', c.sid).gte('day', from).lte('day', to).order('day'),
        sb.from('weeknotes').select('*').eq('student_id', c.sid).gte('week', ymd(monday(c.from))).lte('week', to),
      ]).then(rs => rs.map(must));
      must(await sb.from('reports').upsert({student_id: c.sid, month: st.month, entries: en, notes: no, ack: true,
        dept: c.s.dept, sno: c.s.number, student_name: c.s.full_name, sup_name: st.me.full_name}, {onConflict: 'student_id,month'}));
      f.closest('.modal').remove(); toast('أُرسل التقرير إلى رئيس القسم.'); rerender();
    } else if (k === 'fwd') {
      if (!f.ack.checked) return bad('يلزم الإقرار قبل الإحالة.');
      must(await sb.from('reports').update({status: 'forwarded', head_note: f.note.value.trim() || null}).eq('id', f.dataset.id));
      toast('أُحيل التقرير إلى العمادة.'); rerender();
    } else if (k === 'hol') {
      if (!f.date.value) return;
      must(await sb.from('holidays').upsert({day: f.date.value, label: f.label.value.trim() || 'إجازة'}));
      toast('أُضيفت الإجازة.'); rerender();
    }
  } catch (e) { bad(arErr(e)); }
  finally { if (btn && document.contains(btn)) btn.disabled = false; }
});

/* ================= START ================= */
// Внутри onAuthStateChange нельзя ждать другие вызовы Supabase — откладываем через setTimeout.
sb.auth.onAuthStateChange((event, session) => {
  setTimeout(() => {
    if (event === 'PASSWORD_RECOVERY') { st.recovering = true; st.user = session?.user || null; return go('auth', 'recover'); }
    if (event === 'SIGNED_OUT' || !session) { st.me = null; st.user = null; return go('auth', st.authMode === 'sent' ? 'sent' : 'login'); }
    if (st.recovering) { st.user = session.user; return go('auth', 'recover'); }
    if (event === 'INITIAL_SESSION' || event === 'SIGNED_IN') {
      if (st.me && st.me.id === session.user.id) return;   // уже загружен
      if (location.hash.includes('access_token')) history.replaceState(null, '', location.pathname);
      loadProfile().catch(fail);
    }
  }, 0);
});
})();
