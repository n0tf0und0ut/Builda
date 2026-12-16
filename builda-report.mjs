import { effectiveEvent, hasVerifiedCashStatements, newBooks, reportBooks, productMetric, monthSummary, BuildaError, stockRiskInsight } from './builda-engine.mjs';
import { atom, unpack } from './builda-checkpoint.mjs';
import { milestoneObserver } from './builda-progression.mjs';
import { unseal as readEvent, unsealAuthenticated as unseal } from './builda-crypto.mjs';

const storedDocs = new Set(['journal', 'batches', 'movements', 'observations', 'day']);
const collections = new Set([
  ...Object.keys(newBooks()).filter((k) => newBooks()[k] instanceof Map),
  ...storedDocs,
]);
export async function projectionPage(db, admin, gen, key, kind, cursor = '', limit = 100) {
  if (!collections.has(kind)) throw Error('Invalid projection collection');
  const doc = storedDocs.has(kind);
  let first = '',
    second = doc ? 0 : '';
  if (cursor) {
    let pair;
    try {
      pair = JSON.parse(cursor);
    } catch {}
    if (
      !Array.isArray(pair) ||
      pair.length !== 2 ||
      typeof pair[0] !== 'string' ||
      (doc ? !Number.isSafeInteger(pair[1]) : typeof pair[1] !== 'string')
    )
      throw new BuildaError('Invalid collection cursor.');
    [first, second] = pair;
  }
  const query = doc
    ? 'SELECT day,pos,body FROM builda_book_docs WHERE admin=? AND gen=? AND kind=? AND (day,pos)>(?,?) ORDER BY day,pos LIMIT ?'
    : 'SELECT ord,tag,body FROM builda_book_cells WHERE admin=? AND gen=? AND kind=? AND (ord,tag)>(?,?) ORDER BY ord,tag LIMIT ?';
  const { results } = await db.prepare(query).bind(admin, gen, kind, first, second, limit).all();
  const values = await Promise.all(
    results.map(async (r) => {
      const v = await unseal(key, {
        ...atom(admin, gen, doc ? r.day + '/' + r.pos : r.tag, kind),
        event: r.body,
      });
      return doc ? v : [v[0], unpack(kind, v[1])];
    }),
  );
  const r = results.at(-1);
  return {
    values,
    tags: doc ? undefined : results.map((r) => r.tag),
    next: results.length === limit ? JSON.stringify(doc ? [r.day, r.pos] : [r.ord, r.tag]) : null,
  };
}
async function each(db, admin, gen, key, kind, fn) {
  let cursor = '';
  do {
    const page = await projectionPage(db, admin, gen, key, kind, cursor, 256);
    for (const v of page.values) fn(v);
    cursor = page.next;
  } while (cursor);
}
export async function privateHistory(db, admin, key, last, before = Number.MAX_SAFE_INTEGER) {
  const { results } = await db
    .prepare(
      `SELECT r.seq,r.id,r.created,r.event,c.id AS cid,c.created AS cc,c.event AS ce
 FROM builda_events r LEFT JOIN builda_effective b ON b.id=r.id AND b.admin=r.admin
 LEFT JOIN builda_events c ON b.eff=c.seq AND c.admin=r.admin AND b.eff<>r.seq
 WHERE r.admin=? AND r.seq<=? AND r.seq<? ORDER BY r.seq DESC LIMIT 100`,
    )
    .bind(admin, last, before)
    .all();
  return Promise.all(
    results.map(async (r) => ({
      seq: r.seq,
      id: r.id,
      created: r.created,
      event: await readEvent(key, { ...r, admin }),
      ...(r.cid
        ? { effective: effectiveEvent(await readEvent(key, { admin, id: r.cid, created: r.cc, event: r.ce }), r.id) }
        : {}),
    })),
  );
}
const approvedSQL = `SELECT period,day FROM (SELECT period,day,eff,row_number() OVER(PARTITION BY period ORDER BY eff DESC) AS n
 FROM builda_effective WHERE admin=? AND period<>'') WHERE n=1 AND NOT EXISTS(SELECT 1 FROM builda_changed_month WHERE admin=? AND month<=period AND rev>=eff)`;
async function* milestonePages(db, admin, key, head, today, enabled) {
  if (!enabled) return;
  const amounts = new Map(),
    approvals = new Map();
  let transitions = [];
  const observe = milestoneObserver(
    amounts,
    (p, date) => approvals.has(p) && approvals.get(p) <= date,
    (x) => transitions.push(x),
  );
  let last,
    cursor = '';
  do {
    const page = await projectionPage(db, admin, head.gen, key, 'day', cursor, 128);
    cursor = page.next;
    const days = page.values;
    if (!cursor && (days.at(-1) ?? last) && (days.at(-1) ?? last).date !== today)
      days.push({ ...(days.at(-1) ?? last), date: today });
    const periods = new Set();
    for (const day of days.filter((d) => d.settings)) {
      const date = new Date(day.date.slice(0, 7) + '-01T00:00:00Z');
      for (let i = 0; i < 6; i++) {
        date.setUTCMonth(date.getUTCMonth() - 1);
        periods.add(date.toISOString().slice(0, 7));
      }
    }
    amounts.clear();
    approvals.clear();
    if (periods.size) {
      const list = JSON.stringify([...periods]);
      const { results } = await db
        .prepare(
          "SELECT c.tag,c.body FROM json_each(?) p CROSS JOIN builda_book_cells c WHERE c.admin=? AND c.gen=? AND c.kind='months' AND c.ord>=p.value AND c.ord<p.value||'~'",
        )
        .bind(list, admin, head.gen)
        .all();
      for (const r of results) {
        const [name, m] = await unseal(key, { ...atom(admin, head.gen, r.tag, 'months'), event: r.body });
        amounts.set(name, monthSummary(m));
      }
      const closed = await db
        .prepare(
          approvedSQL.replace(
            "AND period<>''",
            "AND period<>'' AND period IN(SELECT value FROM json_each(?))",
          ),
        )
        .bind(admin, list, admin)
        .all();
      for (const r of closed.results)
        if (hasVerifiedCashStatements(amounts.get(r.period))) approvals.set(r.period, r.day);
    }
    for (const day of days) {
      observe(day);
      last = day;
    }
    yield transitions;
    transitions = [];
  } while (cursor);
}
export async function recentMilestones(
  db,
  admin,
  key,
  head,
  today,
  enabled,
  before = Number.MAX_SAFE_INTEGER,
) {
  let values = [],
    ordinal = 0;
  for await (const batch of milestonePages(db, admin, key, head, today, enabled)) {
    values = values.concat(batch.slice(0, Math.max(0, before - ordinal))).slice(-100);
    ordinal += batch.length;
    if (ordinal >= before) break;
  }
  return { values, before: Math.max(0, Math.min(ordinal, before) - values.length) };
}
// Only requested result pages and period summaries live in the report working set.
function stockRiskCutoff(today) {
  return new Date(Date.parse(today) - 30 * 86400000).toISOString().slice(0, 10);
}
export async function stockRiskPage(db, admin, gen, key, today, cursor = '') {
  let day = '0000', tag = '';
  if (cursor) {
    const match = /^(\d{4}-\d{2}-\d{2})\|([0-9a-f]{64})$/.exec(cursor);
    if (!match) throw new BuildaError('Invalid stock risk cursor.');
    [, day, tag] = match;
  }
  const cutoff = stockRiskCutoff(today);
  if (!/^\d{4}-/.test(cutoff)) return { values: [], next: null };
  const limit = 50;
  const { results } = await db.prepare(
    "SELECT ord,tag,body FROM builda_book_cells WHERE admin=? AND gen=? AND kind='stockRiskItems' AND (ord,tag)>(?,?) AND ord<=? ORDER BY ord,tag LIMIT ?"
  ).bind(admin, gen, day, tag, cutoff, limit + 1).all();
  const page = results.slice(0, limit);
  return {
    values: await Promise.all(page.map(async row => {
      const [name, age] = await unseal(key, { ...atom(admin, gen, row.tag, 'stockRiskItems'), event: row.body });
      if (age !== row.ord) throw new BuildaError('Invalid stock risk projection.');
      return { name, since: age };
    })),
    next: results.length > limit ? page.at(-1).ord + '|' + page.at(-1).tag : null,
  };
}
async function stockRiskCount(db, admin, gen, key, today) {
  const cutoff = stockRiskCutoff(today);
  if (!/^\d{4}-/.test(cutoff)) return 0;
  let count = 0, cursor = '';
  for (;;) {
    const { results } = await db.prepare(
      "SELECT ord,tag,body FROM builda_book_cells WHERE admin=? AND gen=? AND kind='stockRiskYears' AND ord>? AND ord<=? ORDER BY ord,tag LIMIT 16"
    ).bind(admin, gen, cursor, cutoff.slice(0, 4)).all();
    for (const row of results) {
      const [year, bucket] = await unseal(key, {...atom(admin, gen, row.tag, 'stockRiskYears'), event:row.body});
      if (year !== row.ord) throw new BuildaError('Invalid stock risk projection.');
      for (const [day, n] of Object.entries(bucket)) {
        if (!/^\d{2}-\d{2}$/.test(day) || !Number.isSafeInteger(n) || n < 0)
          throw new BuildaError('Invalid stock risk projection.');
        if (year + '-' + day <= cutoff) count += n;
      }
    }
    if (results.length < 16) break;
    cursor = results.at(-1).ord;
  }
  return count;
}
export async function readReport(db, admin, key, head, today, overview) {
  const { gen, control } = head,
    books = newBooks();
  Object.assign(books, await unseal(key, { ...atom(admin, gen, 'control', 'scalar'), event: control }));
  const pages = {},
    totals = books.totals;
  const latest = await db
    .prepare(
      "SELECT tag,body FROM builda_book_cells WHERE admin=? AND gen=? AND kind='months' ORDER BY ord DESC,tag DESC LIMIT 100",
    )
    .bind(admin, gen)
    .all();
  for (const row of latest.results) {
    const [name, m] = await unseal(key, { ...atom(admin, gen, row.tag, 'months'), event: row.body });
    books.months.set(name, m);
  }
  const closures = await db
    .prepare(approvedSQL + ' ORDER BY period DESC LIMIT 100')
    .bind(admin, admin)
    .all();
  const options = { totals, approved: closures.results.map((x) => x.period).reverse(), history: [] };
  const cutoff = new Date(Date.parse(today + 'T00:00:00Z') - 6 * 86400000).toISOString().slice(0, 10);
  if (!overview) {
    for (const kind of [
      'accounts',
      'products',
      'debts',
      'receivables',
      'payables',
      'customers',
      'sales',
      'assets',
      'orders',
      'suppliers',
      'feedback',
      'decisions',
      'batches',
      'movements',
      'observations',
    ]) {
      const page = await projectionPage(db, admin, gen, key, kind);
      if (page.next) pages[kind] = page.next;
      for (const v of page.values)
        if (storedDocs.has(kind)) books[kind].push(v);
        else books[kind].set(...v);
    }
    const { results: recent } = await db
      .prepare(
        "SELECT day,pos,body FROM builda_book_docs WHERE admin=? AND gen=? AND kind='journal' ORDER BY day DESC,pos DESC LIMIT 100",
      )
      .bind(admin, gen)
      .all();
    books.journal = await Promise.all(
      recent
        .reverse()
        .map((r) => unseal(key, { ...atom(admin, gen, r.day + '/' + r.pos, 'journal'), event: r.body })),
    );
    const stats = { knownCustomers: 0, returningCustomers: 0, identifiedRevenue: 0 },
      revenue = totals.revenue ?? 0;
    let max = 0;
    await each(db, admin, gen, key, 'customers', ([, c]) => {
      stats.knownCustomers++;
      stats.returningCustomers += Number(c.sales > 1);
      stats.identifiedRevenue += c.revenue;
      max = Math.max(max, c.revenue);
    });
    options.customerStats = {
      ...stats,
      repeatCustomerRate: stats.knownCustomers ? stats.returningCustomers / stats.knownCustomers : null,
      largestCustomerRevenueShare: revenue && stats.knownCustomers ? max / revenue : null,
    };
    // The first product page and its costing integrals share the original creation order only when stock was recorded immediately.
    const tags = await db
      .prepare(
        "SELECT tag FROM builda_book_cells WHERE admin=? AND gen=? AND kind='products' ORDER BY ord,tag LIMIT 100",
      )
      .bind(admin, gen)
      .all();
    const areas = await db
      .prepare(
        "SELECT tag,body FROM builda_book_cells WHERE admin=? AND gen=? AND kind='stockDays' AND tag IN (SELECT value FROM json_each(?))",
      )
      .bind(admin, gen, JSON.stringify(tags.results.map((r) => r.tag)))
      .all();
    for (const r of areas.results) {
      const [n, v] = await unseal(key, { ...atom(admin, gen, r.tag, 'stockDays'), event: r.body });
      books.stockDays.set(n, unpack('stockDays', v));
    }
  }
  const state = reportBooks(books, today, options);
  state.stockRiskCount = books.stockRiskVersion === 1 ? await stockRiskCount(db, admin, gen, key, today) : null;
  const count = await db
    .prepare("SELECT COUNT(*) n FROM builda_book_cells WHERE admin=? AND gen=? AND kind='months'")
    .bind(admin, gen)
    .first();
  state.strategy.confidence.recordedMonths = count.n;
  if (options.approved.length === 100)
    state.strategy.confidence.closedMonths = (
      await db
        .prepare('SELECT count(*) n FROM (' + approvedSQL + ')')
        .bind(admin, admin)
        .first()
    ).n;
  const milestonePage = await recentMilestones(
    db,
    admin,
    key,
    head,
    today,
    books.settings || totals.everDebt,
  );
  state.achievements = milestonePage.values;
  let before = { revenue: 0, profit: 0 };
  const prior = await db
    .prepare(
      "SELECT body,day,pos FROM builda_book_docs WHERE admin=? AND gen=? AND kind='day' AND day<? ORDER BY day DESC,pos DESC LIMIT 1",
    )
    .bind(admin, gen, cutoff)
    .first();
  if (prior)
    before = await unseal(key, {
      ...atom(admin, gen, prior.day + '/' + prior.pos, 'day'),
      event: prior.body,
    });
  state.weeklyReview = {
    cutoff,
    revenue: (totals.revenue ?? 0) - before.revenue,
    profit: (totals.profit ?? 0) - before.profit,
  };
  return {
    state,
    pages,
    earlierMilestones: milestonePage.before,
    hasAccounts: !!totals.accounts,
    hasJournal: totals.hadJournal,
  };
}

export async function productMetrics(db, admin, gen, key, page, today) {
  const data = await db
    .prepare(
      "SELECT tag,body FROM builda_book_cells WHERE admin=? AND gen=? AND kind='stockDays' AND tag IN (SELECT value FROM json_each(?))",
    )
    .bind(admin, gen, JSON.stringify(page.tags))
    .all();
  const periods = new Map(
    await Promise.all(
      data.results.map(async (r) => {
        const [name, v] = await unseal(key, { ...atom(admin, gen, r.tag, 'stockDays'), event: r.body });
        return [name, unpack('stockDays', v)];
      }),
    ),
  );
  return page.values.map(([name, p]) => productMetric(p, periods.get(name), today));
}

// The original unpaged private API remains available to existing clients. Stream
// each complete array and abort the document if a concurrent commit changes it.
export function streamState(db, admin, key, head, today, state, history, headers) {
  const encoder = new TextEncoder(),
    version = head.rev,
    gen = head.gen;
  async function* pages(kind) {
    let cursor = null;
    do {
      const page = await projectionPage(db, admin, gen, key, kind, cursor, 128);
      yield page;
      cursor = page.next;
    } while (cursor);
  }
  async function* array(values) {
    yield '[';
    let first = true;
    for await (const chunk of values) {
      if (!chunk.length) continue;
      yield (first ? '' : ',') + JSON.stringify(chunk).slice(1, -1);
      first = false;
    }
    yield ']';
  }
  async function* items(kind) {
    for await (const p of pages(kind))
      yield storedDocs.has(kind) ? p.values : p.values.map((pair) => pair[1]);
  }
  async function* metrics() {
    for await (const p of pages('products')) yield await productMetrics(db, admin, gen, key, p, today);
  }
  async function* insights() {
    const boundary = state.insights.findIndex(
      (x) =>
        x.kind === 'inventory' ||
        x.kind === 'concentration' ||
        x.text.startsWith('Sustainable income not established'),
    );
    const before = boundary < 0 ? state.insights.length : boundary;
    yield state.insights.slice(0, before);
    for await (const chunk of items('products'))
      yield chunk.map(x => stockRiskInsight(x, today)).filter(Boolean);
    yield state.insights.slice(before).filter((x) => x.kind !== 'inventory');
  }
  async function* output() {
    yield '{"version":' + version + ',"today":' + JSON.stringify(today) + ',"state":{';
    let first = true;
    for (const [name, v] of Object.entries(state)) {
      if (name === 'weeklyReview') continue;
      yield (first ? '' : ',') + JSON.stringify(name) + ':';
      first = false;
      if (name === 'monthly')
        yield* array(
          (async function* () {
            for await (const chunk of items('months')) yield chunk.map(monthSummary);
          })(),
        );
      else if (name === 'verifiedMonths')
        yield* array((async function* () {
          for await (const p of pages('months')) {
            const eligible = p.values.filter(([, m]) => hasVerifiedCashStatements(m)).map(([month]) => month);
            if (!eligible.length) continue;
            const { results } = await db.prepare(approvedSQL + ' AND period IN (SELECT value FROM json_each(?)) ORDER BY period')
              .bind(admin, admin, JSON.stringify(eligible)).all();
            yield results.map((r) => r.period);
          }
        })());
      else if (name === 'closedMonths')
        yield* array(
          (async function* () {
            let period = '';
            for (;;) {
              const { results } = await db
                .prepare(approvedSQL + ' AND period>? ORDER BY period LIMIT 128')
                .bind(admin, admin, period)
                .all();
              yield results.map((r) => r.period);
              if (results.length < 128) break;
              period = results.at(-1).period;
            }
          })(),
        );
      else if (name === 'achievements') yield* array(milestonePages(db, admin, key, head, today, true));
      else if (collections.has(name) && Array.isArray(v) && name !== 'months') yield* array(items(name));
      else if (name === 'insights') yield* array(insights());
      else if (name === 'analytics' || name === 'customerExperience') {
        const prop = name === 'analytics' ? 'products' : 'feedback';
        const rest = { ...v };
        delete rest[prop];
        yield JSON.stringify(rest).slice(0, -1) + ',' + JSON.stringify(prop) + ':';
        yield* array(name === 'analytics' ? metrics() : items('feedback'));
        yield '}';
      } else yield JSON.stringify(v);
    }
    const current = await db.prepare('SELECT rev FROM builda_book_head WHERE admin=?').bind(admin).first();
    if (current?.rev !== version) throw Error('Revision changed during read.');
    yield '},"history":' + JSON.stringify(history) + '}';
  }
  const stream = output();
  return new Response(
    new ReadableStream({
      async pull(c) {
        const { value, done } = await stream.next();
        if (done) c.close();
        else c.enqueue(encoder.encode(value));
      },
      cancel() {
        return stream.return();
      },
    }),
    { headers },
  );
}
