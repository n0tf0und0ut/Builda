import { BuildaError, correctionEdits, effectiveEvent, financialMonth, kinds, validDate } from './builda-engine.mjs';
import { unseal, unsealAuthenticated, seal } from './builda-crypto.mjs';
import { atom, checkpointSchema, checkpointKeys, foldPage, writePage } from './builda-checkpoint.mjs';

const schema = [
  ...checkpointSchema,
  'CREATE TABLE IF NOT EXISTS builda_effective(admin TEXT NOT NULL,id TEXT NOT NULL,seq INTEGER NOT NULL,day TEXT NOT NULL,eff INTEGER NOT NULL,period TEXT NOT NULL,fm TEXT NOT NULL,PRIMARY KEY(admin,id)) WITHOUT ROWID',
  'CREATE TABLE IF NOT EXISTS builda_changed_month(admin TEXT NOT NULL,month TEXT NOT NULL,rev INTEGER NOT NULL,PRIMARY KEY(admin,month)) WITHOUT ROWID',
  'CREATE INDEX IF NOT EXISTS builda_effective_order ON builda_effective(admin,day,seq)',
  "CREATE INDEX IF NOT EXISTS builda_approvals ON builda_effective(admin,period,eff DESC) WHERE period<>''",
  'CREATE TABLE IF NOT EXISTS builda_index_cursor(admin TEXT PRIMARY KEY,rev INTEGER NOT NULL)',
  'CREATE TABLE IF NOT EXISTS builda_fold_jobs(admin TEXT NOT NULL,job TEXT NOT NULL,base INTEGER NOT NULL,gen TEXT NOT NULL,day TEXT NOT NULL,pos INTEGER NOT NULL,control TEXT,PRIMARY KEY(admin,job)) WITHOUT ROWID',
];
export const prepareValidation = (db) => db.batch(schema.map((s) => db.prepare(s)));
const guard = (db, condition, args) =>
  db
    .prepare('INSERT INTO builda_book_guard SELECT CASE WHEN ' + condition + ' THEN 1 ELSE 0 END')
    .bind(...args);
const endGuard = (db) => db.prepare('DELETE FROM builda_book_guard');
const sameRev =
  "(SELECT COALESCE(MAX(seq),0) FROM builda_events WHERE admin=?)=? AND EXISTS(SELECT 1 FROM settings WHERE k='admin' AND v=?)";
const upCursor = (db, admin, rev) =>
  db.prepare('INSERT OR REPLACE INTO builda_index_cursor VALUES(?,?)').bind(admin, rev);

function indexQueries(db, admin, row, newId = null) {
  const edits = correctionEdits(row.event);
  return (edits ?? [null]).flatMap(edit => indexEvent(db, admin, row, edit, newId));
}

function indexEvent(db, admin, row, edit, newId) {
  const correction = !!edit, e = correction ? edit.replacement : row.event;
  const day = e?.date ?? '',
    month = financialMonth(e),
    period = e?.kind === 'monthClose' ? e.period : '';
  const sequence = newId ? '(SELECT seq FROM builda_events WHERE id=?)' : '?';
  const ref = newId ?? row.seq,
    queries = [];
  if (correction)
    queries.push(
      db
        .prepare(
          'INSERT OR REPLACE INTO builda_changed_month SELECT admin,fm,' +
            sequence +
            " FROM builda_effective WHERE admin=? AND id=? AND fm<>''",
        )
        .bind(ref, admin, edit.target),
    );
  if (month)
    queries.push(
      db
        .prepare('INSERT OR REPLACE INTO builda_changed_month VALUES(?,?,' + sequence + ')')
        .bind(admin, month, ref),
    );
  queries.push(
    correction
      ? db
          .prepare(
            'UPDATE builda_effective SET day=?,period=?,fm=?,eff=' + sequence + ' WHERE admin=? AND id=?',
          )
          .bind(day, period, month, ref, admin, edit.target)
      : db
          .prepare('INSERT INTO builda_effective VALUES(?,?,' + sequence + ',?,' + sequence + ',?,?)')
          .bind(admin, row.id, ref, day, ref, period, month),
  );
  return queries;
}
async function indexLegacy(db, admin, key, last, readPage, today) {
  const cursor =
    (await db.prepare('SELECT rev FROM builda_index_cursor WHERE admin=?').bind(admin).first())?.rev ?? 0;
  if (cursor === last) return true;
  if (cursor > last) throw Error('CHECK constraint failed: concurrent index advance');
  const rows = await readPage(db, admin, key, cursor, last, 256);
  const statements = [];
  let span = [];
  function flush() {
    if (!span.length) return;
    const indexed = span.map((r) => ({
      id: r.id,
      seq: r.seq,
      day: r.event.date,
      period: r.event.kind === 'monthClose' ? r.event.period : '',
      fm: financialMonth(r.event),
    }));
    const values = JSON.stringify(indexed);
    statements.push(
      db
        .prepare(
          `INSERT INTO builda_effective SELECT ?,value->>'$.id',value->>'$.seq',value->>'$.day',value->>'$.seq',value->>'$.period',value->>'$.fm' FROM json_each(?)`,
        )
        .bind(admin, values),
    );
    statements.push(
      db
        .prepare(
          `INSERT OR REPLACE INTO builda_changed_month SELECT ?,value->>'$.fm',MAX(value->>'$.seq') FROM json_each(?) WHERE value->>'$.fm'<>'' GROUP BY value->>'$.fm'`,
        )
        .bind(admin, values),
    );
    span = [];
  }
  for (const row of rows) {
    const edits = correctionEdits(row.event);
    const dates = edits ? edits.map(edit => edit.replacement) : [row.event];
    if (dates.some(e => e && (!validDate(e.date) || e.date > today)))
      throw new BuildaError('Invalid historical activity date.');
    if (edits) {
      flush();
      for (const { target } of edits)
        statements.push(guard(db, 'EXISTS(SELECT 1 FROM builda_effective WHERE admin=? AND id=?)', [
          admin, target,
        ]));
      statements.push(...indexQueries(db, admin, row));
    } else {
      if (!kinds.includes(row.event.kind)) throw new BuildaError('Unknown activity.');
      span.push(row);
    }
  }
  flush();
  await db.batch([
    guard(db, 'COALESCE((SELECT rev FROM builda_index_cursor WHERE admin=?),0)=?', [admin, cursor]),
    ...statements,
    upCursor(db, admin, rows.at(-1).seq),
    endGuard(db),
  ]);
  return rows.at(-1).seq === last;
}
const headStatement = (db, admin, last, day, gen, control) =>
  db
    .prepare('INSERT OR REPLACE INTO builda_book_head VALUES(?,?,?,?,?)')
    .bind(admin, last, day, gen, control);
async function collectRetired(db, admin, last) {
  const stale = await db
    .prepare('SELECT gen FROM builda_fold_jobs WHERE admin=? AND base<? LIMIT 1')
    .bind(admin, last)
    .first();
  if (stale)
    await db.batch([
      db.prepare('INSERT OR IGNORE INTO builda_book_gc VALUES(?,?)').bind(admin, stale.gen),
      db
        .prepare('DELETE FROM builda_fold_jobs WHERE admin=? AND gen=? AND base<?')
        .bind(admin, stale.gen, last),
    ]);
  const item = await db
    .prepare(
      'SELECT g.gen FROM builda_book_gc g WHERE g.admin=? AND NOT EXISTS(SELECT 1 FROM builda_book_head h WHERE h.admin=g.admin AND h.gen=g.gen) LIMIT 1',
    )
    .bind(admin)
    .first();
  if (!item) return;
  await db.batch([
    db
      .prepare(
        'DELETE FROM builda_book_cells WHERE admin=? AND gen=? AND (tag,kind) IN (SELECT tag,kind FROM builda_book_cells WHERE admin=? AND gen=? LIMIT 512)',
      )
      .bind(admin, item.gen, admin, item.gen),
    db
      .prepare(
        'DELETE FROM builda_book_docs WHERE admin=? AND gen=? AND (kind,day,pos) IN (SELECT kind,day,pos FROM builda_book_docs WHERE admin=? AND gen=? LIMIT 1024)',
      )
      .bind(admin, item.gen, admin, item.gen),
    db
      .prepare(
        'DELETE FROM builda_book_gc WHERE admin=? AND gen=? AND NOT EXISTS(SELECT 1 FROM builda_book_cells WHERE admin=? AND gen=?) AND NOT EXISTS(SELECT 1 FROM builda_book_docs WHERE admin=? AND gen=?)',
      )
      .bind(admin, item.gen, admin, item.gen, admin, item.gen),
  ]);
}
const pageSize = 160;
export async function validateAppend(db, admin, key, secret, last, candidate, today, readPage, options = {}) {
  await prepareValidation(db);
  await collectRetired(db, admin, last);
  // Short invocations can be resumed across Worker restarts. No proposed record is visible yet.
  for (let i = 0; i < 2; i++)
    if (await indexLegacy(db, admin, key, last, readPage, today)) break;
    else if (i === 1) return null;
  const tag = await checkpointKeys(secret, admin);
  const head = await db.prepare('SELECT * FROM builda_book_head WHERE admin=?').bind(admin).first();
  const rebuildStock = !candidate && options.rebuildStock === true;
  if (!candidate && head?.rev === last) {
    if (!rebuildStock) return true;
    const current = await unsealAuthenticated(key, {
      ...atom(admin, head.gen, 'control', 'scalar'), event: head.control,
    });
    if (current.stockRiskVersion === 1) return true;
  }
  // A manual stock rebuild can swap the head generation without appending an event.
  // The active-generation guard prevents a racing write from reviving a retired index.
  const sameHead = sameRev + " AND COALESCE((SELECT gen FROM builda_book_head WHERE admin=?),'')=?";
  const headArgs = [admin, last, admin, admin, head?.gen ?? ''];
  const e = candidate?.event ?? {};
  const edits = correctionEdits(e);
  const append = async (gen, day, folded, job = null) => {
    if (!candidate) {
      await db.batch([
        guard(
          db,
          sameHead + ' AND EXISTS(SELECT 1 FROM builda_fold_jobs WHERE admin=? AND job=? AND gen=?)',
          [...headArgs, admin, job, gen],
        ),
        ...writePage(db, admin, gen, folded.changes, folded.docs),
        headStatement(db, admin, last, day, gen, folded.control),
        ...(head && head.gen !== gen
          ? [db.prepare('INSERT OR IGNORE INTO builda_book_gc VALUES(?,?)').bind(admin, head.gen)]
          : []),
        db.prepare('DELETE FROM builda_fold_jobs WHERE admin=? AND job=?').bind(admin, job),
        endGuard(db),
      ]);
      return true;
    }
    const now = Date.now(),
      encrypted = await seal(key, { admin, id: candidate.id, created: now }, e);
    // D1 allocates a database-global sequence. Use the actual sequence from the new row for every index.
    const seq = '(SELECT seq FROM builda_events WHERE id=?)';
    const queries = [
      guard(db, sameHead, headArgs),
      db
        .prepare('INSERT INTO builda_events(id,admin,created,event) VALUES(?,?,?,?)')
        .bind(candidate.id, admin, now, encrypted),
      ...indexQueries(db, admin, candidate, candidate.id),
      ...writePage(db, admin, gen, folded.changes, folded.docs),
      db
        .prepare('INSERT OR REPLACE INTO builda_index_cursor VALUES(?, ' + seq + ')')
        .bind(admin, candidate.id),
      db
        .prepare('INSERT OR REPLACE INTO builda_book_head VALUES(?, ' + seq + ',?,?,?)')
        .bind(admin, candidate.id, day, gen, folded.control),
    ];
    if (head && head.gen !== gen)
      queries.push(db.prepare('INSERT OR IGNORE INTO builda_book_gc VALUES(?,?)').bind(admin, head.gen));
    if (job)
      queries.push(db.prepare('DELETE FROM builda_fold_jobs WHERE admin=? AND job=?').bind(admin, job));
    await db.batch([...queries, endGuard(db)]);
    return true;
  };
  if (
    candidate &&
    !edits &&
    ((last === 0 && !head) || (head?.rev === last && e.date >= head.day))
  ) {
    const gen = head?.gen ?? crypto.randomUUID(),
      folded = await foldPage(db, admin, gen, key, tag, head?.control, [candidate], today);
    return append(gen, e.date, folded);
  }
  const targets = edits?.map(edit => edit.target) ?? [];
  const encodedTargets = JSON.stringify(targets);
  let overlays = candidate ? [candidate] : [];
  if (edits) {
    const { results } = await db
      .prepare('SELECT seq,id FROM builda_effective WHERE admin=? AND id IN (SELECT value FROM json_each(?))')
      .bind(admin, encodedTargets)
      .all();
    if (results.length !== targets.length) throw new BuildaError('Correction target does not exist.');
    const byId = new Map(results.map(row => [row.id, row.seq]));
    overlays = edits.filter(edit => edit.replacement !== null).map(({target, replacement}) => ({
      id: target, seq: byId.get(target), event: replacement,
    }));
  }
  if (overlays.some(({event}) => !validDate(event.date) || event.date > today))
    throw new BuildaError('Invalid historical activity date.');
  const job = await tag(JSON.stringify([last, candidate?.id ?? (rebuildStock ? 'rebuild-stock' : 'read'), e]));
  await db
    .prepare("INSERT OR IGNORE INTO builda_fold_jobs VALUES(?,?,?,?, '',0,NULL)")
    .bind(admin, job, last, crypto.randomUUID())
    .run();
  const stage = await db
    .prepare('SELECT * FROM builda_fold_jobs WHERE admin=? AND job=?')
    .bind(admin, job)
    .first();
  const { results } = await db
    .prepare(
      `SELECT b.id,b.seq,b.day,r.id AS rawId,r.created,r.event FROM builda_effective b CROSS JOIN builda_events r ON r.seq=b.eff AND r.admin=b.admin
 WHERE b.admin=? AND b.day<>'' AND (b.day,b.seq)>(?,?) AND b.id NOT IN (SELECT value FROM json_each(?)) ORDER BY b.day,b.seq LIMIT ?`,
    )
    .bind(admin, stage.day, stage.pos, encodedTargets, pageSize + 1)
    .all();
  const rows = await Promise.all(
    results.map(async (r) => {
      const raw = await unseal(key, { admin, id: r.rawId, created: r.created, event: r.event });
      return { id: r.id, seq: r.seq, event: effectiveEvent(raw, r.id) };
    }),
  );
  for (const overlay of overlays)
    if (overlay.event.date > stage.day || (overlay.event.date === stage.day && overlay.seq > stage.pos))
      rows.push(overlay);
  rows.sort((a, b) => a.event.date.localeCompare(b.event.date) || a.seq - b.seq);
  const page = rows.slice(0, pageSize),
    day = page.at(-1)?.event.date ?? stage.day;
  let folded;
  try {
    folded = await foldPage(db, admin, stage.gen, key, tag, stage.control, page, today);
  } catch (error) {
    if (error instanceof BuildaError)
      await db.batch([
        db
          .prepare('DELETE FROM builda_fold_jobs WHERE admin=? AND job=? AND gen=?')
          .bind(admin, job, stage.gen),
        db.prepare('INSERT OR IGNORE INTO builda_book_gc VALUES(?,?)').bind(admin, stage.gen),
      ]);
    throw error;
  }
  if (rows.length <= pageSize) return append(stage.gen, day, folded, job);
  await db.batch([
    guard(
      db,
      sameHead + ' AND EXISTS(SELECT 1 FROM builda_fold_jobs WHERE admin=? AND job=? AND day=? AND pos=?)',
      [...headArgs, admin, job, stage.day, stage.pos],
    ),
    ...writePage(db, admin, stage.gen, folded.changes, folded.docs),
    db
      .prepare('UPDATE builda_fold_jobs SET day=?,pos=?,control=? WHERE admin=? AND job=?')
      .bind(day, page.at(-1).seq, folded.control, admin, job),
    endGuard(db),
  ]);
  return null;
}
