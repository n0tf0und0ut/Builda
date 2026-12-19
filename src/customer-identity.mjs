import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { BuildaError, dayAt, replay } from '../builda-engine.mjs';

export const CUSTOMER_IDENTITY_SCHEMA = `
CREATE TABLE IF NOT EXISTS builda_customer_identity_requests (
  id UUID PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES builda_ledger_heads(owner_id),
  ledger_customer_id TEXT NOT NULL,
  invite_digest TEXT NOT NULL UNIQUE,
  request_key TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL DEFAULT (clock_timestamp()+INTERVAL '30 minutes'),
  telegram_actor TEXT,
  consented_at TIMESTAMPTZ,
  approved_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ,
  cancelled_at TIMESTAMPTZ,
  UNIQUE(owner_id,request_key),
  CHECK ((telegram_actor IS NULL)=(consented_at IS NULL)),
  CHECK (approved_at IS NULL OR (consented_at IS NOT NULL AND cancelled_at IS NULL)),
  CHECK (revoked_at IS NULL OR approved_at IS NOT NULL)
);
CREATE UNIQUE INDEX IF NOT EXISTS builda_identity_approved_customer
  ON builda_customer_identity_requests(owner_id,ledger_customer_id) WHERE approved_at IS NOT NULL AND revoked_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS builda_identity_approved_actor
  ON builda_customer_identity_requests(owner_id,telegram_actor) WHERE approved_at IS NOT NULL AND revoked_at IS NULL;
`;

const digest=token=>createHash('sha256').update(token).digest('hex');
const bad=()=>new BuildaError('This link request is no longer available.');
const now=dayAt;
const manual=(state,id)=>!id.startsWith('telegram:')&&state.customers.find(x=>x.id===id);
const verificationCode=row=>row.id.replaceAll('-','').slice(0,10).toUpperCase();
const active=(row)=>row&&!row.cancelled_at&&row.live;
const pendingSQL="cancelled_at IS NULL AND approved_at IS NULL AND expires_at>clock_timestamp()";

async function underLedgerLock(store,owner,work){
  const client=await store.pool.connect();
  try{
    await client.query('BEGIN');
    const head=await client.query('SELECT revision FROM builda_ledger_heads WHERE owner_id=$1 FOR UPDATE',[owner]);
    if(!head.rowCount)throw new BuildaError('Create the customer profile first.');
    const value=await work(client);
    await client.query('COMMIT');
    return value;
  }catch(error){await client.query('ROLLBACK').catch(()=>{});throw error;}
  finally{client.release();}
}

export async function createCustomerIdentityRequest(store,ownerId,customer,requestKey){
  const owner=String(ownerId);
  return underLedgerLock(store,owner,async client=>{
    const state=replay(await store.events(owner,client),now(Date.now()));
    if(!manual(state,customer))throw new BuildaError('Select an existing manually created customer.');
    if((await client.query(`SELECT 1 FROM builda_customer_identity_requests
      WHERE owner_id=$1 AND ledger_customer_id=$2 AND approved_at IS NOT NULL AND revoked_at IS NULL`,[owner,customer])).rowCount)
      throw new BuildaError('This profile already has a verified link.');
    const prior=await client.query('SELECT 1 FROM builda_customer_identity_requests WHERE owner_id=$1 AND request_key=$2',[owner,requestKey]);
    if(prior.rowCount)return null;
    await client.query(`UPDATE builda_customer_identity_requests SET cancelled_at=clock_timestamp()
      WHERE owner_id=$1 AND ledger_customer_id=$2 AND ${pendingSQL}`,[owner,customer]);
    const token=randomBytes(24).toString('base64url');
    await client.query(`INSERT INTO builda_customer_identity_requests
      (id,owner_id,ledger_customer_id,invite_digest,request_key) VALUES($1,$2,$3,$4,$5)`,[randomUUID(),owner,customer,digest(token),requestKey]);
    return token;
  });
}

export async function consentCustomerIdentity(store,ownerId,actorId,token){
  const owner=String(ownerId),actor=String(actorId);
  if(owner===actor||!/^\d+$/.test(actor)||!/^[-_a-zA-Z0-9]{32}$/.test(token))throw bad();
  const {rows}=await store.pool.query(`UPDATE builda_customer_identity_requests SET telegram_actor=$3,
    consented_at=COALESCE(consented_at,clock_timestamp()) WHERE owner_id=$1 AND invite_digest=$2
    AND ${pendingSQL} AND (telegram_actor IS NULL OR telegram_actor=$3) RETURNING id`,[owner,digest(token),actor]);
  if(!rows.length)throw bad();
  return verificationCode(rows[0]);
}

export async function customerIdentityReviews(store,ownerId,page){
  const owner=String(ownerId);
  const {rows}=await store.pool.query(`SELECT id,ledger_customer_id,consented_at
    FROM builda_customer_identity_requests WHERE owner_id=$1 AND ${pendingSQL}
    ORDER BY expires_at DESC,id LIMIT 7 OFFSET $2`,[owner,page*6]);
  return rows.map(row=>({...row,code:row.consented_at?verificationCode(row):null}));
}

export async function reviewCustomerIdentity(store,ownerId,id,action){
  const owner=String(ownerId);
  return underLedgerLock(store,owner,async client=>{
    const {rows:[row]}=await client.query(`SELECT *,expires_at>clock_timestamp() AS live
      FROM builda_customer_identity_requests WHERE owner_id=$1 AND id=$2 FOR UPDATE`,[owner,id]);
    if(row?.approved_at&&!row.revoked_at&&action==='approve')return 'This Telegram account is already linked.';
    if(action==='revoke'){
      if(!row?.approved_at)throw bad();
      if(row.revoked_at)return 'Verified link already removed.';
      await requireNoOpenOrders(client,owner,row.telegram_actor);
      await client.query('UPDATE builda_customer_identity_requests SET revoked_at=clock_timestamp() WHERE id=$1',[id]);
      return 'Verified link removed. Review any charges or credits from prior orders separately; no records were changed.';
    }
    if(!active(row)||row.approved_at)throw bad();
    if(action==='cancel'){
      await client.query('UPDATE builda_customer_identity_requests SET cancelled_at=clock_timestamp() WHERE id=$1',[id]);
      return 'Link request cancelled.';
    }
    if(action!=='approve'||!row.consented_at)throw bad();
    const current=await store.events(owner,client),state=replay(current,now(Date.now())),legacy='telegram:'+row.telegram_actor;
    if(!manual(state,row.ledger_customer_id))throw new BuildaError('The original customer profile no longer exists.');
    if(state.customers.some(c=>c.id===legacy)||current.some(({event})=>event.customerId===legacy))
      throw new BuildaError('This Telegram account has separate financial history. No records were combined.');
    await requireNoOpenOrders(client,owner,row.telegram_actor);
    if((await client.query(`SELECT 1 FROM builda_customer_identity_requests WHERE owner_id=$1 AND approved_at IS NOT NULL AND revoked_at IS NULL
      AND (telegram_actor=$2 OR ledger_customer_id=$3)`,[owner,row.telegram_actor,row.ledger_customer_id])).rowCount)
      throw new BuildaError('One of these records already has a verified link.');
    await client.query('UPDATE builda_customer_identity_requests SET approved_at=clock_timestamp() WHERE id=$1',[id]);
    return 'Telegram account linked. Previous entries were not changed.';
  });
}

async function requireNoOpenOrders(client,owner,actor){
  if((await client.query(`SELECT 1 FROM builda_orders WHERE owner_id=$1 AND customer_id=$2
       AND status IN ('pending','accepted','processing','ready') LIMIT 1`,[owner,actor])).rowCount)
    throw new BuildaError('Close or cancel this Telegram account’s open orders before changing the link.');
}

export async function activeCustomerLinks(store,ownerId,page=0,id=null){
  const {rows}=await store.pool.query(`SELECT id,ledger_customer_id FROM builda_customer_identity_requests
     WHERE owner_id=$1 AND approved_at IS NOT NULL AND revoked_at IS NULL AND ($3::uuid IS NULL OR id=$3)
     ORDER BY approved_at DESC,id LIMIT 7 OFFSET $2`,[String(ownerId),page*6,id]);
  return rows;
}

export async function resolveLedgerCustomer(client,ownerId,actorId){
  const {rows}=await client.query(`SELECT ledger_customer_id FROM builda_customer_identity_requests
    WHERE owner_id=$1 AND telegram_actor=$2 AND approved_at IS NOT NULL AND revoked_at IS NULL`,[String(ownerId),String(actorId)]);
  return rows[0]?.ledger_customer_id??'telegram:'+actorId;
}

export async function protectLinkedCustomers(client,owner,state){
  const {rows}=await client.query(`SELECT ledger_customer_id FROM builda_customer_identity_requests
    WHERE owner_id=$1 AND approved_at IS NOT NULL AND revoked_at IS NULL`,[owner]);
  const known=new Set(state.customers.map(c=>c.id));
  if(rows.some(row=>!known.has(row.ledger_customer_id)))
    throw new BuildaError('This correction would remove a verified customer profile.');
}
