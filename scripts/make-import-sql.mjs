// Turns a bank CSV into SQL for the Supabase SQL Editor (used by the weekly folder check).
// Usage: node scripts/make-import-sql.mjs <file.csv> <member-user-id>
// Duplicates are skipped by the database (same hashes as the in-app importer).
import * as I from '../js/importer.js';
import fs from 'fs';
const [file, userId] = process.argv.slice(2);
const rows = I.parseCSV(fs.readFileSync(file, 'utf8'));
const map = I.detectMapping(rows);
if (!map.ok) throw new Error('Could not detect columns');
const { txns } = I.rowsToTransactions(rows, map);
await I.addHashes(txns);
const q = s => s == null ? 'null' : `'${String(s).replace(/'/g, "''")}'`;
const vals = txns.map(t => `(${q(t.date)}, ${t.amount}, ${q(t.description)}, ${q(t.import_hash)})`).join(',\n');
// Categories: learned rules first, then built-in guesses (resolved in SQL against the live data).
const guesses = txns.map(t => [t.import_hash, I.categorize(t, [], I.BUILTIN_RULES.map(([n]) => ({ id: n, name: n, kind: n === 'Income' ? 'income' : n === 'Transfers' ? 'ignore' : 'spend' })))]);
const gvals = guesses.map(([h, c]) => `(${q(h)}, ${q(c)})`).join(',\n');
console.log(`with v(d, a, descr, h) as (values\n${vals}\n),
g(h, cat) as (values\n${gvals}\n),
m as (select household_id from public.members where user_id = ${q(userId)}),
ins as (
  insert into public.transactions(household_id, date, amount, description, category_id, paid_by, split, source, import_hash)
  select m.household_id, v.d::date, v.a, v.descr,
    coalesce(
      (select r.category_id from public.rules r where r.household_id = m.household_id
         and upper(v.descr) like '%' || r.pattern || '%' order by length(r.pattern) desc limit 1),
      (select c.id from public.categories c where c.household_id = m.household_id and c.name = g.cat)),
    null, 'half', 'import', v.h
  from v join g using (h) cross join m
  on conflict (household_id, import_hash) do nothing
  returning category_id
)
select count(*) as added, count(category_id) as sorted from ins;`);
