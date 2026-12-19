import { ledgerKey, seal, unsealAuthenticated } from '../builda-crypto.mjs';

const context = (owner, order, token) => ({
  admin: String(owner), id: 'order-settlement-draft-v1:' + order, created: token,
});

export async function sealSettlement(secret, owner, order, token, selection) {
  return seal(await ledgerKey(secret), context(owner, order, token), selection);
}

export async function readSettlement(secret, row) {
  if(!row)return null;
  return unsealAuthenticated(await ledgerKey(secret), {
    ...context(row.owner_id, row.order_id, row.token), event: row.selection,
  });
}
