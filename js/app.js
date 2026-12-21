// ===== Bubget: a friendly budget for two =====
import * as IMP from './importer.js';
import * as ICONS from './icons.js';

const CFG = window.BUBGET_CONFIG || {};
const LOCALE = CFG.LOCALE || 'en-AU';
const CUR = CFG.CURRENCY || 'AUD';
const app = document.getElementById('app');
const sheetRoot = document.getElementById('sheet-root');

// ---------- tiny helpers ------------------------------------------------------
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const f0 = new Intl.NumberFormat(LOCALE, { style: 'currency', currency: CUR, maximumFractionDigits: 0, minimumFractionDigits: 0 });
const f2 = new Intl.NumberFormat(LOCALE, { style: 'currency', currency: CUR, maximumFractionDigits: 2, minimumFractionDigits: 2 });
const money = (n, cents = false) => { n = cents ? n : Math.round(n); return (cents ? f2 : f0).format(n || 0); }; // `|| 0` turns -0 into 0
const pad = n => String(n).padStart(2, '0');
const isoOf = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const todayISO = () => isoOf(new Date());
const thisMonth = () => todayISO().slice(0, 7);
const dim = m => { const [y, mo] = m.split('-').map(Number); return new Date(y, mo, 0).getDate(); };
const addMonths = (m, k) => { const [y, mo] = m.split('-').map(Number); const d = new Date(y, mo - 1 + k, 1); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`; };
const monthName = (m, short = false) => { const [y, mo] = m.split('-').map(Number); return new Date(y, mo - 1, 1).toLocaleDateString(LOCALE, { month: short ? 'short' : 'long', ...(m.slice(0, 4) !== thisMonth().slice(0, 4) && !short ? { year: 'numeric' } : {}) }); };
const dayLabel = iso => {
  const t = todayISO(), y = isoOf(new Date(Date.now() - 864e5));
  if (iso === t) return 'Today'; if (iso === y) return 'Yesterday';
  return new Date(iso + 'T00:00').toLocaleDateString(LOCALE, { weekday: 'short', day: 'numeric', month: 'short' });
};
const titleCase = s => s.toLowerCase().replace(/\b([a-z])/g, c => c.toUpperCase());
const nickname = t => { const d = String(t.description || '').toUpperCase(); let best = null; for (const n of S.nicknames || []) { const p = n.pattern.toUpperCase(); if (p && d.includes(p) && (!best || p.length > best.pattern.length)) best = n; } return best?.label; };
const pretty = t => nickname(t) || (t.source === 'manual' ? (t.description || '') : (titleCase(IMP.normalizeDesc(t.description)) || t.description));
const kfmt = n => Math.abs(n) >= 1000 ? '$' + (n / 1000).toFixed(n >= 10000 ? 0 : 1).replace(/\.0$/, '') + 'k' : money(n);
const sum = (arr, f = x => x) => arr.reduce((a, x) => a + f(x), 0);
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
// A category's icon: the matching line icon in its colour, or the emoji itself if there isn't one.
const ico = (emoji, color, size = 22) => { const n = ICONS.iconName(emoji); return n ? ICONS.svgIcon(n, size, color || 'currentColor') : `<span class="em">${esc(emoji || '')}</span>`; };
// Round icon-only button. label is read out by screen readers and shown on long-press.
const circ = (icon, label, attrs = '', cls = '') => `<button class="circ ${cls}" ${attrs} aria-label="${esc(label)}" title="${esc(label)}">${ICONS.svgIcon(icon, cls.includes('minus') ? 24 : 19, 'currentColor', 2.2)}</button>`;
const PALETTE = ['#22c55e', '#f97316', '#3b82f6', '#eab308', '#8b5cf6', '#ec4899', '#14b8a6', '#f43f5e', '#a855f7', '#06b6d4', '#94a3b8', '#10b981', '#64748b', '#ef4444', '#0ea5e9', '#84cc16'];

function toast(msg, action, ms = 3200) {
  const el = document.createElement('div');
  el.className = 'toast';
  el.innerHTML = `<span>${esc(msg)}</span>${action ? `<button>${esc(action.label)}</button>` : ''}`;
  if (action) el.querySelector('button').onclick = () => { action.fn(); el.remove(); };
  document.getElementById('toast-root').appendChild(el);
  setTimeout(() => el.remove(), ms);
}
const fail = e => { console.error(e); toast(e?.message || String(e), null, 5000); };

// ---------- Supabase ----------------------------------------------------------
const configured = CFG.SUPABASE_URL && !CFG.SUPABASE_URL.includes('YOUR-PROJECT');
const sb = configured ? window.supabase.createClient(CFG.SUPABASE_URL, CFG.SUPABASE_ANON_KEY, {
  auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false },
}) : null;

// ---------- state ---------------------------------------------------------------
const S = {
  user: null, me: null, partner: null, members: [], household: null,
  categories: [], rules: [], goals: [], txns: [],
  tab: 'home', month: thisMonth(),
  filter: { q: '', mode: 'all' },
  prevN: {}, prevW: {},
};
const catById = id => S.categories.find(c => c.id === id);
const childrenOf = id => S.categories.filter(c => c.parent_id === id);
const catLabel = c => c ? (c.parent_id && catById(c.parent_id) ? `${catById(c.parent_id).name} › ${c.name}` : c.name) : '';
const memberName = id => id == null ? 'Joint' : (S.members.find(m => m.user_id === id)?.display_name || 'Someone');
const kindOf = t => t.split === 'settle' ? 'settle' : (catById(t.category_id)?.kind || (t.amount < 0 ? 'spend' : 'income'));

// ---------- theme -----------------------------------------------------------------
function applyTheme() {
  const t = localStorage.getItem('bubget-theme') || 'auto';
  if (t === 'auto') document.documentElement.removeAttribute('data-theme');
  else document.documentElement.setAttribute('data-theme', t);
}
applyTheme();

// ---------- updates ----------
// An iPhone Home Screen app often just resumes instead of restarting, so it can keep running old code.
// Each time the app opens or comes back, ask the server which version is live and reload if it differs.
const APP_VERSION = '15';
async function checkForUpdate() {
  try {
    const live = (await fetch('version.txt?t=' + Date.now(), { cache: 'no-store' }).then(r => r.ok ? r.text() : '')).trim();
    if (!live || live === APP_VERSION) return;
    const tried = sessionStorage.getItem('bubget-update');
    if (tried === live) return; // already reloaded once for this version; don't loop
    sessionStorage.setItem('bubget-update', live);
    const reg = await navigator.serviceWorker?.getRegistration();
    await reg?.update().catch(() => {});
    location.reload();
  } catch { /* offline: keep going */ }
}

// ---------- boot ----------------------------------------------------------------------
async function boot() {
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).catch(() => {});
  checkForUpdate();
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') checkForUpdate(); });
  if (!configured) return renderNotConfigured();
  const { data: { session } } = await sb.auth.getSession();
  S.user = session?.user || null;
  sb.auth.onAuthStateChange((ev, sess) => {
    // Never await Supabase calls inside this callback (it can lock up), so defer.
    if (ev === 'SIGNED_OUT') { S.user = null; setTimeout(() => renderAuth(), 0); }
    else if (sess?.user && (!S.user || S.user.id !== sess.user.id)) { S.user = sess.user; setTimeout(start, 0); }
  });
  if (!session) return renderAuth();
  start();
}

let started = false;
async function start() {
  try {
    const { data: me, error } = await sb.from('members').select('*').eq('user_id', S.user.id).maybeSingle();
    if (error) throw error;
    if (!me) return renderOnboarding();
    await loadAll();
    if (!started) { started = true; subscribeLive(); }
    render();
    if (location.hash === '#import') openImport();
  } catch (e) { fail(e); renderAuth(); }
}

async function fetchAllTxns() {
  const out = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await sb.from('transactions').select('*')
      .order('date', { ascending: false }).order('created_at', { ascending: false }).range(from, from + 999);
    if (error) throw error;
    out.push(...data);
    if (data.length < 1000) break;
  }
  return out.map(t => ({ ...t, amount: +t.amount }));
}

async function loadAll() {
  const q = (p) => p.then(({ data, error }) => { if (error) throw error; return data; });
  const [members, hh, cats, rules, goals, txns, nicks, sals] = await Promise.all([
    q(sb.from('members').select('*').order('created_at')),
    q(sb.from('households').select('*').maybeSingle()),
    q(sb.from('categories').select('*').order('sort').order('name')),
    q(sb.from('rules').select('*')),
    q(sb.from('goals').select('*').order('sort').order('created_at')),
    fetchAllTxns(),
    sb.from('nicknames').select('*').then(({ data }) => data || []), // optional table
    sb.from('salaries').select('*').then(({ data }) => data || []), // optional table
  ]);
  S.members = members; S.household = hh;
  S.me = members.find(m => m.user_id === S.user.id);
  S.partner = members.find(m => m.user_id !== S.user.id) || null;
  S.categories = cats.map(c => ({ ...c, monthly_budget: +c.monthly_budget }));
  S.salaries = sals; S.nicknames = nicks; S.rules = rules; S.goals = goals.map(g => ({ ...g, target: +g.target, saved: +g.saved }));
  S.txns = txns;
}

let liveTimer;
function subscribeLive() {
  // Don't redraw while someone is typing a budget on Home (it would steal the cursor); try again shortly.
  const reload = () => { clearTimeout(liveTimer); liveTimer = setTimeout(async () => { if (document.activeElement?.matches?.('[data-budget]')) return reload(); try { await loadAll(); render(); } catch (e) { console.warn(e); } }, 700); };
  const ch = sb.channel('household-changes');
  ['transactions', 'categories', 'goals', 'rules', 'nicknames', 'salaries'].forEach(table =>
    ch.on('postgres_changes', { event: '*', schema: 'public', table, filter: `household_id=eq.${S.me.household_id}` }, reload));
  ch.subscribe();
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') reload(); });
}

// ---------- calculations ---------------------------------------------------------------
function paceFor(month) {
  const cur = thisMonth();
  if (month < cur) return 1;
  if (month > cur) return 0;
  return new Date().getDate() / dim(month);
}
function statusOf(spent, budget, pace) {
  if (budget <= 0) return 'none';
  const r = spent / budget;
  if (r > 1.0001) return 'bad';
  if (r > pace + 0.08 && r > 0.2) return 'warn';
  return 'good';
}
// Bills paid from a personal account (categories with paid_outside). The bank file never shows them,
// so one tap a month adds them all at their budget amount. Each gets the key outside:<month>:<category>.
const outsideCats = () => S.categories.filter(c => c.paid_outside && c.kind === 'spend' && c.monthly_budget > 0);
const outsideKey = month => `outside:${month}:`;
const outsidePaid = month => S.txns.filter(t => (t.import_hash || '').startsWith(outsideKey(month)));
async function markOutsidePaid(month) {
  const date = month === thisMonth() ? todayISO() : `${month}-01`;
  const rows = outsideCats().map(c => ({ household_id: S.me.household_id, date, amount: -c.monthly_budget, description: `${c.name} (paid from personal account)`,
    category_id: c.id, split: 'half', source: 'manual', import_hash: outsideKey(month) + c.id }));
  try {
    await sb.from('transactions').upsert(rows, { onConflict: 'household_id,import_hash', ignoreDuplicates: true }).throwOnError();
    await loadAll(); render(); confetti(); toast('Marked as paid ✅');
  } catch (err) { fail(err); }
}
async function undoOutsidePaid(month) {
  try {
    await sb.from('transactions').delete().eq('household_id', S.me.household_id).like('import_hash', outsideKey(month) + '%').throwOnError();
    await loadAll(); render(); toast('Undone');
  } catch (err) { fail(err); }
}

// ---------- salaries: what's left for each of you after your half of the bills ----------
const FREQ = { week: 52 / 12, fortnight: 26 / 12, month: 1 };
const salaryOf = name => { const r = (S.salaries || []).find(x => x.person.toLowerCase() === name.toLowerCase()); return r ? { ...r, monthly: +r.amount * (FREQ[r.freq] || 1) } : null; };
// Personal spending is each person's own money, so it isn't part of the shared bills.
const isPersonalCat = c => /^personal$/i.test(c.name) || (c.parent_id && /^personal$/i.test(catById(c.parent_id)?.name || ''));
const personalSpent = (name, month) => -sum(S.txns.filter(t => t.personal_of && t.personal_of.toLowerCase() === name.toLowerCase() && t.date.startsWith(month)), t => t.amount);
function leftForYouCard(M) {
  const { people } = putInByPerson(M);
  const personal = sum(S.categories.filter(c => c.kind === 'spend' && isPersonalCat(c)), c => c.monthly_budget);
  const share = Math.max(0, M.budget - personal) / 2;
  const row = (n, i) => {
    const sal = salaryOf(n), own = personalSpent(n, S.month);
    const left = sal ? sal.monthly - share - own : null;
    return `<div class="lfy-row"><span class="av" style="background:${i ? 'var(--accent2)' : 'var(--accent)'}">${esc(n[0] || '?')}</span><span class="lfy-n">${esc(n)}</span>
      ${sal ? `<span class="lfy-f ellip">${money(sal.monthly)} − ${money(share)}${own ? ` − ${money(own)} own` : ''}</span><b class="num ${left >= 0 ? 'c-good' : 'c-bad'}">${left >= 0 ? money(left) : '−' + money(-left)}</b>`
        : `<span class="lfy-f"></span><button class="link" data-act="salaries">Add salary</button>`}</div>`;
  };
  return `<div class="card lfy"><h2 class="cat-head"><span>Left for you</span>${circ('pencil', 'Edit salaries', 'data-act="salaries"', 'sm')}</h2>
    ${people.map(row).join('')}
    <div class="small muted" style="margin-top:4px">Salary − half of the ${money(M.budget - personal)} bills (Personal left out) − your own spending.</div></div>`;
}
function openSalaries() {
  const { people } = putInByPerson(monthSummary(S.month));
  const sheet = openSheet(`<h3>Salaries</h3><p class="small muted">Take-home pay, after tax. Only the two of you can see this.</p>
    ${people.map((n, i) => { const r = salaryOf(n) || { amount: '', freq: 'month' }; return `<label>${esc(n)}</label>
      <input id="sal-${i}" inputmode="decimal" placeholder="$0" value="${r.amount ? +r.amount : ''}">
      ${seg('freq' + i, [['week', 'Weekly'], ['fortnight', 'Fortnightly'], ['month', 'Monthly']], r.freq)}`; }).join('')}
    <div class="btn-row"><button class="btn" id="sal-save">Save</button></div>`);
  const freq = people.map(n => salaryOf(n)?.freq || 'month');
  people.forEach((n, i) => bindSeg(sheet, 'freq' + i, v => { freq[i] = v; }));
  sheet.querySelector('#sal-save').onclick = async e => {
    e.target.disabled = true;
    const rows = people.map((n, i) => ({ household_id: S.me.household_id, person: n, amount: Math.abs(IMP.parseAmount(sheet.querySelector('#sal-' + i).value) || 0), freq: freq[i], updated_at: new Date().toISOString() }));
    try { await sb.from('salaries').upsert(rows, { onConflict: 'household_id,person' }).throwOnError(); await loadAll(); closeSheet(); render(); toast('Saved ✅'); }
    catch (err) { e.target.disabled = false; fail(err); }
  };
}

// Money each person put in this month = money coming in from an account with a name
// (Settings > Names for bank accounts), plus "money in" entries where a person is marked as the payer.
function putInByPerson(M) {
  const putIn = {};
  for (const t of M.tx) {
    if (t.amount <= 0 || t.split === 'settle') continue;
    const who = nickname(t) || (t.paid_by ? memberName(t.paid_by) : null);
    if (who) putIn[who] = (putIn[who] || 0) + t.amount;
  }
  const people = [S.me.display_name, S.partner?.display_name].filter(Boolean);
  for (const n of new Set((S.nicknames || []).map(n => n.label))) if (!people.some(p => p.toLowerCase() === n.toLowerCase()) && people.length < 2) people.push(n);
  if (people.length < 2) people.push('Mands');
  const got = name => sum(Object.entries(putIn).filter(([k]) => k.toLowerCase() === name.toLowerCase()), ([, v]) => v);
  return { people, got };
}

function monthSummary(month) {
  // Personal entries (personal_of set) never count toward the shared budget.
  const tx = S.txns.filter(t => t.date.startsWith(month) && !t.personal_of);
  const spendCats = S.categories.filter(c => c.kind === 'spend');
  const pace = paceFor(month);
  const cats = spendCats.map(c => {
    const spent = -sum(tx.filter(t => t.category_id === c.id && t.split !== 'settle'), t => t.amount);
    return { ...c, spent, left: c.monthly_budget - spent, status: statusOf(spent, c.monthly_budget, pace) };
  });
  // Groups: top-level categories with their subcategories rolled up.
  const groups = cats.filter(c => !c.parent_id || !cats.some(p => p.id === c.parent_id)).map(top => {
    const children = cats.filter(c => c.parent_id === top.id);
    const budget = top.monthly_budget + sum(children, c => c.monthly_budget);
    const spent = top.spent + sum(children, c => c.spent);
    return { ...top, children, monthly_budget: budget, spent, left: budget - spent, status: statusOf(spent, budget, pace) };
  });
  const unsortedTx = tx.filter(t => !t.category_id && t.split !== 'settle');
  const unsortedSpent = -sum(unsortedTx.filter(t => t.amount < 0), t => t.amount);
  const budget = sum(spendCats, c => c.monthly_budget);
  const spent = sum(cats, c => c.spent) + unsortedSpent;
  // Money in = income, plus money each of you puts in from a named account (Settings > Names for bank accounts).
  const income = sum(tx.filter(t => t.split !== 'settle' && (kindOf(t) === 'income' || (t.amount > 0 && nickname(t)))), t => t.amount);
  const byPerson = {};
  for (const t of tx) if (t.amount < 0 && kindOf(t) === 'spend') byPerson[t.paid_by ?? 'joint'] = (byPerson[t.paid_by ?? 'joint'] || 0) - t.amount;
  return { tx, cats, groups, unsortedTx, unsortedSpent, budget, spent, income, pace, byPerson, status: statusOf(spent, budget, pace) };
}
// Positive => partner owes me.
function balance() {
  if (!S.partner) return 0;
  const owed = { [S.me.user_id]: 0, [S.partner.user_id]: 0 };
  for (const t of S.txns) {
    if (!t.paid_by || !(t.paid_by in owed)) continue;
    if (t.amount >= 0 && t.split !== 'settle') continue;
    const a = Math.abs(t.amount);
    const share = t.split === 'half' ? a / 2 : (t.split === 'other' || t.split === 'settle') ? a : 0;
    owed[t.paid_by] += share;
  }
  return Math.round((owed[S.me.user_id] - owed[S.partner.user_id]) * 100) / 100;
}

// ---------- animation helpers ------------------------------------------------------------
const bar = (key, pct, cls = '', style = '') => `<i class="${cls}" data-w="${clamp(pct, 0, 100).toFixed(1)}" data-wkey="${key}" style="width:${S.prevW[key] ?? 0}%;${style}"></i>`;
const count = (key, value, fmt = 'money') => `<span class="num" data-count="${value}" data-key="${key}" data-fmt="${fmt}">${fmtCount(S.prevN[key] ?? 0, fmt)}</span>`;
function fmtCount(v, fmt) {
  if (fmt === 'abs') return money(Math.abs(v));
  if (fmt === 'cents') return money(v, true);
  if (fmt === 'int') return String(Math.round(v));
  return money(v);
}
function animate(root) {
  requestAnimationFrame(() => requestAnimationFrame(() => {
    root.querySelectorAll('[data-w]').forEach(el => { el.style.width = el.dataset.w + '%'; S.prevW[el.dataset.wkey] = +el.dataset.w; });
    root.querySelectorAll('[data-h]').forEach(el => { el.style.height = el.dataset.h + '%'; });
    root.querySelectorAll('[data-ring]').forEach(el => { el.style.strokeDashoffset = el.dataset.ring; });
  }));
  root.querySelectorAll('[data-count]').forEach(el => {
    const to = +el.dataset.count, key = el.dataset.key, fmt = el.dataset.fmt;
    const from = S.prevN[key] ?? 0; S.prevN[key] = to;
    if (from === to || matchMedia('(prefers-reduced-motion: reduce)').matches) { el.textContent = fmtCount(to, fmt); return; }
    const t0 = performance.now(), dur = 900;
    const step = now => {
      const p = Math.min(1, (now - t0) / dur), e = 1 - Math.pow(1 - p, 3);
      el.textContent = fmtCount(from + (to - from) * e, fmt);
      if (p < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  });
}

// ---------- confetti -------------------------------------------------------------------------
function confetti(n = 140) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const c = document.getElementById('confetti'), ctx = c.getContext('2d');
  const W = c.width = innerWidth * devicePixelRatio, Hh = c.height = innerHeight * devicePixelRatio;
  const cols = ['#7c5cff', '#f472b6', '#22c55e', '#f59e0b', '#06b6d4', '#ffffff'];
  const ps = Array.from({ length: n }, () => ({
    x: W / 2 + (Math.random() - .5) * W * .3, y: Hh * .55, vx: (Math.random() - .5) * 18 * devicePixelRatio,
    vy: (-Math.random() * 22 - 10) * devicePixelRatio, r: (4 + Math.random() * 5) * devicePixelRatio,
    a: Math.random() * 6, va: (Math.random() - .5) * .3, col: cols[(Math.random() * cols.length) | 0],
  }));
  const t0 = performance.now();
  (function frame(now) {
    ctx.clearRect(0, 0, W, Hh);
    for (const p of ps) {
      p.vy += .55 * devicePixelRatio; p.vx *= .99; p.x += p.vx; p.y += p.vy; p.a += p.va;
      ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.a); ctx.fillStyle = p.col;
      ctx.fillRect(-p.r, -p.r / 2, p.r * 2, p.r); ctx.restore();
    }
    if (now - t0 < 2600) requestAnimationFrame(frame); else ctx.clearRect(0, 0, W, Hh);
  })(t0);
  navigator.vibrate?.(30);
}

// ---------- sheets ------------------------------------------------------------------------------
function openSheet(html, mount) {
  sheetRoot.innerHTML = `<div class="backdrop"></div><div class="sheet" role="dialog"><div class="grab"></div><button class="sheet-x" aria-label="Close">✕</button>${html}</div>`;
  const sheet = sheetRoot.querySelector('.sheet');
  sheetRoot.querySelector('.backdrop').onclick = closeSheet;
  sheet.querySelector('.sheet-x').onclick = closeSheet;
  mount?.(sheet);
  animate(sheet);
  return sheet;
}
function closeSheet() {
  const s = sheetRoot.querySelector('.sheet'), b = sheetRoot.querySelector('.backdrop');
  if (!s) return;
  s.classList.add('closing'); b.classList.add('closing');
  setTimeout(() => { sheetRoot.innerHTML = ''; }, 220);
}
const seg = (name, options, value) => `<div class="seg" data-seg="${name}">${options.map(([v, l]) => `<button type="button" data-v="${esc(v)}" class="${String(v) === String(value) ? 'on' : ''}">${esc(l)}</button>`).join('')}</div>`;
function bindSeg(root, name, onChange) {
  const el = root.querySelector(`[data-seg="${name}"]`);
  if (!el) return;
  el.addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    el.querySelectorAll('button').forEach(x => x.classList.toggle('on', x === b));
    onChange(b.dataset.v);
  });
}
const payerOptions = () => [['', 'Joint'], [S.me.user_id, S.me.display_name], ...(S.partner ? [[S.partner.user_id, S.partner.display_name]] : [])];
const splitOptions = (payer) => {
  const other = payer === S.me.user_id ? (S.partner?.display_name || 'partner') : S.me.display_name;
  return [['half', 'Shared 50/50'], ['payer', 'Just theirs'], ['other', `For ${other}`]];
};
const pick = (c, selected) => `<button type="button" class="cat-pick ${c.id === selected ? 'on' : ''}" data-cat="${c.id}">
      <span class="e" style="background:${esc(c.color || '#94a3b8')}22">${ico(c.emoji, c.color, 20)}</span><span>${esc(c.name)}</span></button>`;
const catGrid = (selected, kinds = ['spend', 'income', 'ignore']) => {
  const tops = S.categories.filter(c => kinds.includes(c.kind) && !(c.parent_id && catById(c.parent_id)));
  const singles = tops.filter(c => !childrenOf(c.id).length);
  const groups = tops.filter(c => childrenOf(c.id).length);
  return `<div class="cat-wrap"><div class="cat-grid">${singles.map(c => pick(c, selected)).join('')}</div>
    ${groups.map(g => `<div class="cat-group"><div class="cat-group-h">${ico(g.emoji, g.color, 16)} ${esc(g.name)}</div>
      <div class="cat-grid">${childrenOf(g.id).map(c => pick(c, selected)).join('')}${pick({ ...g, emoji: '…', name: 'Other ' + g.name }, selected)}</div></div>`).join('')}</div>`;
};

// =====================================================================================
// Screens
// =====================================================================================
function renderNotConfigured() {
  app.innerHTML = `<div class="auth"><div class="bubble-logo">$</div><h1>Almost there</h1>
  <p>Bubget isn't connected to your database yet. Open <b>config.js</b> and paste in your Supabase URL and anon key (setup step 3).</p></div>`;
}

function renderAuth(mode = 'signin', msg = '') {
  app.innerHTML = `<div class="auth">
    <div class="bubble-logo">$</div>
    <h1>${mode === 'signin' ? 'Welcome back' : 'Create your login'}</h1>
    <p>${mode === 'signin' ? 'Our money, in one happy place.' : 'Each of you makes your own login once.'}</p>
    <form id="auth-form">
      <input type="email" name="email" placeholder="Email" autocomplete="email" required>
      <input type="password" name="password" placeholder="Password (8+ characters)" minlength="8" autocomplete="${mode === 'signin' ? 'current-password' : 'new-password'}" required>
      <div class="err">${esc(msg)}</div>
      <button class="btn" type="submit">${mode === 'signin' ? 'Sign in' : 'Create login'}</button>
      <button class="btn ghost" type="button" id="swap">${mode === 'signin' ? 'First time? Create a login' : 'I already have a login'}</button>
    </form></div>`;
  app.querySelector('#swap').onclick = () => renderAuth(mode === 'signin' ? 'signup' : 'signin');
  app.querySelector('#auth-form').onsubmit = async e => {
    e.preventDefault();
    const f = new FormData(e.target), btn = e.target.querySelector('[type=submit]');
    const email = f.get('email').trim(), password = f.get('password');
    btn.disabled = true;
    try {
      if (mode === 'signin') {
        const { error } = await sb.auth.signInWithPassword({ email, password });
        if (error) throw error;
      } else {
        const { data, error } = await sb.auth.signUp({ email, password });
        if (error) throw error;
        if (!data.session) return renderAuth('signin', 'Check your email to confirm, then sign in here.');
      }
    } catch (err) {
      const m = /invalid login/i.test(err.message) ? 'That email or password didn\'t match.' : /signups not allowed/i.test(err.message) ? 'New logins are switched off for this budget.' : err.message;
      e.target.querySelector('.err').textContent = m; btn.disabled = false;
    }
  };
}

function renderOnboarding() {
  app.innerHTML = `<div class="auth">
    <div class="big-emoji">👋</div>
    <h1>Hi! What should we call you?</h1>
    <p>This is how your partner will see you in the app.</p>
    <input id="ob-name" placeholder="Your first name" autocomplete="given-name">
    <div class="err" id="ob-err"></div>
    <div class="section-title">Then pick one</div>
    <button class="btn" id="ob-new">✨ Start our budget</button>
    <div style="height:10px"></div>
    <div class="card"><h2>Joining your partner?</h2>
      <p class="small muted" style="margin:0 0 10px">Ask them for the 6-letter code in their Settings.</p>
      <input id="ob-code" placeholder="Code, e.g. 7F3A2C" autocapitalize="characters" style="text-transform:uppercase">
      <div style="height:10px"></div><button class="btn secondary" id="ob-join">Join budget</button></div>
    <button class="btn ghost" id="ob-out">Sign out</button></div>`;
  const name = () => { const n = app.querySelector('#ob-name').value.trim(); if (!n) app.querySelector('#ob-err').textContent = 'Pop your name in first 🙂'; return n; };
  app.querySelector('#ob-new').onclick = async () => {
    const n = name(); if (!n) return;
    const { error } = await sb.rpc('create_household', { p_display_name: n });
    if (error) return (app.querySelector('#ob-err').textContent = error.message);
    confetti(); start();
  };
  app.querySelector('#ob-join').onclick = async () => {
    const n = name(); if (!n) return;
    const { error } = await sb.rpc('join_household', { p_code: app.querySelector('#ob-code').value, p_display_name: n });
    if (error) return (app.querySelector('#ob-err').textContent = error.message);
    confetti(); start();
  };
  app.querySelector('#ob-out').onclick = () => sb.auth.signOut();
}

// ---------- main shell ------------------------------------------------------------------------
const TABS = [['home', 'house', 'Home'], ['spending', 'receipt', 'Spending'], ['goals', 'target', 'Goals'], ['charts', 'chart-column', 'Charts']];
function render() {
  if (!S.me) return;
  const body = { home: homeHTML, spending: spendingHTML, goals: goalsHTML, charts: chartsHTML }[S.tab]();
  app.innerHTML = `<div class="screen">${body}</div>
    ${S.editBudgets && S.tab === 'home' ? '' : `<button class="fab" data-act="add" aria-label="Add spending">+</button>`}
    <nav class="nav"><div class="nav-inner">${TABS.map(([k, ic, l]) =>
      `<button data-act="tab" data-tab="${k}" class="${S.tab === k ? 'on' : ''}"><span class="ic">${ICONS.svgIcon(ic, 24)}</span>${l}</button>`).join('')}</div></nav>`;
  animate(app);
}

const monthSwitch = () => `<div class="month-switch">
  <button data-act="month" data-d="-1" aria-label="Previous month">‹</button>
  <h1>${esc(monthName(S.month))}</h1>
  <button data-act="month" data-d="1" aria-label="Next month" ${S.month >= thisMonth() ? 'style="visibility:hidden"' : ''}>›</button></div>`;
const avatar = m => `<div class="avatar" style="background:${esc(m?.color || '#7c5cff')}">${esc((m?.display_name || '?')[0].toUpperCase())}</div>`;

function homeHTML() {
  const M = monthSummary(S.month);
  const cur = S.month === thisMonth();
  const daysLeft = cur ? dim(S.month) - new Date().getDate() + 1 : 0;
  const left = M.budget - M.spent;
  const st = M.budget > 0 ? M.status : 'none';
  const pill = { good: '👍 You\'re on track', warn: '👀 Spending a bit fast', bad: '😬 Over budget', none: '👋 Set some budgets to start' }[st];
  const pctUsed = M.budget > 0 ? M.spent / M.budget * 100 : 0;
  const bal = balance();
  const unsorted = M.unsortedTx.length;
  const cats = M.groups.filter(c => c.monthly_budget > 0 || c.spent !== 0).sort((a, b) => (a.sort - b.sort) || a.name.localeCompare(b.name));
  const catRow = (c, child = false) => `
      <button class="cat-row ${child ? 'child' : ''}" data-act="${c.children?.length ? 'toggle-group' : 'cat'}" data-id="${c.id}">
        <div class="emoji" style="background:${esc(c.color)}22">${ico(c.emoji, c.color, child ? 18 : 22)}</div>
        <div class="grow"><div class="row"><span class="name grow ellip">${esc(c.name)}${c.children?.length ? ` <span class="chev-sm">${S.open?.has(c.id) ? '▾' : '▸'}</span>` : ''}</span>
          <span class="amt ${c.left < 0 && c.monthly_budget > 0 ? 'c-bad' : ''}">${c.monthly_budget > 0 ? (c.left >= 0 ? `${money(c.left)} left` : `${money(-c.left)} over`) : money(c.spent)}
          <small>${money(c.spent)}${c.monthly_budget > 0 ? ` of ${money(c.monthly_budget)}` : ' spent'}</small></span></div>
          <div class="track">${bar('c-' + c.id, c.monthly_budget > 0 ? c.spent / c.monthly_budget * 100 : (c.spent > 0 ? 100 : 0), 'b-' + c.status)}</div></div>
      </button>`;

  return `
  <div class="topbar">${monthSwitch()}<button data-act="settings" aria-label="Settings">${avatar(S.me)}</button></div>
  <div class="hero ${st}">
    <div class="pill">${pill}</div>
    <div class="big">${left >= 0 ? count('h-left', left) : count('h-left', left, 'abs')}</div>
    <div class="sub">${left >= 0 ? 'left to spend' : 'over the budget'} · ${money(M.spent)} of ${money(M.budget)}</div>
    <div class="bar">${bar('h-bar', pctUsed)}${cur ? `<div class="today" style="left:calc(${(M.pace * 100).toFixed(1)}% - 1px)"></div>` : ''}</div>
    <div class="foot"><span>${cur ? `${daysLeft} day${daysLeft === 1 ? '' : 's'} to go` : 'Month finished'}</span>
      <span>${cur && left > 0 ? `${money(left / daysLeft)} a day is fine` : `${Math.round(pctUsed)}% used`}</span></div>
  </div>
  ${unsorted ? `<button class="nudge" data-act="unsorted"><span style="font-size:24px">🧐</span><span>${unsorted} need${unsorted === 1 ? 's' : ''} a category</span><span class="go">Sort ›</span></button>` : ''}
  ${(() => {
    // Two small tiles: money in, and the bills paid from personal accounts.
    const { people, got } = putInByPerson(M);
    const oc = outsideCats(), paid = outsidePaid(S.month), total = sum(oc, c => c.monthly_budget);
    const when = paid.length ? new Date(paid[0].date + 'T00:00').toLocaleDateString(LOCALE, { day: 'numeric', month: 'short' }) : '';
    return `<div class="tiles">
      <div class="tile2"><div class="t-l">Money in</div><div class="t-v c-good">${count('h-in', M.income)}</div>
        <div class="t-s ellip">${people.map(n => `${esc(n)} ${money(got(n))}`).join(' · ')}</div></div>
      ${oc.length ? `<div class="tile2"><button class="t-hit" data-act="toggle-outside" aria-label="Show bills paid outside"></button><div class="t-l">Paid outside ${S.showOutside ? '▾' : '▸'}</div><div class="t-v">${money(total)}</div>
        <div class="t-s t-row"><span class="${paid.length ? 'c-good' : ''}">${paid.length ? `✓ Paid ${esc(when)}` : `${oc.length} bills`}</span>${paid.length ? circ('rotate-ccw', 'Undo', 'data-act="outside-undo"', 'sm') : circ('check', 'Mark all as paid', 'data-act="outside-paid"', 'sm')}</div></div>` : ''}
    </div>
    ${oc.length && S.showOutside ? `<div class="card fold-body">${oc.map(c => `<div class="o-row"><span class="tile" style="background:${esc(c.color)}22">${ico(c.emoji, c.color, 16)}</span><span class="grow">${esc(c.name)}</span><span class="num">${money(c.monthly_budget)}</span></div>`).join('')}</div>` : ''}`;
  })()}
  ${leftForYouCard(M)}
  ${S.editBudgets ? budgetEditor() : `<div class="card fold ${S.catsOpen ? 'open' : ''}">
    <div class="fold-h"><button class="fold-hit" data-act="toggle-cats">${ICONS.svgIcon('layout-grid', 18, 'var(--accent)')}<span class="grow">Categories</span>
      <b class="num ${left < 0 ? 'c-bad' : ''}">${left >= 0 ? money(left) + ' left' : money(-left) + ' over'}</b><span class="chev-sm">${S.catsOpen ? '▾' : '▸'}</span></button>
      ${S.catsOpen ? circ('pencil', 'Edit budgets', 'data-act="edit-budgets"', 'sm') : ''}</div>
    ${S.catsOpen ? `${cats.map(c => catRow(c) + (c.children.length && S.open?.has(c.id) ? `<div class="sub">${c.children.map(k => catRow(k, true)).join('')}
        <button class="see-all" data-act="cat" data-id="${c.id}">See all ${esc(c.name)} spending ›</button></div>` : '')).join('') || `<div class="empty">No spending yet this month 🌱</div>`}
    ${M.unsortedSpent > 0 ? `<button class="cat-row" data-act="unsorted"><div class="emoji" style="background:var(--warn-soft)">${ico('❓', 'var(--warn)')}</div><div class="grow"><div class="row"><span class="name grow">Not sorted yet</span><span class="amt">${money(M.unsortedSpent)}</span></div></div></button>` : ''}` : ''}
  </div>`}
  <div class="card fold ${S.whoOpen ? 'open' : ''}"><div class="fold-h"><button class="fold-hit" data-act="toggle-who">${ICONS.svgIcon('handshake', 18, 'var(--accent)')}<span class="grow">Who paid what</span>
    <span class="small muted">${S.partner ? (Math.abs(bal) < 0.5 ? 'All square' : bal > 0 ? `${esc(S.partner.display_name)} owes you ${money(bal, true)}` : `You owe ${money(-bal, true)}`) : ''}</span><span class="chev-sm">${S.whoOpen ? '▾' : '▸'}</span></button></div>
    ${S.whoOpen ? `<div class="people">
      ${[S.me, S.partner].filter(Boolean).map(m => `<div class="person"><div class="small muted">${esc(m.display_name)}</div><div class="value num">${money(M.byPerson[m.user_id] || 0)}</div></div>`).join('')}
      <div class="person"><div class="small muted">Joint</div><div class="value num">${money(M.byPerson.joint || 0)}</div></div>
    </div>
    ${S.partner ? `<div class="owe">${Math.abs(bal) < 0.5 ? '<span>🤝 You\'re all square</span>' :
      `<span class="grow">${bal > 0 ? `💸 <b>${esc(S.partner.display_name)}</b> owes you <b class="num">${money(bal, true)}</b>` : `💸 You owe <b>${esc(S.partner.display_name)}</b> <b class="num">${money(-bal, true)}</b>`}</span>
       <button class="btn small secondary" data-act="settle">Settle up</button>`}</div>` :
      `<div class="owe muted small">Invite your partner from Settings to split costs.</div>`}` : ''}
  </div>`;
}

function spendingHTML() {
  const { q, mode } = S.filter;
  const modeCat = mode.startsWith('cat:') ? catById(mode.slice(4)) : null;
  const who = S.filter.who || '';
  const handN = monthTx().filter(isHandAdded).length;
  const chips = [['all', 'All'], ['hand', `Added by hand · ${handN}`, 'hand'], ['unsorted', 'To sort', 'circle-help'], ['in', 'In', 'arrow-down-left'], ['joint', 'Joint'], ['mine', S.me.display_name], ...(S.partner ? [['theirs', S.partner.display_name]] : [])];
  if (modeCat) chips.splice(1, 0, [mode, modeCat.name, ICONS.iconName(modeCat.emoji)]);
  return `
  <div class="topbar">${monthSwitch()}${circ('upload', 'Import a bank file', 'data-act="import"')}</div>
  <div class="seg who-tabs">${[['', 'Shared'], ...putInByPerson(monthSummary(S.month)).people.map(n => [n, n + (/s$/i.test(n) ? "'" : "'s")])].map(([k, l]) => `<button type="button" data-act="who" data-who="${esc(k)}" class="${k === who ? 'on' : ''}">${esc(l)}</button>`).join('')}</div>
  <input class="search" type="search" placeholder="🔍 Search" value="${esc(q)}" data-act="search">
  <div class="chips">${chips.map(([k, l, ic]) => `<button class="chip ${mode === k ? 'on' : ''}" data-act="filter" data-mode="${esc(k)}">${ic ? ICONS.svgIcon(ic, 15) : ''}${esc(l)}</button>`).join('')}</div>
  <div id="tx-list">${txListHTML()}</div>`;
}

// Entries typed in by hand (not from a bank file, not the monthly "paid outside" tick, not a settle-up).
const isHandAdded = t => t.source === 'manual' && !(t.import_hash || '').startsWith('outside:') && t.split !== 'settle';
const monthTx = () => { const who = (S.filter.who || '').toLowerCase(); return S.txns.filter(t => t.date.startsWith(S.month) && (who ? (t.personal_of || '').toLowerCase() === who : !t.personal_of)); };
function txListHTML() {
  const { q, mode } = S.filter;
  let tx = monthTx();
  if (mode === 'hand') tx = tx.filter(isHandAdded);
  if (mode === 'unsorted') tx = tx.filter(t => !t.category_id && t.split !== 'settle');
  else if (mode === 'in') tx = tx.filter(t => t.amount > 0);
  else if (mode === 'mine') tx = tx.filter(t => t.paid_by === S.me.user_id);
  else if (mode === 'theirs') tx = tx.filter(t => S.partner && t.paid_by === S.partner.user_id);
  else if (mode === 'joint') tx = tx.filter(t => !t.paid_by);
  else if (mode.startsWith('cat:')) { const ids = [mode.slice(4), ...childrenOf(mode.slice(4)).map(c => c.id)]; tx = tx.filter(t => ids.includes(t.category_id)); }
  if (q) { const ql = q.toLowerCase(); tx = tx.filter(t => (t.description + ' ' + t.note + ' ' + (catById(t.category_id)?.name || '')).toLowerCase().includes(ql) || String(Math.abs(t.amount)).includes(ql)); }
  const groups = new Map();
  for (const t of tx) { if (!groups.has(t.date)) groups.set(t.date, []); groups.get(t.date).push(t); }
  let i = 0;
  return `${tx.length ? '' : `<div class="empty"><div class="big-emoji">${mode === 'unsorted' ? '🎉' : '🫙'}</div>${mode === 'unsorted' ? 'All sorted. Nice work!' : 'Nothing here yet.<br>Tap <b>+</b> to add, or import your bank file.'}</div>`}
  ${[...groups].map(([d, list]) => {
    const net = sum(list.filter(t => kindOf(t) === 'spend'), t => t.amount);
    return `<div class="day-head"><span>${esc(dayLabel(d))}</span><span class="num">${net ? money(-net, true) : ''}</span></div>` +
      list.map(t => txRow(t, i++)).join('');
  }).join('')}`;
}

function txRow(t, i) {
  const c = catById(t.category_id);
  const settle = t.split === 'settle';
  const who = memberName(t.paid_by);
  const splitTag = t.personal_of ? (t.private ? '🔒 Personal' : 'Personal') : settle ? 'Settle up' : (t.paid_by && t.amount < 0 ? ({ half: '50/50', payer: 'Just theirs', other: 'For partner' }[t.split]) : '');
  return `<button class="tx ${!c && !settle ? 'unsorted' : ''}" data-act="edit" data-id="${t.id}" style="animation-delay:${Math.min(i, 15) * 25}ms">
    <div class="emoji" style="background:${esc(c?.color || '#94a3b8')}22">${settle ? ico('🤝', 'var(--accent)') : ico(c?.emoji || '❓', c?.color || 'var(--warn)')}</div>
    <div class="grow"><div class="desc ellip">${esc(pretty(t) || c?.name || 'Spending')}</div>
      <div class="meta ellip">${esc(catLabel(c) || (settle ? 'Paying back' : 'Tap to choose a category'))} · ${esc(who)}${splitTag ? ` <span class="tag">${esc(splitTag)}</span>` : ''}</div></div>
    <div class="amt num ${t.amount > 0 ? 'in' : ''}">${t.amount > 0 ? '+' : ''}${money(Math.abs(t.amount), true)}</div></button>`;
}

function goalsHTML() {
  const totalSaved = sum(S.goals, g => g.saved), totalTarget = sum(S.goals, g => g.target);
  return `<div class="topbar"><h1>Our goals</h1><button class="btn small secondary" data-act="goal-new">＋ New</button></div>
  ${S.goals.length ? `<div class="stat-row"><div class="stat"><div class="label">Saved together</div><div class="value c-good">${count('g-total', totalSaved)}</div></div>
    <div class="stat"><div class="label">Still to go</div><div class="value">${count('g-left', Math.max(0, totalTarget - totalSaved))}</div></div></div>` : ''}
  <svg width="0" height="0" style="position:absolute"><defs><linearGradient id="g1" x1="0" x2="1"><stop offset="0" stop-color="#7c5cff"/><stop offset="1" stop-color="#f472b6"/></linearGradient></defs></svg>
  ${S.goals.map(g => {
    const p = clamp(g.saved / g.target, 0, 1), C = 2 * Math.PI * 40;
    const done = g.saved >= g.target;
    let sub = done ? '🎉 You did it!' : `${money(g.target - g.saved)} to go`;
    if (!done && g.deadline) {
      const now = new Date(), dl = new Date(g.deadline + 'T00:00');
      const months = Math.max(1, (dl.getFullYear() - now.getFullYear()) * 12 + dl.getMonth() - now.getMonth());
      sub += ` · ${money((g.target - g.saved) / months)}/month to hit ${dl.toLocaleDateString(LOCALE, { month: 'short', year: 'numeric' })}`;
    }
    return `<div class="card goal-card"><div class="goal ${done ? 'done' : ''}">
      <div class="ring"><svg width="92" height="92" viewBox="0 0 92 92"><circle class="bgc" cx="46" cy="46" r="40"/>
        <circle class="fg" cx="46" cy="46" r="40" stroke-dasharray="${C}" style="stroke-dashoffset:${C}" data-ring="${C * (1 - p)}"/></svg>
        <div class="mid">${ico(g.emoji, 'var(--accent)', 30)}</div></div>
      <button class="grow" style="text-align:left" data-act="goal-edit" data-id="${g.id}">
        <div class="gname">${esc(g.name)}</div>
        <div class="gamt">${count('g-' + g.id, g.saved)} <span class="small muted">of ${money(g.target)} · ${Math.round(p * 100)}%</span></div>
        <div class="gsub">${esc(sub)}</div></button></div>
      <div class="quick-add">${[20, 50, 100].map(v => `<button class="btn small secondary" data-act="goal-add" data-id="${g.id}" data-v="${v}">+${money(v)}</button>`).join('')}
        <button class="btn small" data-act="goal-add" data-id="${g.id}">Other…</button></div></div>`;
  }).join('') || `<div class="empty"><div class="big-emoji">🎯</div>No goals yet. Start one: a holiday, an emergency fund, baby stuff…</div>`}`;
}

function chartsHTML() {
  const M = monthSummary(S.month);
  const rows = M.groups.filter(c => c.monthly_budget > 0 || c.spent > 0);
  const scale = Math.max(1, ...rows.map(c => Math.max(c.monthly_budget, c.spent)));
  // donut
  const parts = M.groups.filter(c => c.spent > 0).sort((a, b) => b.spent - a.spent);
  if (M.unsortedSpent > 0) parts.push({ id: 'unsorted', name: 'Not sorted', emoji: '❓', color: '#94a3b8', spent: M.unsortedSpent });
  const top = parts.slice(0, 6);
  const rest = sum(parts.slice(6), c => c.spent);
  if (rest > 0) top.push({ id: 'rest', name: 'Other bits', emoji: '…', color: '#cbd5e1', spent: rest });
  const total = sum(top, c => c.spent);
  // trend
  const months = Array.from({ length: 6 }, (_, k) => addMonths(S.month, k - 5));
  const totals = months.map(m => { const s = monthSummary(m); return { m, spent: s.spent, income: s.income, status: s.budget > 0 ? s.status : 'good' }; });
  const totalBudget = M.budget;
  const tmax = Math.max(1, totalBudget, ...totals.map(t => Math.max(t.spent, t.income)));

  return `<div class="topbar">${monthSwitch()}</div>
  <div class="card"><h2>Where the money went</h2>
    ${total > 0 ? `<div class="donut-wrap"><div class="donut">${donutSVG(top, total)}<div class="center"><div><b class="num">${money(total)}</b><span class="small muted">spent</span></div></div></div>
      <div class="legend">${top.map(c => `<div class="li"><span class="dot" style="background:${esc(c.color)}"></span><span class="grow ellip">${ico(c.emoji, c.color, 16)} ${esc(c.name)}</span><b class="num">${Math.round(c.spent / total * 100)}%</b></div>`).join('')}</div></div>`
      : '<div class="empty">No spending this month yet.</div>'}
  </div>
  <div class="card"><h2>Budget vs spent</h2>
    ${rows.map(c => `<div class="bvs"><div class="top"><span>${ico(c.emoji, c.color, 16)} ${esc(c.name)}</span><span class="num ${c.status === 'bad' ? 'c-bad' : ''}">${money(c.spent)} <span class="muted small">/ ${money(c.monthly_budget)}</span></span></div>
      <div class="track">${bar('bvs-' + c.id, c.spent / scale * 100, 'b-' + c.status)}${c.monthly_budget > 0 ? `<div class="budget" style="left:${(c.monthly_budget / scale * 100).toFixed(1)}%"></div>` : ''}</div></div>`).join('') || '<div class="empty">Add budgets in Settings to compare.</div>'}
    <div class="small muted">The thin line is the budget.</div>
  </div>
  <div class="card"><h2>Spending, last 6 months</h2>
    <div class="bars">${totalBudget > 0 ? `<div class="budget-line" style="bottom:${(21 + totalBudget / tmax * 0.78 * 160).toFixed(0)}px"><span>budget ${money(totalBudget)}</span></div>` : ''}
      ${totals.map(t => `<div class="col"><b class="num">${t.spent ? kfmt(t.spent) : ''}</b><i class="b-${t.status}" data-h="${(t.spent / tmax * 100 * 0.78).toFixed(1)}"></i><span>${esc(monthName(t.m, true))}</span></div>`).join('')}
    </div></div>
  <div class="card"><h2>Money in vs out</h2>
    <div class="bars">${totals.map(t => `<div class="col"><div style="display:flex;gap:3px;align-items:flex-end;flex:1;width:100%;justify-content:center">
      <i style="background:var(--good);width:45%" data-h="${(t.income / tmax * 100 * 0.85).toFixed(1)}"></i><i style="background:var(--accent);width:45%" data-h="${(t.spent / tmax * 100 * 0.85).toFixed(1)}"></i></div>
      <span>${esc(monthName(t.m, true))}</span></div>`).join('')}</div>
    <div class="row small muted" style="margin-top:10px"><span class="dot" style="width:10px;height:10px;border-radius:4px;background:var(--good)"></span> In
      <span class="dot" style="width:10px;height:10px;border-radius:4px;background:var(--accent)"></span> Out</div>
  </div>`;
}

function donutSVG(parts, total) {
  const R = 70, r = 46, cx = 75, cy = 75;
  let a0 = -Math.PI / 2, out = '';
  if (parts.length === 1) return `<svg viewBox="0 0 150 150" width="150" height="150"><circle cx="75" cy="75" r="58" fill="none" stroke="${esc(parts[0].color)}" stroke-width="24"/></svg>`;
  parts.forEach((p, i) => {
    const a1 = a0 + p.spent / total * Math.PI * 2 - 0.02;
    const large = a1 - a0 > Math.PI ? 1 : 0;
    const P = (rad, a) => `${cx + rad * Math.cos(a)} ${cy + rad * Math.sin(a)}`;
    out += `<path d="M ${P(R, a0)} A ${R} ${R} 0 ${large} 1 ${P(R, a1)} L ${P(r, a1)} A ${r} ${r} 0 ${large} 0 ${P(r, a0)} Z" fill="${esc(p.color)}"
      style="transform-origin:75px 75px;animation:pop .5s ${i * 70}ms both"/>`;
    a0 = a1 + 0.02;
  });
  return `<svg viewBox="0 0 150 150" width="150" height="150">${out}</svg>`;
}

// Edit every monthly budget straight from Home. Each box saves as soon as you leave it.
function budgetEditor() {
  const spend = S.categories.filter(c => c.kind === 'spend');
  const tops = spend.filter(c => !c.parent_id || !spend.some(p => p.id === c.parent_id));
  const del = (c, what) => `<button class="be-del" data-act="del-cat" data-id="${c.id}" aria-label="Delete ${esc(what)}" title="Delete ${esc(what)}">${ICONS.svgIcon('circle-minus', 24, 'var(--bad)', 2)}</button>`;
  const input = (c, label) => `<div class="be-row"><label class="be-lab"><span class="be-emoji tile" style="background:${esc(c.color)}22">${ico(c.emoji, c.color, 18)}</span><span class="grow ellip">${esc(label ?? c.name)}</span>
    <span class="be-box">$<input data-budget="${c.id}" inputmode="decimal" enterkeyhint="next" value="${c.monthly_budget ? +c.monthly_budget.toFixed(2) : ''}" placeholder="0"></span></label>${label ? '<span class="be-del"></span>' : del(c, c.name)}</div>`;
  const groupTotal = g => g.monthly_budget + sum(childrenOf(g.id).filter(k => k.kind === 'spend'), k => k.monthly_budget);
  return `<div class="card budget-edit"><h2 class="cat-head"><span>Monthly budgets</span>${circ('check', 'Done', 'data-act="edit-budgets"', 'solid')}</h2>
    <div class="small muted" style="margin:-2px 0 8px">Tap an amount to change it. It saves straight away and applies to every month.</div>
    ${tops.map(g => { const kids = childrenOf(g.id).filter(k => k.kind === 'spend');
      if (!kids.length) return input(g);
      return `<div class="be-group"><div class="be-gh"><span class="grow be-gname">${ico(g.emoji, g.color, 18)} ${esc(g.name)}</span><span class="num" data-gtotal="${g.id}">${money(groupTotal(g))}</span>${del(g, g.name)}</div>
        ${kids.map(k => input(k)).join('')}${g.monthly_budget ? input(g, 'Other ' + g.name) : ''}</div>`; }).join('')}
    <button class="link" data-act="add-cat" style="margin-top:8px">＋ Add a category</button>
    <div class="be-total"><span>Total each month</span><span class="num" id="be-total">${money(sum(spend, c => c.monthly_budget))}</span></div></div>`;
}
function confirmDeleteCategory(id) {
  const c = S.categories.find(x => x.id === id); if (!c) return;
  const n = S.txns.filter(t => t.category_id === id).length, kids = childrenOf(id);
  const sheet = openSheet(`<h3>Delete ${esc(c.emoji)} ${esc(c.name)}?</h3>
    <p class="muted">${c.monthly_budget ? `Its ${money(c.monthly_budget)} monthly budget goes away. ` : ''}${kids.length ? `Its ${kids.length} subcategories (${kids.map(k => esc(k.name)).join(', ')}) stay, as their own categories. ` : ''}${n ? `Its ${n} transaction${n === 1 ? '' : 's'} will go back to "needs a category". ` : ''}This can't be undone.</p>
    <div class="btn-row"><button class="btn danger" id="d-yes">Delete</button></div><div class="btn-row"><button class="btn secondary" id="d-no">Keep it</button></div>`);
  sheet.querySelector('#d-no').onclick = closeSheet;
  sheet.querySelector('#d-yes').onclick = async e => {
    e.target.disabled = true;
    try { await sb.from('categories').delete().eq('id', id).throwOnError(); closeSheet(); await loadAll(); render(); toast('Deleted'); }
    catch (err) { e.target.disabled = false; fail(err); }
  };
}
app.addEventListener('change', async e => {
  const inp = e.target.closest('[data-budget]'); if (!inp) return;
  const c = S.categories.find(x => x.id === inp.dataset.budget); if (!c) return;
  const v = Math.abs(IMP.parseAmount(inp.value) || 0);
  if (v === c.monthly_budget) return;
  const before = c.monthly_budget; c.monthly_budget = v;
  const spend = S.categories.filter(x => x.kind === 'spend');
  document.getElementById('be-total').textContent = money(sum(spend, x => x.monthly_budget));
  const g = c.parent_id && S.categories.find(x => x.id === c.parent_id) || c;
  const gt = document.querySelector(`[data-gtotal="${g.id}"]`);
  if (gt) gt.textContent = money(g.monthly_budget + sum(childrenOf(g.id).filter(k => k.kind === 'spend'), k => k.monthly_budget));
  try { await sb.from('categories').update({ monthly_budget: v }).eq('id', c.id).throwOnError(); inp.classList.add('saved'); setTimeout(() => inp.classList.remove('saved'), 900); }
  catch (err) { c.monthly_budget = before; inp.value = before || ''; fail(err); }
});
app.addEventListener('keydown', e => {
  if (e.key !== 'Enter' || !e.target.matches('[data-budget]')) return;
  const all = [...document.querySelectorAll('[data-budget]')]; const next = all[all.indexOf(e.target) + 1];
  e.preventDefault(); next ? next.focus() : e.target.blur();
});

// ---------- main click handling -----------------------------------------------------------------
app.addEventListener('click', e => {
  const el = e.target.closest('[data-act]'); if (!el || !S.me) return;
  const act = el.dataset.act;
  if (act === 'tab') { S.tab = el.dataset.tab; if (S.tab !== 'spending') S.filter.mode = 'all'; render(); scrollTo(0, 0); }
  else if (act === 'month') { S.month = addMonths(S.month, +el.dataset.d); render(); }
  else if (act === 'add') openTxSheet(null);
  else if (act === 'edit') openTxSheet(S.txns.find(t => t.id === el.dataset.id));
  else if (act === 'import') openImport();
  else if (act === 'outside-paid') { el.disabled = true; markOutsidePaid(S.month); }
  else if (act === 'outside-undo') undoOutsidePaid(S.month);
  else if (act === 'settings') openSettings();
  else if (act === 'unsorted') { S.tab = 'spending'; S.filter.mode = 'unsorted'; render(); }
  else if (act === 'salaries') openSalaries();
  else if (act === 'toggle-cats') { S.catsOpen = !S.catsOpen; render(); }
  else if (act === 'toggle-who') { S.whoOpen = !S.whoOpen; render(); }
  else if (act === 'toggle-outside') { S.showOutside = !S.showOutside; render(); }
  else if (act === 'del-cat') confirmDeleteCategory(el.dataset.id);
  else if (act === 'add-cat') { S.catFromHome = true; openCategory(null); }
  else if (act === 'edit-budgets') { S.editBudgets = !S.editBudgets; render(); if (S.editBudgets) document.querySelector('.budget-edit')?.scrollIntoView({ block: 'start', behavior: 'smooth' }); }
  else if (act === 'toggle-group') { S.open ||= new Set(); S.open.has(el.dataset.id) ? S.open.delete(el.dataset.id) : S.open.add(el.dataset.id); render(); }
  else if (act === 'cat') { S.tab = 'spending'; S.filter.mode = 'cat:' + el.dataset.id; render(); scrollTo(0, 0); }
  else if (act === 'filter') { S.filter.mode = el.dataset.mode; render(); }
  else if (act === 'who') { S.filter.who = el.dataset.who; S.filter.mode = 'all'; render(); }
  else if (act === 'settle') settleUp();
  else if (act === 'goal-new') openGoalSheet(null);
  else if (act === 'goal-edit') openGoalSheet(S.goals.find(g => g.id === el.dataset.id));
  else if (act === 'goal-add') {
    const g = S.goals.find(x => x.id === el.dataset.id);
    if (el.dataset.v) addToGoal(g, +el.dataset.v); else openGoalMoney(g);
  }
});
app.addEventListener('input', e => {
  if (e.target.dataset.act === 'search') {
    S.filter.q = e.target.value;
    clearTimeout(app._st); app._st = setTimeout(() => { const l = app.querySelector('#tx-list'); if (l) { l.innerHTML = txListHTML(); animate(l); } }, 200);
  }
});

// =====================================================================================
// Add / edit a transaction
// =====================================================================================
function openTxSheet(t) {
  const isNew = !t;
  const d = t ? { ...t } : { amount: 0, description: '', date: todayISO(), category_id: null, paid_by: S.me.user_id, split: 'half', note: '', personal_of: S.tab === 'spending' && S.filter.who ? S.filter.who : null };
  const owners = putInByPerson(monthSummary(S.month)).people;
  const settle = d.split === 'settle';
  let dir = d.amount > 0 ? 'in' : 'out';
  const sheet = openSheet(`
    <h3>${isNew ? 'Add spending' : settle ? 'Settle up' : 'Edit'}</h3>
    ${seg('dir', [['out', 'Money out'], ['in', 'Money in']], dir)}
    <input class="amount-input" id="tx-amt" inputmode="decimal" placeholder="$0" value="${d.amount ? Math.abs(d.amount).toFixed(2) : ''}">
    <input id="tx-desc" placeholder="What was it? (optional)" value="${esc(d.description)}">
    ${settle ? '' : `<label>Whose money?</label>${seg('owner', [['', 'Shared budget'], ...owners.map(n => [n, n + ' only'])], d.personal_of || '')}
    <div class="small muted" id="owner-note" style="margin:4px 2px 0">${d.personal_of ? 'Personal: kept out of the shared budget.' : 'Counts toward your shared monthly budget.'}</div>`}
    ${settle ? '' : `<label>Category</label>${catGrid(d.category_id)}<div id="rule-ask"></div>`}
    <div id="payer-wrap" class="${d.personal_of ? 'hidden' : ''}"><label>Who paid?</label>${seg('payer', payerOptions(), d.paid_by ?? '')}</div>
    <div id="split-wrap" class="${d.paid_by && !settle && !d.personal_of ? '' : 'hidden'}"><label>Who is it for?</label><div id="split-seg">${seg('split', splitOptions(d.paid_by), d.split)}</div></div>
    <label>Date</label><input type="date" id="tx-date" value="${d.date}">
    <label>Note</label><input id="tx-note" placeholder="Optional" value="${esc(d.note)}">
    <div class="btn-row"><button class="btn" id="tx-save">${isNew ? 'Add it' : 'Save'}</button></div>
    ${isNew ? '' : `<div class="btn-row"><button class="btn danger" id="tx-del">Delete</button></div>`}
  `, s => {
    if (isNew) setTimeout(() => s.querySelector('#tx-amt').focus(), 50);
  });
  const oldCat = d.category_id;
  bindSeg(sheet, 'dir', v => { dir = v; });
  bindSeg(sheet, 'owner', v => {
    d.personal_of = v || null;
    sheet.querySelector('#owner-note').textContent = d.personal_of ? 'Personal: kept out of the shared budget.' : 'Counts toward your shared monthly budget.';
    sheet.querySelector('#payer-wrap').classList.toggle('hidden', !!d.personal_of);
    sheet.querySelector('#split-wrap').classList.toggle('hidden', !!d.personal_of || !d.paid_by || settle);
  });
  bindSeg(sheet, 'payer', v => {
    d.paid_by = v || null;
    sheet.querySelector('#split-wrap').classList.toggle('hidden', !d.paid_by || settle);
    if (d.paid_by) { sheet.querySelector('#split-seg').innerHTML = seg('split', splitOptions(d.paid_by), d.split); bindSeg(sheet, 'split', x => { d.split = x; }); }
  });
  bindSeg(sheet, 'split', v => { d.split = v; });
  sheet.querySelector('.cat-wrap')?.addEventListener('click', async e => {
    const b = e.target.closest('[data-cat]'); if (!b) return;
    sheet.querySelectorAll('.cat-pick').forEach(x => x.classList.toggle('on', x === b));
    d.category_id = b.dataset.cat;
    const cat = catById(d.category_id);
    if (cat.kind === 'income' && dir === 'out' && !sheet.querySelector('#tx-amt').value) { dir = 'in'; sheet.querySelectorAll('[data-seg="dir"] button').forEach(x => x.classList.toggle('on', x.dataset.v === 'in')); }
    if (!isNew) {
      // One tap = saved.
      if (!(await save(false))) return;
      if (t.description && d.category_id !== oldCat) askRule(sheet, t, cat, oldCat);
      else closeSheet();
    }
  });
  const save = async (close = true) => {
    const amt = IMP.parseAmount(sheet.querySelector('#tx-amt').value);
    if (!amt) { sheet.querySelector('#tx-amt').focus(); toast('Pop in an amount first'); return false; }
    const row = {
      amount: (dir === 'in' && !settle ? 1 : -1) * Math.abs(amt),
      description: sheet.querySelector('#tx-desc').value.trim(),
      date: sheet.querySelector('#tx-date').value || todayISO(),
      note: sheet.querySelector('#tx-note').value.trim(),
      category_id: d.category_id, paid_by: d.paid_by, split: settle ? 'settle' : d.split,
      personal_of: settle ? null : (d.personal_of || null),
    };
    // Your own personal entries stay private unless you've chosen to share them (Settings).
    const mine = row.personal_of && row.personal_of.toLowerCase() === (S.me.display_name || '').toLowerCase();
    row.private = !!(mine && !S.me.share_personal);
    if (row.personal_of) { row.paid_by = mine ? S.me.user_id : (S.partner && S.partner.display_name.toLowerCase() === row.personal_of.toLowerCase() ? S.partner.user_id : null); row.split = 'payer'; }
    try {
      if (isNew) {
        const { data } = await sb.from('transactions').insert({ ...row, household_id: S.me.household_id, source: 'manual' }).select().single().throwOnError();
        S.txns.unshift({ ...data, amount: +data.amount });
        S.txns.sort((a, b) => b.date.localeCompare(a.date));
        toast(`Added ${money(Math.abs(row.amount), true)} ✅`);
      } else {
        await sb.from('transactions').update(row).eq('id', t.id).throwOnError();
        Object.assign(t, row);
      }
      if (close) closeSheet();
      render();
      return true;
    } catch (err) { fail(err); return false; }
  };
  sheet.querySelector('#tx-save').onclick = () => save(true);
  sheet.querySelector('#tx-del')?.addEventListener('click', async () => {
    if (!confirm('Delete this one?')) return;
    try {
      await sb.from('transactions').delete().eq('id', t.id).throwOnError();
      S.txns = S.txns.filter(x => x.id !== t.id);
      closeSheet(); render();
      toast('Deleted');
    } catch (err) { fail(err); }
  });
}

function askRule(sheet, t, cat, oldCat) {
  const key = IMP.merchantKey(t.description);
  if (!key) return closeSheet();
  const box = sheet.querySelector('#rule-ask');
  box.innerHTML = `<div class="card" style="margin-top:12px;background:var(--accent-soft);box-shadow:none">
    <b>Always put this in ${esc(cat.emoji)} ${esc(cat.name)}?</b>
    <div class="small muted" style="margin:6px 0 8px">Anything with this word in it:</div>
    <input id="rule-key" value="${esc(key)}" autocapitalize="characters">
    <div class="btn-row"><button class="btn" id="rule-yes">Yes, always</button><button class="btn secondary" id="rule-no">Just this one</button></div></div>`;
  box.scrollIntoView({ behavior: 'smooth', block: 'center' });
  box.querySelector('#rule-no').onclick = closeSheet;
  box.querySelector('#rule-yes').onclick = async () => {
    const pattern = box.querySelector('#rule-key').value.trim().toUpperCase();
    if (!pattern) return;
    try {
      const { data: rule } = await sb.from('rules').upsert({ household_id: S.me.household_id, pattern, category_id: cat.id }, { onConflict: 'household_id,pattern' }).select().single().throwOnError();
      S.rules = S.rules.filter(r => r.pattern !== pattern).concat(rule);
      // Re-sort other transactions that match and were unsorted or in the old category.
      const ids = S.txns.filter(x => x.id !== t.id && x.split !== 'settle' && (x.category_id == null || x.category_id === oldCat)
        && IMP.categorize(x, [rule], []) === cat.id).map(x => x.id);
      for (let i = 0; i < ids.length; i += 200) await sb.from('transactions').update({ category_id: cat.id }).in('id', ids.slice(i, i + 200)).throwOnError();
      S.txns.forEach(x => { if (ids.includes(x.id)) x.category_id = cat.id; });
      closeSheet(); render();
      toast(ids.length ? `Got it! Moved ${ids.length} more to ${cat.name} 🪄` : `Got it! I'll remember that 🪄`);
    } catch (err) { fail(err); }
  };
}

async function settleUp() {
  const bal = balance(); if (Math.abs(bal) < 0.5) return;
  const debtor = bal > 0 ? S.partner : S.me, creditor = bal > 0 ? S.me : S.partner;
  if (!confirm(`Mark ${money(Math.abs(bal), true)} as paid back by ${debtor.display_name} to ${creditor.display_name}?`)) return;
  try {
    const { data } = await sb.from('transactions').insert({ household_id: S.me.household_id, amount: -Math.abs(bal), description: 'Settle up', date: todayISO(), paid_by: debtor.user_id, split: 'settle', source: 'manual' }).select().single().throwOnError();
    S.txns.unshift({ ...data, amount: +data.amount }); render(); confetti(80); toast('All square 🤝');
  } catch (e) { fail(e); }
}

// =====================================================================================
// Import
// =====================================================================================
let xlsxLoading;
function loadXLSX() {
  if (window.XLSX) return Promise.resolve();
  return xlsxLoading ||= new Promise((res, rej) => {
    const s = document.createElement('script'); s.src = 'vendor/xlsx.full.min.js'; s.onload = res; s.onerror = () => rej(new Error('Could not load the Excel reader'));
    document.head.appendChild(s);
  });
}
async function readRows(file) {
  if (/\.(xlsx|xls|xlsm|ods)$/i.test(file.name)) {
    await loadXLSX();
    const wb = window.XLSX.read(await file.arrayBuffer(), { cellDates: true });
    const ws = wb.Sheets[wb.SheetNames[0]];
    return window.XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: '' }).filter(r => r.some(v => v !== ''));
  }
  return IMP.parseCSV(await file.text());
}
const sigOf = (rows, map) => map.headerRow >= 0 ? 'h:' + rows[map.headerRow].join('|') : 'n:' + rows[0]?.length;

function openImport() {
  let payer = localStorage.getItem('bubget-import-payer') ?? '';
  const sheet = openSheet(`<h3>Import bank file</h3>
    <p class="muted" style="margin-top:-6px">Download a CSV or Excel file from your bank's website or app, then choose it here. Anything already in Bubget is skipped.</p>
    <label>Whose account is it?</label>${seg('payer', payerOptions(), payer)}
    <div style="height:14px"></div>
    <label class="btn" style="color:#fff;margin:0">📄 Choose bank file<input type="file" id="imp-file" accept=".csv,.txt,.xls,.xlsx,text/csv" hidden></label>
    <div id="imp-body"></div>`);
  bindSeg(sheet, 'payer', v => { payer = v; localStorage.setItem('bubget-import-payer', v); });
  sheet.querySelector('#imp-file').onchange = async e => {
    const file = e.target.files[0]; if (!file) return;
    try {
      const rows = await readRows(file);
      if (!rows.length) throw new Error('That file looks empty.');
      let map = IMP.detectMapping(rows);
      const saved = JSON.parse(localStorage.getItem('bubget-map:' + sigOf(rows, map)) || 'null');
      if (saved) map = { ...map, ...saved };
      showPreview(sheet, rows, map, () => payer);
    } catch (err) { fail(err); }
  };
}

async function showPreview(sheet, rows, map, getPayer) {
  const body = sheet.querySelector('#imp-body');
  if (!map.ok) return showMapping(sheet, rows, map, getPayer, 'I couldn\'t work out the columns. Please match them up:');
  let { txns, skipped } = IMP.rowsToTransactions(rows, map);
  if (map.flip) txns.forEach(t => { t.amount = -t.amount; });
  if (!txns.length) return showMapping(sheet, rows, map, getPayer, 'No transactions found with these columns. Please check:');
  await IMP.addHashes(txns);
  const have = new Set(S.txns.map(t => t.import_hash).filter(Boolean));
  txns.forEach(t => { t.dup = have.has(t.import_hash); t.category_id = IMP.categorize(t, S.rules, S.categories); });
  const fresh = txns.filter(t => !t.dup);
  const sorted = fresh.filter(t => t.category_id).length;
  const dates = txns.map(t => t.date).sort();
  body.innerHTML = `<div class="card" style="margin-top:16px;box-shadow:none;background:var(--card2)">
      <div class="big-emoji">${fresh.length ? '📥' : '👌'}</div>
      <div class="center-text"><b style="font-size:20px">${fresh.length} new</b> <span class="muted">· ${txns.length - fresh.length} already in</span><br>
      <span class="small muted">${esc(dayLabel(dates[0]))} → ${esc(dayLabel(dates.at(-1)))} · ${sorted} sorted automatically${skipped ? ` · ${skipped} lines ignored` : ''}</span></div></div>
    <div class="preview">${txns.slice(0, 60).map(t => `<div class="pr ${t.dup ? 'dup' : ''}"><span class="ellip">${esc(catById(t.category_id)?.emoji || '❓')} ${esc(titleCase(IMP.normalizeDesc(t.description)) || t.description)}</span><b class="num" style="${t.amount > 0 ? 'color:var(--good)' : ''}">${t.amount > 0 ? '+' : ''}${money(Math.abs(t.amount), true)}</b></div>`).join('')}</div>
    <div class="btn-row"><button class="btn" id="imp-go" ${fresh.length ? '' : 'disabled'}>Import ${fresh.length}</button></div>
    <button class="btn ghost" id="imp-map">Numbers or dates look wrong?</button>`;
  body.querySelector('#imp-map').onclick = () => showMapping(sheet, rows, map, getPayer, 'Match each thing to the right column:');
  body.querySelector('#imp-go').onclick = async ev => {
    ev.target.disabled = true; ev.target.textContent = 'Importing…';
    try {
      const payer = getPayer() || null;
      const recs = fresh.map(t => ({ household_id: S.me.household_id, date: t.date, amount: t.amount, description: t.description, category_id: t.category_id, paid_by: payer, split: payer ? 'payer' : 'half', source: 'import', import_hash: t.import_hash }));
      for (let i = 0; i < recs.length; i += 300) {
        await sb.from('transactions').upsert(recs.slice(i, i + 300), { onConflict: 'household_id,import_hash', ignoreDuplicates: true }).throwOnError();
      }
      localStorage.setItem('bubget-map:' + sigOf(rows, map), JSON.stringify({ date: map.date, desc: map.desc, amount: map.amount, debit: map.debit, credit: map.credit, order: map.order, headerRow: map.headerRow, flip: !!map.flip, ok: true }));
      await loadAll();
      closeSheet(); confetti(90);
      const need = fresh.length - sorted;
      S.tab = 'spending'; S.month = fresh.map(t => t.date).sort().at(-1).slice(0, 7); S.filter.mode = need ? 'unsorted' : 'all'; render();
      toast(need ? `Added ${fresh.length}! ${need} need a category 👇` : `Added ${fresh.length}, all sorted 🎉`, null, 4500);
    } catch (err) { fail(err); ev.target.disabled = false; ev.target.textContent = 'Try again'; }
  };
}

function showMapping(sheet, rows, map, getPayer, title) {
  const body = sheet.querySelector('#imp-body');
  const width = Math.max(...rows.slice(0, 30).map(r => r.length));
  const sample = rows[map.headerRow + 1] || rows[0];
  const hdr = map.headerRow >= 0 ? rows[map.headerRow] : null;
  const opt = (sel) => `<option value="-1">— none —</option>` + Array.from({ length: width }, (_, i) =>
    `<option value="${i}" ${i === sel ? 'selected' : ''}>${esc(hdr?.[i] || 'Column ' + (i + 1))}: ${esc(String(sample[i] ?? '').slice(0, 28))}</option>`).join('');
  body.innerHTML = `<p style="margin-top:16px"><b>${esc(title)}</b></p>
    <label>Date</label><select id="m-date">${opt(map.date)}</select>
    <label>Description</label><select id="m-desc">${opt(map.desc)}</select>
    <label>Amount (one column, minus = spent)</label><select id="m-amount">${opt(map.amount)}</select>
    <label>…or Money out column</label><select id="m-debit">${opt(map.debit)}</select>
    <label>…and Money in column</label><select id="m-credit">${opt(map.credit)}</select>
    <label>Dates are written</label>${seg('order', [['dmy', 'Day first (31/12)'], ['mdy', 'Month first (12/31)']], map.order)}
    <label>Spending shows as</label>${seg('flip', [['0', 'Minus (-45.00)'], ['1', 'Plus (45.00)']], map.flip ? '1' : '0')}
    <div class="btn-row"><button class="btn" id="m-ok">Looks right</button></div>`;
  bindSeg(body, 'order', v => { map.order = v; });
  bindSeg(body, 'flip', v => { map.flip = v === '1'; });
  body.querySelector('#m-ok').onclick = () => {
    const g = id => +body.querySelector(id).value;
    Object.assign(map, { date: g('#m-date'), desc: g('#m-desc'), amount: g('#m-amount'), debit: g('#m-debit'), credit: g('#m-credit') });
    map.ok = map.date >= 0 && map.desc >= 0 && (map.amount >= 0 || map.debit >= 0 || map.credit >= 0);
    if (!map.ok) return toast('Pick a date, a description and an amount');
    showPreview(sheet, rows, map, getPayer);
  };
}

// =====================================================================================
// Goals
// =====================================================================================
async function addToGoal(g, amount) {
  const before = g.saved / g.target;
  try {
    await sb.rpc('add_to_goal', { p_goal: g.id, p_amount: amount }).throwOnError();
    g.saved = Math.max(0, g.saved + amount);
    const after = g.saved / g.target;
    render();
    const hit = [1, 0.75, 0.5, 0.25].find(m => before < m && after >= m);
    if (hit === 1) { confetti(220); toast(`🥳 ${g.name}: goal reached!`, null, 4500); }
    else if (hit) { confetti(110); toast(`🎉 ${Math.round(hit * 100)}% of ${g.name}!`); }
    else toast(amount > 0 ? `+${money(amount)} to ${g.name} 💪` : `Took ${money(-amount)} out of ${g.name}`);
  } catch (e) { fail(e); }
}
function openGoalMoney(g) {
  let dir = 'add';
  const sheet = openSheet(`<h3>${esc(g.emoji)} ${esc(g.name)}</h3>
    ${seg('dir', [['add', 'Put money in'], ['take', 'Take money out']], dir)}
    <input class="amount-input" id="gm-amt" inputmode="decimal" placeholder="$0">
    <div class="btn-row"><button class="btn" id="gm-go">Done</button></div>`, s => setTimeout(() => s.querySelector('#gm-amt').focus(), 50));
  bindSeg(sheet, 'dir', v => { dir = v; });
  sheet.querySelector('#gm-go').onclick = () => {
    const a = IMP.parseAmount(sheet.querySelector('#gm-amt').value);
    if (!a) return toast('Pop in an amount');
    closeSheet(); addToGoal(g, dir === 'add' ? Math.abs(a) : -Math.abs(a));
  };
}
function openGoalSheet(g) {
  const isNew = !g;
  const d = g ? { ...g } : { name: '', emoji: '🎯', target: '', deadline: '' };
  const sheet = openSheet(`<h3>${isNew ? 'New goal' : 'Edit goal'}</h3>
    <div class="row"><input id="g-emoji" value="${esc(d.emoji)}" style="width:70px;text-align:center;font-size:26px;flex:none" maxlength="4">
    <input id="g-name" placeholder="e.g. Bali holiday" value="${esc(d.name)}"></div>
    <label>How much do we need?</label><input id="g-target" inputmode="decimal" placeholder="$5,000" value="${d.target || ''}">
    <label>By when? (optional)</label><input type="date" id="g-deadline" value="${d.deadline || ''}">
    <div class="btn-row"><button class="btn" id="g-save">${isNew ? 'Create goal' : 'Save'}</button></div>
    ${isNew ? '' : '<div class="btn-row"><button class="btn danger" id="g-del">Delete goal</button></div>'}`);
  sheet.querySelector('#g-save').onclick = async () => {
    const row = { name: sheet.querySelector('#g-name').value.trim(), emoji: sheet.querySelector('#g-emoji').value.trim() || '🎯', target: IMP.parseAmount(sheet.querySelector('#g-target').value), deadline: sheet.querySelector('#g-deadline').value || null };
    if (!row.name || !(row.target > 0)) return toast('Give it a name and an amount');
    try {
      if (isNew) await sb.from('goals').insert({ ...row, household_id: S.me.household_id, sort: 100 + S.goals.length }).throwOnError();
      else await sb.from('goals').update(row).eq('id', g.id).throwOnError();
      await loadAll(); closeSheet(); render(); if (isNew) confetti(60);
    } catch (e) { fail(e); }
  };
  sheet.querySelector('#g-del')?.addEventListener('click', async () => {
    if (!confirm(`Delete "${g.name}"?`)) return;
    try { await sb.from('goals').delete().eq('id', g.id).throwOnError(); await loadAll(); closeSheet(); render(); } catch (e) { fail(e); }
  });
}

// =====================================================================================
// Settings, categories, notifications, backup
// =====================================================================================
function openSettings() {
  const theme = localStorage.getItem('bubget-theme') || 'auto';
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  const sheet = openSheet(`<h3>Settings</h3>
    ${!S.partner ? `<div class="card" style="background:var(--accent-soft);box-shadow:none"><b>Invite your partner 💌</b>
      <div class="small muted" style="margin:6px 0 10px">They make their own login, then tap "Join" and type this code:</div>
      <div class="num" style="font-size:34px;font-weight:800;letter-spacing:.15em">${esc(S.household?.invite_code || '')}</div>
      <button class="btn small" id="s-share" style="margin-top:10px">Share code</button></div>` : ''}
    <label>Look</label>${seg('theme', [['auto', 'Auto'], ['light', '☀️ Light'], ['dark', '🌙 Dark']], theme)}
    <div class="card" style="margin-top:16px;padding:4px 14px">
      <button class="list-btn" id="s-import">📥 Import a bank file<span class="chev">›</span></button>
      <button class="list-btn" id="s-cats">🏷️ Categories &amp; budgets<span class="chev">›</span></button>
      <button class="list-btn" id="s-push">🔔 Weekly summary on this phone<span class="chev">›</span></button>
      <button class="list-btn" id="s-privacy">${S.me.share_personal ? '👀' : '🙈'} My personal spending: ${S.me.share_personal ? 'shown to ' + esc(S.partner?.display_name || 'partner') : 'hidden'}<span class="chev">›</span></button>
      <button class="list-btn" id="s-nicks">🏷️ Names for bank accounts (${(S.nicknames || []).length})<span class="chev">›</span></button>
      <button class="list-btn" id="s-rules">🪄 Things I've learned (${S.rules.length})<span class="chev">›</span></button>
      <button class="list-btn" id="s-name">🙂 My name: ${esc(S.me.display_name)}<span class="chev">›</span></button>
      <button class="list-btn" id="s-backup">💾 Download a backup<span class="chev">›</span></button>
    </div>
    ${standalone ? '' : `<div class="small muted" style="margin:6px 4px 12px">Tip: on iPhone tap Share → <b>Add to Home Screen</b> so Bubget opens like an app (needed for notifications).</div>`}
    <button class="btn secondary" id="s-out">Sign out</button>
    <p class="small muted" style="text-align:center">Bubget version ${APP_VERSION}</p>`);
  bindSeg(sheet, 'theme', v => { localStorage.setItem('bubget-theme', v); applyTheme(); });
  sheet.querySelector('#s-share')?.addEventListener('click', () => {
    const text = `Join our budget on Bubget: ${location.origin + location.pathname} . Code: ${S.household.invite_code}`;
    navigator.share ? navigator.share({ text }).catch(() => {}) : navigator.clipboard.writeText(text).then(() => toast('Copied!'));
  });
  sheet.querySelector('#s-cats').onclick = openCategories;
  sheet.querySelector('#s-push').onclick = enablePush;
  sheet.querySelector('#s-rules').onclick = openRules;
  sheet.querySelector('#s-nicks').onclick = openNicknames;
  sheet.querySelector('#s-privacy').onclick = async () => {
    const share = !S.me.share_personal;
    try {
      await sb.from('members').update({ share_personal: share }).eq('user_id', S.me.user_id).throwOnError();
      await sb.from('transactions').update({ private: !share }).eq('household_id', S.me.household_id).eq('created_by', S.me.user_id).ilike('personal_of', S.me.display_name).throwOnError();
      S.me.share_personal = share; await loadAll(); closeSheet(); render();
      toast(share ? 'Your personal spending is now visible to both of you' : 'Your personal spending is now hidden');
    } catch (err) { fail(err); }
  };
  sheet.querySelector('#s-import').onclick = () => { closeSheet(); setTimeout(openImport, 300); };
  sheet.querySelector('#s-backup').onclick = downloadBackup;
  sheet.querySelector('#s-name').onclick = async () => {
    const n = prompt('Your name', S.me.display_name); if (!n?.trim()) return;
    try { await sb.from('members').update({ display_name: n.trim() }).eq('user_id', S.me.user_id).throwOnError(); await loadAll(); closeSheet(); render(); } catch (e) { fail(e); }
  };
  sheet.querySelector('#s-out').onclick = async () => { closeSheet(); await sb.auth.signOut(); location.reload(); };
}

function openCategories() {
  const M = monthSummary(thisMonth());
  const kinds = { spend: '', income: ' · money in', ignore: ' · not counted' };
  const sheet = openSheet(`<h3>Categories &amp; budgets</h3>
    <p class="muted small" style="margin-top:-6px">Monthly budget total: <b>${money(M.budget)}</b>. Tap one to change it.</p>
    <div class="card" style="padding:4px 14px">${S.categories.filter(c => !(c.parent_id && catById(c.parent_id))).flatMap(c => [c, ...childrenOf(c.id)]).map(c => {
      const kids = childrenOf(c.id), tot = c.monthly_budget + sum(kids, k => k.monthly_budget);
      return `<button class="list-btn" data-id="${c.id}" style="${c.parent_id ? 'padding-left:28px' : ''}"><span class="emoji" style="width:36px;height:36px;font-size:18px;background:${esc(c.color)}22">${ico(c.emoji, c.color, 18)}</span>
      <span class="grow">${esc(c.name)}<span class="small muted">${kinds[c.kind]}${kids.length ? ` · ${kids.length} inside` : ''}</span></span><b class="num">${c.kind === 'spend' ? money(tot) : c.kind === 'income' && c.monthly_budget ? money(c.monthly_budget) : ''}</b><span class="chev">›</span></button>`; }).join('')}</div>
    <button class="btn" id="c-new">＋ Add category</button>`);
  sheet.querySelector('.card').onclick = e => { const b = e.target.closest('[data-id]'); if (b) openCategory(catById(b.dataset.id)); };
  sheet.querySelector('#c-new').onclick = () => openCategory(null);
}

function openCategory(c) {
  const isNew = !c;
  const d = c ? { ...c } : { name: '', emoji: '🏷️', color: PALETTE[S.categories.length % PALETTE.length], monthly_budget: 0, kind: 'spend' };
  const sheet = openSheet(`<h3>${isNew ? 'New category' : 'Edit category'}</h3>
    <input id="c-name" placeholder="Name" value="${esc(d.name)}">
    <label>Icon</label><div class="icon-pick" id="c-icons">${[...new Set([d.emoji, ...ICONS.PICKER])].filter(Boolean).map(e => `<button type="button" data-e="${esc(e)}" class="${e === d.emoji ? 'on' : ''}">${ico(e, 'currentColor', 20)}</button>`).join('')}</div>
    <label>Type</label>${seg('kind', [['spend', 'Spending'], ['income', 'Money in'], ['ignore', 'Don\'t count']], d.kind)}
    <div id="c-budget-wrap" class="${d.kind === 'ignore' ? 'hidden' : ''}"><label id="c-budget-l">${d.kind === 'income' ? 'Expected each month' : 'Monthly budget'}</label><input id="c-budget" inputmode="decimal" value="${d.monthly_budget || ''}" placeholder="$0">
      <label class="check" id="c-out-wrap" style="${d.kind === 'spend' ? '' : 'display:none'}"><input type="checkbox" id="c-out" ${d.paid_outside ? 'checked' : ''}> Paid from a personal account (tick it off on Home each month)</label></div>
    ${c && childrenOf(c.id).length ? `<div class="small muted" style="margin:6px 2px">Its ${childrenOf(c.id).length} subcategories add ${money(sum(childrenOf(c.id), k => k.monthly_budget))} on top.</div>` : `<label>Put it inside (optional)</label><select id="c-parent"><option value="">— no group —</option>${S.categories.filter(p => !p.parent_id && (!c || p.id !== c.id) && p.kind === d.kind).map(p => `<option value="${p.id}" ${p.id === d.parent_id ? 'selected' : ''}>${esc(p.emoji)} ${esc(p.name)}</option>`).join('')}</select>`}
    <label>Colour</label><div class="row" style="flex-wrap:wrap;gap:8px" id="c-colors">${PALETTE.map(p => `<button type="button" data-c="${p}" style="width:34px;height:34px;border-radius:50%;background:${p};outline:${p === d.color ? '3px solid var(--text)' : 'none'};outline-offset:2px"></button>`).join('')}</div>
    <div class="btn-row"><button class="btn" id="c-save">${isNew ? 'Add' : 'Save'}</button></div>
    ${isNew ? '' : '<div class="btn-row"><button class="btn danger" id="c-del">Delete category</button></div>'}`);
  bindSeg(sheet, 'kind', v => { d.kind = v; sheet.querySelector('#c-budget-wrap').classList.toggle('hidden', v === 'ignore'); sheet.querySelector('#c-budget-l').textContent = v === 'income' ? 'Expected each month' : 'Monthly budget'; sheet.querySelector('#c-out-wrap').style.display = v === 'spend' ? '' : 'none'; });
  const ip = sheet.querySelector('#c-icons'); ip.style.color = d.color;
  ip.onclick = e => { const b = e.target.closest('[data-e]'); if (!b) return; d.emoji = b.dataset.e; ip.querySelectorAll('button').forEach(x => x.classList.toggle('on', x === b)); };
  sheet.querySelector('#c-colors').onclick = e => {
    const b = e.target.closest('[data-c]'); if (!b) return; d.color = b.dataset.c; sheet.querySelector('#c-icons').style.color = d.color;
    sheet.querySelectorAll('#c-colors button').forEach(x => { x.style.outline = x === b ? '3px solid var(--text)' : 'none'; });
  };
  sheet.querySelector('#c-save').onclick = async () => {
    const row = { name: sheet.querySelector('#c-name').value.trim(), emoji: d.emoji || '🏷️', color: d.color, kind: d.kind, monthly_budget: d.kind !== 'ignore' ? (IMP.parseAmount(sheet.querySelector('#c-budget').value) || 0) : 0 };
    if ('paid_outside' in d || sheet.querySelector('#c-out').checked) row.paid_outside = d.kind === 'spend' && sheet.querySelector('#c-out').checked;
    const par = sheet.querySelector('#c-parent'); if (par) row.parent_id = par.value || null;
    if (!row.name) return toast('Give it a name');
    try {
      if (isNew) await sb.from('categories').insert({ ...row, household_id: S.me.household_id, sort: 150 }).throwOnError();
      else await sb.from('categories').update(row).eq('id', c.id).throwOnError();
      await loadAll(); render(); if (S.catFromHome) { S.catFromHome = false; closeSheet(); } else openCategories(); toast('Saved ✅');
    } catch (e) { fail(e); }
  };
  sheet.querySelector('#c-del')?.addEventListener('click', async () => {
    const n = S.txns.filter(t => t.category_id === c.id).length;
    if (!confirm(`Delete "${c.name}"?${n ? ` Its ${n} transactions will go back to "needs a category".` : ''}`)) return;
    try { await sb.from('categories').delete().eq('id', c.id).throwOnError(); await loadAll(); render(); openCategories(); } catch (e) { fail(e); }
  });
}

function openNicknames() {
  const list = (S.nicknames || []).slice().sort((a, b) => a.label.localeCompare(b.label));
  const sheet = openSheet(`<h3>Names for bank accounts 🏷️</h3>
    <p class="muted small" style="margin-top:-6px">When a bank line contains the text on the left, Bubget shows the name instead. Example: <b>XX9469</b> → <b>Siyo</b>.</p>
    <div class="card" style="padding:4px 14px">${list.length ? list.map(n => `<div class="list-btn"><b class="grow ellip">${esc(n.pattern)}</b><span>→ ${esc(n.label)}</span><button data-id="${n.id}" style="padding:6px 10px;color:var(--bad)">✕</button></div>`).join('') : '<div class="empty">None yet.</div>'}</div>
    <label>Text in the bank line</label><input id="n-pat" placeholder="e.g. XX1234 or AMANDA" autocapitalize="characters">
    <label>Show it as</label><input id="n-label" placeholder="e.g. Mands">
    <div class="btn-row"><button class="btn" id="n-add">Add name</button></div>`);
  sheet.querySelector('.card').onclick = async e => {
    const b = e.target.closest('[data-id]'); if (!b) return;
    try { await sb.from('nicknames').delete().eq('id', b.dataset.id).throwOnError(); S.nicknames = S.nicknames.filter(n => n.id !== b.dataset.id); render(); openNicknames(); } catch (err) { fail(err); }
  };
  sheet.querySelector('#n-add').onclick = async () => {
    const pattern = sheet.querySelector('#n-pat').value.trim().toUpperCase(), label = sheet.querySelector('#n-label').value.trim();
    if (!pattern || !label) return toast('Fill in both boxes');
    try {
      const { data } = await sb.from('nicknames').upsert({ household_id: S.me.household_id, pattern, label }, { onConflict: 'household_id,pattern' }).select().single().throwOnError();
      S.nicknames = (S.nicknames || []).filter(n => n.pattern !== pattern).concat(data); render(); openNicknames(); toast('Saved ✅');
    } catch (err) { fail(err); }
  };
}

function openRules() {
  const sheet = openSheet(`<h3>Things I've learned 🪄</h3>
    <p class="muted small" style="margin-top:-6px">When a bank description contains the word, it goes in that category. Tap ✕ to forget one.</p>
    <div class="card" style="padding:4px 14px">${S.rules.length ? S.rules.slice().sort((a, b) => a.pattern.localeCompare(b.pattern)).map(r => {
      const c = catById(r.category_id);
      return `<div class="list-btn"><b class="grow ellip">${esc(r.pattern)}</b><span class="muted">→ ${esc(c?.emoji || '')} ${esc(c?.name || '?')}</span><button data-id="${r.id}" style="padding:6px 10px;color:var(--bad)">✕</button></div>`;
    }).join('') : '<div class="empty">Nothing yet. When you change a category I\'ll offer to remember it.</div>'}</div>`);
  sheet.querySelector('.card').onclick = async e => {
    const b = e.target.closest('[data-id]'); if (!b) return;
    try { await sb.from('rules').delete().eq('id', b.dataset.id).throwOnError(); S.rules = S.rules.filter(r => r.id !== b.dataset.id); openRules(); } catch (err) { fail(err); }
  };
}

function urlB64ToUint8Array(b64) {
  const p = '='.repeat((4 - b64.length % 4) % 4);
  const raw = atob((b64 + p).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from([...raw].map(c => c.charCodeAt(0)));
}
async function enablePush() {
  try {
    if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
      return toast('On iPhone: add Bubget to your Home Screen first, then open it from there and try again.', null, 6000);
    }
    if (!CFG.VAPID_PUBLIC_KEY || CFG.VAPID_PUBLIC_KEY.startsWith('YOUR-')) return toast('Notifications aren\'t set up yet (setup step 6).', null, 5000);
    const perm = await Notification.requestPermission();
    if (perm !== 'granted') return toast('Notifications are off. Turn them on in your phone Settings → Bubget.', null, 6000);
    const reg = await navigator.serviceWorker.ready;
    let sub = await reg.pushManager.getSubscription();
    if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlB64ToUint8Array(CFG.VAPID_PUBLIC_KEY) });
    const j = sub.toJSON();
    await sb.from('push_subscriptions').upsert({ user_id: S.me.user_id, household_id: S.me.household_id, endpoint: j.endpoint, p256dh: j.keys.p256dh, auth: j.keys.auth }, { onConflict: 'endpoint' }).throwOnError();
    reg.showNotification('Bubget 🔔', { body: 'All set! You\'ll get a summary every Sunday evening.', icon: 'icons/icon-192.png' });
    toast('Weekly summary is on 🔔');
  } catch (e) { fail(e); }
}

function downloadBackup() {
  const head = ['date', 'amount', 'description', 'category', 'paid_by', 'split', 'note', 'source'];
  const q = v => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const lines = [head.join(','), ...S.txns.map(t => [t.date, t.amount.toFixed(2), t.description, catById(t.category_id)?.name || '', memberName(t.paid_by), t.split, t.note, t.source].map(q).join(','))];
  const blob = new Blob([lines.join('\n')], { type: 'text/csv' });
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: `bubget-backup-${todayISO()}.csv` });
  document.body.appendChild(a); a.click(); a.remove();
  toast('Backup downloaded 💾');
}

boot();
