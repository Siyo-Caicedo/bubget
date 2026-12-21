// Runs on GitHub Actions (free). Two jobs:
//   node weekly-summary.mjs keepalive  -> touches the database so Supabase doesn't pause it
//   node weekly-summary.mjs weekly     -> sends the weekly summary notification to both phones
import { createClient } from '@supabase/supabase-js';
import webpush from 'web-push';

const { SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT } = process.env;
if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) throw new Error('Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY secret');
const db = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
const mode = process.argv[2] || 'weekly';
const TZ = 'Australia/Sydney';

const money = n => new Intl.NumberFormat('en-AU', { style: 'currency', currency: 'AUD', maximumFractionDigits: 0 }).format(Math.round(n));
const sydneyDate = (d = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(d); // YYYY-MM-DD

async function keepalive() {
  const { error } = await db.from('heartbeat').upsert({ id: 1, at: new Date().toISOString() });
  if (error) throw error;
  console.log('Database pinged at', new Date().toISOString());
}

async function weekly() {
  if (!VAPID_PUBLIC_KEY || !VAPID_PRIVATE_KEY) throw new Error('Missing VAPID keys');
  webpush.setVapidDetails(VAPID_SUBJECT || 'mailto:bubget@example.com', VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY);
  const today = sydneyDate();
  const weekAgo = sydneyDate(new Date(Date.now() - 7 * 864e5));
  const month = today.slice(0, 7);
  const [y, m] = month.split('-').map(Number);
  const daysInMonth = new Date(y, m, 0).getDate();
  const day = +today.slice(8, 10);
  const pace = day / daysInMonth;

  const { data: households, error } = await db.from('households').select('id');
  if (error) throw error;
  for (const hh of households) {
    const [{ data: cats }, { data: allTx }, { data: subs }] = await Promise.all([
      db.from('categories').select('*').eq('household_id', hh.id),
      db.from('transactions').select('*').eq('household_id', hh.id).gte('date', `${month}-01`.localeCompare(weekAgo) < 0 ? `${month}-01` : weekAgo),
      db.from('push_subscriptions').select('*').eq('household_id', hh.id),
    ]);
    if (!subs?.length) continue;
    const kind = Object.fromEntries(cats.map(c => [c.id, c.kind]));
    const isSpend = t => t.split !== 'settle' && (t.category_id ? kind[t.category_id] === 'spend' : +t.amount < 0);
    const spentOf = list => -list.filter(isSpend).reduce((a, t) => a + +t.amount, 0);
    const tx = (allTx || []).filter(t => !t.personal_of); // personal spending isn't part of the shared budget
    const week = tx.filter(t => t.date > weekAgo && t.date <= today);
    const mtd = tx.filter(t => t.date.startsWith(month));
    const budget = cats.filter(c => c.kind === 'spend').reduce((a, c) => a + +c.monthly_budget, 0);
    const spentMonth = spentOf(mtd);
    const left = budget - spentMonth;
    const ratio = budget > 0 ? spentMonth / budget : 0;
    const status = budget <= 0 ? '' : ratio > 1 ? '😬 Over budget' : ratio > pace + 0.08 ? '👀 A bit fast' : '👍 On track';
    const byCat = {};
    for (const t of week.filter(isSpend)) if (t.category_id) byCat[t.category_id] = (byCat[t.category_id] || 0) - +t.amount;
    const top = Object.entries(byCat).sort((a, b) => b[1] - a[1]).slice(0, 2)
      .map(([id, v]) => { const c = cats.find(x => x.id === id); return `${c.emoji} ${c.name} ${money(v)}`; });
    const unsorted = mtd.filter(t => !t.category_id && t.split !== 'settle').length;

    const title = `This week: ${money(spentOf(week))} spent ${status ? status.split(' ')[0] : ''}`.trim();
    const parts = [];
    if (budget > 0) parts.push(left >= 0 ? `${status}: ${money(left)} left this month, ${daysInMonth - day} days to go.` : `${status} by ${money(-left)} this month.`);
    if (top.length) parts.push(`Most on ${top.join(', ')}.`);
    if (unsorted) parts.push(`${unsorted} need a category.`);
    const outside = cats.filter(c => c.paid_outside && c.kind === 'spend' && +c.monthly_budget > 0);
    if (outside.length && !mtd.some(t => (t.import_hash || '').startsWith(`outside:${month}:`)))
      parts.push(`🏦 Tick off ${outside.map(c => c.name.toLowerCase()).join(', ')} once they're paid.`);
    const payload = JSON.stringify({ title, body: parts.join(' ') || 'Tap to see your week.', url: './' });

    for (const s of subs) {
      try {
        await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload, { TTL: 60 * 60 * 24 });
        console.log('Sent to one device');
      } catch (e) {
        console.warn('Push failed', e.statusCode);
        if (e.statusCode === 404 || e.statusCode === 410) await db.from('push_subscriptions').delete().eq('id', s.id);
      }
    }
  }
}

await keepalive();
if (mode === 'weekly') await weekly();
