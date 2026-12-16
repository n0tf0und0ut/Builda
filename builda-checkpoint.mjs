// Bounded working set for the shared economic reducer. Individual entity rows and
// the small control record are authenticated independently; no whole-book snapshot.
import { applyRow, newBooks, reportBooks, BuildaError, stockRiskDate } from './builda-engine.mjs';
import { seal, unsealAuthenticated as unseal } from './builda-crypto.mjs';

const encoder = new TextEncoder();
const mapNames = Object.keys(newBooks()).filter((name) => newBooks()[name] instanceof Map);
const scalarNames = ['accountCount', 'methods', 'tracked', 'firstDate', 'settings', 'delivery', 'pickup',
  'customerCreditLiability', 'loyaltyRewardPayable', 'rewardValue'];
export const atom = (admin, generation, tag, kind) => ({
  admin,
  id: 'books-v1/' + generation + '/' + tag + '/' + kind,
  created: 0,
});
const pack = (kind, v) =>
  kind === 'stockDays' ? { first: String(v.first), last: String(v.last), area: String(v.area) } : v;
export const unpack = (kind, v) =>
  kind === 'stockDays' ? { first: BigInt(v.first), last: BigInt(v.last), area: BigInt(v.area) } : v;

export async function checkpointKeys(secret, admin) {
  const material = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  return async (name) => {
    const bytes = new Uint8Array(
      await crypto.subtle.sign(
        'HMAC',
        material,
        encoder.encode(JSON.stringify(['builda-book-key/v1', admin, name])),
      ),
    );
    return Array.from(bytes, (x) => x.toString(16).padStart(2, '0')).join('');
  };
}
export const checkpointSchema = [
  'CREATE TABLE IF NOT EXISTS builda_book_cells(admin TEXT NOT NULL,gen TEXT NOT NULL,tag TEXT NOT NULL,kind TEXT NOT NULL,ord TEXT NOT NULL,body TEXT NOT NULL,PRIMARY KEY(admin,gen,tag,kind)) WITHOUT ROWID',
  'CREATE INDEX IF NOT EXISTS builda_cell_order ON builda_book_cells(admin,gen,kind,ord,tag)',
  'CREATE TABLE IF NOT EXISTS builda_book_docs(admin TEXT NOT NULL,gen TEXT NOT NULL,kind TEXT NOT NULL,day TEXT NOT NULL,pos INTEGER NOT NULL,body TEXT NOT NULL,PRIMARY KEY(admin,gen,kind,day,pos)) WITHOUT ROWID',
  'CREATE TABLE IF NOT EXISTS builda_book_gc(admin TEXT NOT NULL,gen TEXT NOT NULL,PRIMARY KEY(admin,gen)) WITHOUT ROWID',
  'CREATE TABLE IF NOT EXISTS builda_book_head(admin TEXT PRIMARY KEY,rev INTEGER NOT NULL,day TEXT NOT NULL,gen TEXT NOT NULL,control TEXT NOT NULL)',
  // A failed CAS aborts the whole D1 batch, including raw-event and checkpoint writes.
  'CREATE TABLE IF NOT EXISTS builda_book_guard(ok INTEGER NOT NULL CHECK(ok=1))',
];
export async function foldPage(db, admin, gen, key, tagOf, control, rows, today) {
  const books = newBooks();
  if (control) {
    const prior = await unseal(key, { ...atom(admin, gen, 'control', 'scalar'), event: control });
    Object.assign(books, prior);
    books.accountCount = prior.accountCount ?? prior.totals?.accounts ?? 0;
  }
  const names = new Map(),
    before = new Map();
  async function load(raw) {
    const fresh = [
      ...new Set(raw.filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim())),
    ].filter((x) => !names.has(x));
    if (!fresh.length) return;
    const tags = await Promise.all(fresh.map(tagOf));
    fresh.forEach((n, i) => names.set(n, tags[i]));
    const { results } = await db
      .prepare(
        "SELECT tag,kind,body FROM builda_book_cells WHERE admin=? AND gen=? AND kind NOT IN ('stockRiskYears','stockRiskItems') AND tag IN (SELECT value FROM json_each(?))",
      )
      .bind(admin, gen, JSON.stringify(tags))
      .all();
    await Promise.all(
      results.map(async (r) => {
        const [name, value] = await unseal(key, { ...atom(admin, gen, r.tag, r.kind), event: r.body });
        books[r.kind].set(name, unpack(r.kind, value));
        before.set(r.kind + ':' + r.tag, JSON.stringify(value));
      }),
    );
  }
  const refs = [];
  for (const { event: e } of rows)
    refs.push(
      e.name,
      e.account,
      e.to,
      e.product,
      e.customer,
      e.supplier,
      e.sale,
      e.payable,
      e.feedback,
      e.decision,
      e.expenseAccount,
      e.date?.slice(0, 7),
      e.period,
    );
  await load(refs);
  const indirect = [];
  for (const sale of books.sales.values()) indirect.push(sale.customer, sale.product);
  for (const receipt of books.receivables.values()) indirect.push(receipt.customer);
  await load(indirect);
  const indexStock = !control || books.stockRiskVersion === 1;
  const stockBefore = new Map([...books.products].map(([name, product]) => [name, stockRiskDate(product)]));
  const totals = books.totals ?? {
    personalAR: 0,
    businessAR: 0,
    personalAP: 0,
    businessAP: 0,
    everDebt: false,
    hadJournal: false,
  };
  const days = new Map(),
    docs = [],
    birth = new Map();
  let ordinal = '';
  for (const kind of mapNames) {
    const map = books[kind],
      set = map.set.bind(map);
    map.set = (name, value) => {
      if (!map.has(name)) birth.set(kind + '|' + name, ordinal);
      return set(name, value);
    };
  }
  const bump = (k, delta) => {
    const value = (totals[k] ?? 0) + delta;
    if (!Number.isSafeInteger(value)) throw new BuildaError('Value exceeds supported precision.');
    totals[k] = value;
  };

  for (const row of rows) {
    const e = row.event;
    ordinal = e.date + '|' + String(row.seq).padStart(16, '0');
    const start = books.journal.length;
    if (totals.drawMonth !== e.date.slice(0, 7)) {
      totals.drawMonth = e.date.slice(0, 7);
      totals.draw = 0;
    }
    applyRow(books, row, today);
    if (e.kind === 'debt' || e.kind === 'borrow') {
      const [d, c = ''] = e.amount.split('.');
      bump('originalDebt', Number(d) * 100 + Number(c.padEnd(2, '0')));
    }
    if (e.kind === 'account') {
      bump('accounts', 1);
      if (e.domain === 'business') bump('businessAccounts', 1);
    }
    if (e.kind === 'demand') bump('demand', 1);
    if (e.kind === 'customerFeedback') {
      bump('feedback', 1);
      bump(e.feedbackType, 1);
    }
    if (e.kind === 'resolveFeedback') bump('resolved', 1);

    const entry = books.journal[start];
    for (const line of entry?.lines ?? []) {
      const delta = line.debit - line.credit;
      if (line.group === 'Cash') bump(line.domain + 'Cash', delta);
      if (line.group === 'Asset') bump(line.domain + 'Assets', delta);
      if (line.group === 'Debt') bump(line.domain + 'Debt', -delta);
      if (line.group === 'Revenue') bump('revenue', -delta);
      if (['Revenue', 'Expense', 'Gain or loss'].includes(line.group) && line.domain === 'business')
        bump('profit', -delta);
      if (e.kind === 'transfer' && line.domain === 'business' && line.group === 'Equity')
        bump('draw', delta);
      if (line.group === 'Receivable') bump(line.domain + 'AR', delta);
      if (line.group === 'Payable') bump(line.domain + 'AP', -delta);
    }
    totals.everDebt ||= books.tracked.debt > 0;
    totals.hadJournal ||= !!entry;
    days.set(row.event.date, {
      date: row.event.date,
      cash: books.tracked.businessCash,
      debt: books.tracked.debt,
      payables: totals.businessAP,
      hadDebt: totals.everDebt,
      settings: books.settings,
      revenue: totals.revenue ?? 0,
      profit: totals.profit ?? 0,
    });
  }
  // The same checked arithmetic as the reference report must succeed before a revision becomes visible.
  reportBooks(books, today, { totals, history: [] });
  const order = new Map(rows.map((r) => [r.id, r.seq]));
  async function doc(kind, day, pos, value) {
    docs.push({ kind, day, pos, body: await seal(key, atom(admin, gen, day + '/' + pos, kind), value) });
  }
  for (const kind of ['journal', 'movements', 'batches', 'observations'])
    for (const item of books[kind]) await doc(kind, item.date, order.get(item.id), item);
  for (const [day, value] of days) await doc('day', day, 0, value);

  const changes = [];
  for (const kind of mapNames)
    for (const [name, v] of books[kind]) {
      const tag = names.get(name) ?? (await tagOf(name));
      names.set(name, tag);
      const value = pack(kind, v);
      if (before.get(kind + ':' + tag) === JSON.stringify(value)) continue;
      changes.push({
        tag,
        kind,
        ord: kind === 'months' ? name : (birth.get(kind + '|' + name) ?? ordinal),
        body: await seal(key, atom(admin, gen, tag, kind), [name, value]),
      });
    }
  if (indexStock) {
    // Calendar-year cells keep counts away from the SKU list. Only touched age buckets are rewritten.
    const deltas = new Map();
    function changeStock(date, amount) {
      if (!date) return;
      const year = date.slice(0, 4), day = date.slice(5);
      if (!deltas.has(year)) deltas.set(year, new Map());
      const days = deltas.get(year);
      days.set(day, (days.get(day) ?? 0) + amount);
    }
    for (const [name, product] of books.products) {
      const old = stockBefore.get(name), curr = stockRiskDate(product);
      if ((old ?? null) === curr) continue;
      changeStock(old, -1);
      changeStock(curr, 1);
      const kind = 'stockRiskItems', tag = await tagOf('stock-risk-item/' + name);
      changes.push({tag, kind, ord: curr ?? '', body:await seal(key, atom(admin, gen, tag, kind), [name, curr])});
    }
    if (deltas.size) {
      const { results } = await db.prepare(
        "SELECT ord,tag,body FROM builda_book_cells WHERE admin=? AND gen=? AND kind='stockRiskYears' AND ord IN (SELECT value FROM json_each(?))"
      ).bind(admin, gen, JSON.stringify([...deltas.keys()])).all();
      const bins = new Map(await Promise.all(results.map(async r => [r.ord,
        (await unseal(key, {...atom(admin, gen, r.tag, 'stockRiskYears'), event:r.body}))[1]
      ])));
      for (const [year, days] of deltas) {
        if (![...days.values()].some(Boolean)) continue;
        const bucket = bins.get(year) ?? {};
        for (const [day, delta] of days) {
          const count = (bucket[day] ?? 0) + delta;
          if (!Number.isSafeInteger(count) || count < 0) throw new BuildaError('Invalid stock risk projection.');
          if (count) bucket[day] = count;
          else delete bucket[day];
        }
        const tag = await tagOf('stock-risk/' + year), kind = 'stockRiskYears';
        changes.push({tag, kind, ord:year, body:await seal(key, atom(admin, gen, tag, kind), [year, bucket])});
      }
    }
  }
  const next = Object.fromEntries(scalarNames.map((k) => [k, books[k]]));
  if (indexStock) next.stockRiskVersion = 1;
  next.totals = totals;
  return { changes, docs, control: await seal(key, atom(admin, gen, 'control', 'scalar'), next) };
}
export function writePage(db, admin, gen, changes, docs = []) {
  // Restrict each SQL binding to a bounded portion of this page.
  const statements = [];
  for (let i = 0; i < changes.length; i += 16)
    statements.push(
      db
        .prepare(
          `INSERT INTO builda_book_cells
 SELECT ?,?,json_extract(value,'$.tag'),json_extract(value,'$.kind'),json_extract(value,'$.ord'),json_extract(value,'$.body') FROM json_each(?) WHERE true ON CONFLICT(admin,gen,tag,kind) DO UPDATE SET body=excluded.body,
 ord=CASE WHEN excluded.kind='stockRiskItems' THEN excluded.ord ELSE builda_book_cells.ord END`,
        )
        .bind(admin, gen, JSON.stringify(changes.slice(i, i + 16))),
    );
  for (let i = 0; i < docs.length; i += 32)
    statements.push(
      db
        .prepare(
          `INSERT OR REPLACE INTO builda_book_docs
 SELECT ?,?,json_extract(value,'$.kind'),json_extract(value,'$.day'),json_extract(value,'$.pos'),json_extract(value,'$.body') FROM json_each(?)`,
        )
        .bind(admin, gen, JSON.stringify(docs.slice(i, i + 32))),
    );
  return statements;
}
