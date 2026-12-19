import { ledgerKey, seal, unsealAuthenticated } from '../builda-crypto.mjs';

const context = (owner, token) => ({ admin: String(owner), id: 'telegram-accounting-draft-v1', created: token });

export async function migrateAccountingDrafts(db) {
  await db.query(`CREATE TABLE IF NOT EXISTS builda_accounting_drafts(
    owner_id TEXT PRIMARY KEY,
    token UUID NOT NULL,
    payload TEXT NOT NULL
  )`);
}

export function accountingDrafts(store, owner) {
  const db = store.pool;
  return {
    async read() {
      const { rows } = await db.query('SELECT token,payload FROM builda_accounting_drafts WHERE owner_id=$1', [String(owner)]);
      const row = rows[0];
      if (!row) return null;
      const data = await unsealAuthenticated(await ledgerKey(store.secret), { ...context(owner, row.token), event: row.payload });
      return { token: row.token, data };
    },
    async put(previous, token, data) {
      const payload = await seal(await ledgerKey(store.secret), context(owner, token), data);
      const result = previous
        ? await db.query('UPDATE builda_accounting_drafts SET token=$3,payload=$4 WHERE owner_id=$1 AND token=$2', [String(owner), previous, token, payload])
        : await db.query('INSERT INTO builda_accounting_drafts(owner_id,token,payload) VALUES($1,$2,$3) ON CONFLICT(owner_id) DO NOTHING', [String(owner), token, payload]);
      return result.rowCount === 1;
    },
    async remove(token) {
      const result = await db.query('DELETE FROM builda_accounting_drafts WHERE owner_id=$1 AND token=$2', [String(owner), token]);
      return result.rowCount === 1;
    },
  };
}
