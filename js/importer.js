// Bank file parsing, duplicate detection and auto-categorising.
// Pure functions only (no DOM, no Supabase) so they can be tested on their own.

// ---------- CSV ----------------------------------------------------------
export function parseCSV(text) {
  text = text.replace(/^\uFEFF/, '');
  const firstLine = text.split(/\r?\n/, 1)[0] || '';
  const delim = [',', ';', '\t'].map(d => [d, firstLine.split(d).length]).sort((a, b) => b[1] - a[1])[0][0];
  const rows = [];
  let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; }
      else cell += c;
    } else if (c === '"') q = true;
    else if (c === delim) { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += c;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows.map(r => r.map(s => s.trim())).filter(r => r.some(s => s !== ''));
}

// ---------- Values ---------------------------------------------------------
const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 };
const pad = n => String(n).padStart(2, '0');
const iso = (y, m, d) => {
  if (y < 100) y += 2000;
  if (!(m >= 1 && m <= 12 && d >= 1 && d <= 31 && y > 1990 && y < 2100)) return null;
  return `${y}-${pad(m)}-${pad(d)}`;
};

// order: 'dmy' (Australian default) or 'mdy'
export function parseDate(v, order = 'dmy') {
  if (v == null || v === '') return null;
  if (v instanceof Date && !isNaN(v)) return iso(v.getFullYear(), v.getMonth() + 1, v.getDate());
  if (typeof v === 'number' && v > 20000 && v < 80000) { // Excel serial date
    const d = new Date(Math.round((v - 25569) * 86400000));
    return iso(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
  }
  const s = String(v).trim();
  let m;
  if ((m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/))) return iso(+m[1], +m[2], +m[3]);
  if ((m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})\b/))) {
    return order === 'mdy' ? iso(+m[3], +m[1], +m[2]) : iso(+m[3], +m[2], +m[1]);
  }
  if ((m = s.match(/^(\d{1,2})[\s-]([A-Za-z]{3,4})[a-z]*[\s-,]+(\d{2,4})/))) {
    const mo = MONTHS[m[2].toLowerCase()];
    return mo ? iso(+m[3], mo, +m[1]) : null;
  }
  if ((m = s.match(/^([A-Za-z]{3,4})[a-z]*\s+(\d{1,2}),?\s+(\d{4})/))) {
    const mo = MONTHS[m[1].toLowerCase()];
    return mo ? iso(+m[3], mo, +m[2]) : null;
  }
  return null;
}

export function parseAmount(v) {
  if (v == null || v === '') return null;
  if (typeof v === 'number') return isFinite(v) ? v : null;
  let s = String(v).trim();
  if (!s) return null;
  let neg = false;
  if (/^\(.*\)$/.test(s)) { neg = true; s = s.slice(1, -1); }
  if (/\bDR\b/i.test(s)) neg = true;
  s = s.replace(/\b(CR|DR|AUD)\b/gi, '').replace(/[$,\s]/g, '');
  if (s.endsWith('-')) { neg = true; s = s.slice(0, -1); }
  if (!/^[+-]?\d*\.?\d+$/.test(s)) return null;
  const n = parseFloat(s);
  return neg ? -Math.abs(n) : n;
}

// ---------- Column detection -------------------------------------------------
const H = {
  date: /^(transaction |posted |posting )?date$|^date|date$/i,
  desc: /description|narrative|details|merchant|payee|memo|particulars|reference|transaction$/i,
  debit: /debit|withdraw|money out|paid out|spent/i,
  credit: /credit|deposit|money in|paid in|received/i,
  amount: /amount|value/i,
  balance: /balance/i,
};

function detectDateOrder(values) {
  let dmy = 0, mdy = 0;
  for (const v of values) {
    const m = String(v ?? '').match(/^(\d{1,2})[-/.](\d{1,2})[-/.]\d{2,4}/);
    if (!m) continue;
    if (+m[1] > 12) dmy++;
    if (+m[2] > 12) mdy++;
  }
  return mdy > dmy ? 'mdy' : 'dmy';
}

export function detectMapping(rows) {
  const top = rows.slice(0, 12);
  let headerIdx = -1;
  for (let i = 0; i < top.length; i++) {
    const cells = top[i].map(c => String(c ?? ''));
    const hits = cells.filter(c => c.length < 40 && Object.values(H).some(r => r.test(c))).length;
    const hasDateValue = cells.some(c => parseDate(c));
    if (hits >= 2 && !hasDateValue) { headerIdx = i; break; }
  }
  const map = { headerRow: headerIdx, date: -1, desc: -1, amount: -1, debit: -1, credit: -1, order: 'dmy' };
  const body = rows.slice(headerIdx + 1);
  const width = Math.max(...rows.slice(0, 50).map(r => r.length));

  if (headerIdx >= 0) {
    const hdr = rows[headerIdx].map(c => String(c ?? '').trim());
    const find = (re, not = []) => hdr.findIndex((h, i) => re.test(h) && !not.includes(i) && !H.balance.test(h));
    map.date = find(H.date);
    map.debit = find(H.debit);
    map.credit = find(H.credit, [map.debit]);
    map.amount = hdr.findIndex((h, i) => H.amount.test(h) && i !== map.debit && i !== map.credit && !H.balance.test(h));
    // Prefer "details"/"description"/"narrative" over "merchant name" etc.
    const pref = hdr.findIndex((h, i) => /description|narrative|details/i.test(h) && i !== map.date);
    map.desc = pref >= 0 ? pref : find(H.desc, [map.date, map.amount, map.debit, map.credit]);
    if (map.amount >= 0 && map.debit >= 0 && map.credit >= 0) map.amount = -1; // separate columns win
  }

  // Fill anything still missing by looking at the values themselves.
  const sample = body.slice(0, 40);
  const score = (col, fn) => sample.filter(r => fn(r[col])).length / Math.max(1, sample.length);
  const used = () => [map.date, map.desc, map.amount, map.debit, map.credit];
  if (map.date < 0) {
    for (let c = 0; c < width; c++) if (score(c, v => parseDate(v)) > 0.8) { map.date = c; break; }
  }
  if (map.amount < 0 && (map.debit < 0 || map.credit < 0)) {
    for (let c = 0; c < width; c++) {
      if (used().includes(c)) continue;
      if (score(c, v => parseAmount(v) !== null) > 0.8) { map.amount = c; break; } // first numeric column; balance is usually later
    }
  }
  if (map.desc < 0) {
    let best = -1, bestLen = 0;
    for (let c = 0; c < width; c++) {
      if (used().includes(c)) continue;
      const vals = sample.map(r => String(r[c] ?? '')).filter(v => v && parseAmount(v) === null && !parseDate(v));
      const avg = vals.reduce((a, v) => a + v.length, 0) / Math.max(1, sample.length);
      if (avg > bestLen) { bestLen = avg; best = c; }
    }
    map.desc = best;
  }
  if (map.date >= 0) map.order = detectDateOrder(body.map(r => r[map.date]));
  map.ok = map.date >= 0 && map.desc >= 0 && (map.amount >= 0 || map.debit >= 0 || map.credit >= 0);
  return map;
}

export function rowsToTransactions(rows, map) {
  const out = [], bad = [];
  rows.slice(map.headerRow + 1).forEach((r, i) => {
    const date = parseDate(r[map.date], map.order);
    let amount = null;
    if (map.amount >= 0) amount = parseAmount(r[map.amount]);
    if (amount === null && (map.debit >= 0 || map.credit >= 0)) {
      const d = map.debit >= 0 ? parseAmount(r[map.debit]) : null;
      const c = map.credit >= 0 ? parseAmount(r[map.credit]) : null;
      if (d) amount = -Math.abs(d);
      else if (c) amount = Math.abs(c);
      else if (d === 0 || c === 0) amount = 0;
    }
    const description = String(r[map.desc] ?? '').replace(/\s+/g, ' ').trim();
    if (!date || amount === null || amount === 0) { bad.push(i); return; }
    out.push({ date, amount: Math.round(amount * 100) / 100, description });
  });
  return { txns: out, skipped: bad.length };
}

// ---------- Duplicate detection ------------------------------------------------
export function normalizeDesc(d) {
  return String(d || '').toUpperCase()
    .replace(/VALUE DATE:?\s*\S+/g, ' ')
    .replace(/\bDATE\s+\d{1,2}\s+[A-Z]{3,9}\s+\d{2,4}/g, ' ')
    .replace(/\bRECEIPT\s*\d*/g, ' ')
    .replace(/\bCARD\s*(NO\.?\s*)?X+\d+/g, ' ')
    .replace(/\bX{2,}\d+/g, ' ')
    .replace(/\b(VISA|EFTPOS|DEBIT CARD|CARD|POS|PURCHASE|AUTHORISATION|TAP AND PAY|APPLE PAY|GOOGLE PAY|DIRECT DEBIT|RETURN)\b/g, ' ')
    .replace(/\b(AUS|AU|NSW|NS|VIC|QLD|WA|SA|TAS|ACT|NT)\b/g, ' ')
    .replace(/\d{3,}/g, ' ')
    .replace(/X{3,}/g, ' ')
    .replace(/[^A-Z0-9&' ]+/g, ' ')
    .replace(/\s+/g, ' ').trim()
    .replace(/^((IN|AT|TO|-)\s+)+/, '');
}

async function sha(s) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(buf)].slice(0, 16).map(b => b.toString(16).padStart(2, '0')).join('');
}

// Same date + amount + description => same hash. Identical lines on the same day
// (two $5 coffees) get a running number so both are kept.
export async function addHashes(txns) {
  const seen = new Map();
  for (const t of txns) {
    const base = `${t.date}|${t.amount.toFixed(2)}|${String(t.description).toUpperCase().replace(/\s+/g, ' ')}`;
    const n = (seen.get(base) || 0) + 1;
    seen.set(base, n);
    t.import_hash = await sha(`${base}|${n}`);
  }
  return txns;
}

// ---------- Auto-categorising --------------------------------------------------
const FILLER = new Set(['RECEIPT', 'IN', 'DEPOSIT', 'ONLINE', 'DEBIT', 'CREDIT', 'TO', 'FROM', 'DATE', 'THE', 'EFT', 'INTERNET', 'MOBILE', 'BANKING', 'WITHDRAWAL', 'DD', 'REF']);
const TWO_WORD = new Set(['UBER', 'PAYPAL', 'SQ', 'SP', 'ZLR', 'LS', 'SMP', 'TRANSFER', 'PAYMENT', 'BPAY', 'OSKO', 'FAST', 'DIRECT']);

// Suggest the word(s) to remember for "always put X in this category".
export function merchantKey(desc) {
  let words = normalizeDesc(desc).split(' ').filter(Boolean);
  while (words.length > 1 && (FILLER.has(words[0]) || words[0].length <= 1)) words.shift();
  if (!words.length) return '';
  if (TWO_WORD.has(words[0]) || words[0].length <= 2) return words.slice(0, 2).join(' ');
  return words[0];
}

// Built-in guesses for common Australian merchants. Category names must match.
export const BUILTIN_RULES = [
  // More specific categories first; a rule is skipped if that category doesn't exist.
  ['Car loan', ['CAR LOAN', 'AUTO LOAN', 'VEHICLE LOAN', 'MONEY3', 'FINANCE ONE', 'PLENTI', 'CAR FINANCE']],
  ['Rego', ['SERVICE NSW', 'SERVICENSW', 'RMS', 'REGO', 'VICROADS', 'REGISTRATION']],
  ['Car insurance', ['CAR INSURANCE', 'MOTOR INSURANCE', 'CTP', 'GREEN SLIP', 'YOUI', 'BUDGET DIRECT']],
  ['Home insurance', ['HOME INSURANCE', 'HOME AND CONTENTS', 'CONTENTS INSURANCE']],
  ['Council rates', ['COUNCIL', 'RATES']],
  ['Water', ['SYDNEY WATER', 'YARRA VALLEY WATER', 'GREATER WESTERN WATER', 'SOUTH EAST WATER', 'HUNTER WATER', 'WATER']],
  ['Electricity', ['AGL', 'ORIGIN', 'ENERGYAUSTRALIA', 'ENERGY AUSTRALIA', 'RED ENERGY', 'ALINTA', 'POWERSHOP', 'LUMO', 'MOMENTUM ENERGY', 'GLOBIRD', 'ELECTRICITY']],
  ['Gas', ['JEMENA', 'GAS']],
  ['Internet', ['TPG', 'AUSSIE BROADBAND', 'IINET', 'SUPERLOOP', 'LEAPTEL', 'TANGERINE', 'SPINTEL', 'NBN', 'INTERNET']],
  ['Phone', ['TELSTRA', 'OPTUS', 'VODAFONE', 'BELONG', 'AMAYSIM', 'BOOST', 'FELIX', 'LEBARA', 'ALDI MOBILE']],
  ['Streaming', ['NETFLIX', 'SPOTIFY', 'DISNEY', 'STAN', 'BINGE', 'KAYO', 'YOUTUBE', 'PRIME VIDEO', 'PARAMOUNT', 'FOXTEL', 'APPLE MUSIC']],
  ['Apps & cloud', ['APPLE.COM', 'APPLE COM', 'ICLOUD', 'GOOGLE STORAGE', 'GOOGLE ONE', 'CHATGPT', 'OPENAI', 'CLAUDE', 'MICROSOFT', 'DROPBOX', 'RING']],
  ['Gym', ['FITNESS PASSPORT', 'ANYTIME FITNESS', 'FITNESS FIRST', 'SNAP FITNESS', 'F45', 'GYM', 'FITNESS']],
  ['Deposit mortgage', ['DEPOSIT LOAN']],
  ['Mortgage', ['MORTGAGE', 'HOME LOAN', 'HOMELOAN']],
  ['Joint savings', ['TO SAVINGS', 'GOAL SAVER', 'NETBANK SAVER']],
  ['Groceries', ['WOOLWORTHS', 'COLES', 'ALDI', 'IGA', 'HARRIS FARM', 'COSTCO', 'FOODWORKS', 'BUTCHER', 'BAKERY', 'BAKERS DELIGHT', 'FRUIT']],
  ['Eating out', ['UBER EATS', 'MENULOG', 'DOORDASH', 'MCDONALDS', 'MCDONALD', 'KFC', 'HUNGRY JACKS', 'GUZMAN', 'DOMINOS', 'CAFE', 'CAFFE', 'COFFEE', 'ESPRESSO', 'SUSHI', 'PIZZA', 'RESTAURANT', 'GRILL\'D', 'NANDOS', 'BAR']],
  ['Transport', ['OPAL', 'MYKI', 'TRANSPORTFORNSW', 'TRANSPORT FOR NSW', 'UBER TRIP', 'UBER *TRIP', 'DIDI', 'LINKT', 'E-TOLL', 'ETOLL', 'BP', 'AMPOL', 'SHELL', 'CALTEX', '7-ELEVEN', '7 ELEVEN', 'UNITED PETROL', 'METRO PETROL', 'PARKING', 'WILSON PARKING', 'SECURE PARKING']],
  // Older default category names, used only if the ones above don't exist.
  ['Bills', ['AGL', 'ORIGIN', 'ENERGYAUSTRALIA', 'RED ENERGY', 'ALINTA', 'SYDNEY WATER', 'TELSTRA', 'OPTUS', 'VODAFONE', 'TPG', 'AUSSIE BROADBAND', 'BELONG', 'AMAYSIM', 'NRMA', 'AAMI', 'ALLIANZ', 'BUDGET DIRECT', 'COUNCIL', 'STRATA', 'RENT']],
  ['Home & garden', ['BUNNINGS', 'IKEA', 'MITRE 10', 'TEMPLE & WEBSTER', 'FANTASTIC FURNITURE', 'NURSERY', 'PLUMBING', 'ELECTRICAL', 'CLEANING']],
  ['Baby', ['BABY BUNTING', 'BABY', 'NAPPY', 'CHILDCARE', 'DAYCARE', 'KIDS']],
  ['Health', ['CHEMIST', 'PRICELINE', 'PHARMACY', 'MEDICAL', 'DENTAL', 'DOCTOR', 'MEDIBANK', 'BUPA', 'HCF', 'NIB', 'PHYSIO', 'HOSPITAL', 'PATHOLOGY', 'FITNESS', 'GYM']],
  ['Shopping', ['KMART', 'TARGET', 'BIG W', 'MYER', 'DAVID JONES', 'AMAZON', 'JB HI', 'JB HI-FI', 'HARVEY NORMAN', 'OFFICEWORKS', 'UNIQLO', 'COTTON ON', 'EBAY', 'TEMU', 'SHEIN']],
  ['Fun', ['HOYTS', 'EVENT CINEMA', 'TICKETEK', 'TICKETMASTER', 'STEAM', 'PLAYSTATION', 'XBOX', 'NINTENDO']],
  ['Subscriptions', ['NETFLIX', 'SPOTIFY', 'DISNEY', 'STAN', 'BINGE', 'KAYO', 'YOUTUBE', 'APPLE.COM', 'APPLE COM', 'ICLOUD', 'GOOGLE STORAGE', 'PRIME VIDEO', 'PARAMOUNT', 'CHATGPT', 'OPENAI', 'CLAUDE']],
  ['Income', ['SALARY', 'PAYROLL', 'WAGES', 'PAY', 'INTEREST', 'CENTRELINK', 'SERVICES AUSTRALIA', 'TAX REFUND', 'ATO']],
  ['Transfers', ['TRANSFER', 'TFR', 'INTERNAL', 'CREDIT CARD PAYMENT', 'PAYMENT THANK YOU', 'OSKO PAYMENT TO', 'SAVINGS']],
];

const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const wordCache = new Map();
function hasWord(text, w) {
  w = w.trim();
  let re = wordCache.get(w);
  if (!re) { re = new RegExp('(^|[^A-Z0-9])' + esc(w) + '($|[^A-Z0-9])'); wordCache.set(w, re); }
  return re.test(text);
}

// rules: [{pattern, category_id}] learned from you; categories: [{id, name, kind}]
export function categorize(t, rules, categories) {
  const desc = ' ' + normalizeDesc(t.description) + ' ';
  const raw = ' ' + String(t.description || '').toUpperCase() + ' ';
  let best = null;
  for (const r of rules) {
    const p = String(r.pattern || '').toUpperCase().trim();
    if (p && (desc.includes(p) || raw.includes(p)) && (!best || p.length > best.p.length)) best = { p, id: r.category_id };
  }
  if (best) return best.id;
  const byName = new Map(categories.map(c => [c.name.toLowerCase(), c]));
  for (const [name, words] of BUILTIN_RULES) {
    const cat = byName.get(name.toLowerCase());
    if (!cat) continue;
    if (cat.kind === 'income' && t.amount < 0) continue;
    if (words.some(w => hasWord(raw, w) || hasWord(desc, w))) return cat.id;
  }
  if (t.amount > 0) return byName.get('income')?.id ?? null;
  return null;
}
