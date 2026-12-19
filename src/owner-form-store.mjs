import { ledgerKey, seal, unsealAuthenticated } from '../builda-crypto.mjs';

// Only opaque transaction metadata is stored in the clear. Do not put
// editable amounts, account names or reasons in callback data.
export const OWNER_FORM_SCHEMA = `
CREATE TABLE IF NOT EXISTS builda_owner_forms (
 owner_id TEXT NOT NULL,
 workflow TEXT NOT NULL,
 token UUID NOT NULL,
 data TEXT NOT NULL,
 PRIMARY KEY (owner_id, workflow)
);
`;
const context = (owner, workflow, token) => ({
  admin: String(owner), id: 'owner-form:' + workflow, created: token,
});
export async function readOwnerForm(store, owner, workflow) {
  const { rows } = await store.pool.query(
    'SELECT token,data FROM builda_owner_forms WHERE owner_id=$1 AND workflow=$2',
    [String(owner), workflow],
  );
  if (!rows.length) return null;
  const { token, data } = rows[0];
  return {token,data:await unsealAuthenticated(await ledgerKey(store.secret),{...context(owner,workflow,token),event:data})};
}
export async function beginOwnerForm(store, owner, workflow, data) {
  const token = crypto.randomUUID();
  const encrypted = await seal(await ledgerKey(store.secret),context(owner,workflow,token),data);
  const r=await store.pool.query(`
    INSERT INTO builda_owner_forms(owner_id,workflow,token,data) VALUES($1,$2,$3,$4)
    ON CONFLICT(owner_id,workflow) DO NOTHING
    `,[String(owner),workflow,token,encrypted]);
  return r.rowCount===1?{token,data}:readOwnerForm(store,owner,workflow);
}
export async function changeOwnerForm(store, owner, workflow, previous, data) {
  if (data === null) {
    const r=await store.pool.query(
      'DELETE FROM builda_owner_forms WHERE owner_id=$1 AND workflow=$2 AND token=$3',
      [String(owner),workflow,previous],
    );
    return r.rowCount===1;
  }
  const token = crypto.randomUUID();
  const encrypted = await seal(await ledgerKey(store.secret),context(owner,workflow,token),data);
  const r=await store.pool.query(
    'UPDATE builda_owner_forms SET token=$4,data=$5 WHERE owner_id=$1 AND workflow=$2 AND token=$3',
    [String(owner),workflow,previous,token,encrypted],
  );
  return r.rowCount===1?{token,data}:null;
}
