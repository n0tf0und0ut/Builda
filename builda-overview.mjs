// A disposable projection. The encrypted event ledger remains authoritative.
import { seal, unseal } from './builda-crypto.mjs';
const table =
  'CREATE TABLE IF NOT EXISTS builda_overview(admin TEXT PRIMARY KEY,revision INTEGER NOT NULL,day TEXT NOT NULL,body TEXT NOT NULL)';
function identity(admin, revision, day) {
  return { admin, id: 'overview-v2/' + day, created: revision };
}
export async function cachedOverview(db, admin, revision, day, key) {
  await db.prepare(table).run();
  const row = await db
    .prepare('SELECT body FROM builda_overview WHERE admin=? AND revision=? AND day=?')
    .bind(admin, revision, day)
    .first();
  if (!row?.body.startsWith('v1.')) return null;
  try {
    return await unseal(key, { ...identity(admin, revision, day), event: row.body });
  } catch {
    return null;
  } // Verify source records before replacing a damaged or obsolete cache.
}
export async function saveOverview(db, admin, revision, day, key, state, rows, flags = {}) {
  const overview = {
    view: 'overview',
    version: revision,
    earlierMilestones: flags.earlierMilestones ?? 0,
    today: day,
    history: rows.slice(-100).map((r) => ({ id: r.id })),
    state: {
      summary: state.summary,
      stockRiskCount: state.stockRiskCount ?? null,
      monthly: state.monthly.slice(-1),
      levels: state.levels,
      achievements: state.achievements,
      strategy: { stage: state.strategy.stage },
      hasAccounts: flags.hasAccounts ?? !!state.accounts.length,
      hasJournal: flags.hasJournal ?? !!state.journal.length,
    },
  };
  // Oversized projections remain readable through replay. Never cache an unbounded blob.
  if (state.stockRiskCount != null && new TextEncoder().encode(JSON.stringify(overview)).length <= 128 * 1024) {
    const body = await seal(key, identity(admin, revision, day), overview);
    await db
      .prepare(
        'INSERT INTO builda_overview VALUES(?,?,?,?) ON CONFLICT(admin) DO UPDATE SET revision=excluded.revision,day=excluded.day,body=excluded.body WHERE excluded.revision>=builda_overview.revision',
      )
      .bind(admin, revision, day, body)
      .run();
  }
  return overview;
}
