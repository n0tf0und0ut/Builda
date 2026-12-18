import test from 'node:test';
import assert from 'node:assert/strict';
import {handleUpdate} from '../src/app.mjs';
const token='26ad0a93-f960-46a8-ae15-9e5c8bab6b56';
const chat={id:42,type:'private'}, from={id:42};
const upload={update_id:23,message:{from,chat,document:{file_id:'demo',file_size:200}}};
const callback=verb=>({update_id:24,callback_query:{id:'cb',from,message:{chat,message_id:9},data:'ledgerrestore:'+verb+':'+token}});
function harness() {
  const calls=[]; let pending=null;
  const ctx={ownerId:'42',api:{
    downloadFile:async()=>JSON.stringify({format:'synthetic'}),
    answerCallback:async()=>{},sendMessage:async(...args)=>calls.push(['send',...args]),
    editMessage:async(...args)=>calls.push(['edit',...args])
  },orders:{},store:{
    stageRestore:async(owner,doc,updateId)=>{ calls.push(['stage',owner,doc,updateId]); pending=token; return {token,records:2}; },
    confirmRestore:async(owner,choice)=>{ if(pending!==choice) return null; pending=null; calls.push(['committed',owner]); return {restored:2}; },
    cancelRestore:async(owner,choice)=>{ if(pending!==choice) return false; pending=null; return true; }
  }};
  return {ctx,calls};
}
test('private owner upload previews, and explicit confirmation commits once',async()=>{
  const {ctx,calls}=harness();
  await handleUpdate(upload,ctx);
  assert.deepEqual(calls[0],['stage','42',{format:'synthetic'},23]);
  assert.match(calls[1][2],/2 ledger entries/);
  assert.equal(calls[1][3].inline_keyboard[0][0].callback_data,'ledgerrestore:confirm:'+token);
  assert.equal(calls.some(x=>x[0]==='committed'),false);
  await handleUpdate(callback('confirm'),ctx);
  await handleUpdate(callback('confirm'),ctx);
  assert.equal(calls.filter(x=>x[0]==='committed').length,1);
  assert.match(calls.at(-1)[3],/no longer current/);
});
test('cancel clears confirmation, groups and oversized uploads cannot stage',async()=>{
  const {ctx,calls}=harness();
  await handleUpdate({...upload,message:{...upload.message,chat:{...chat,type:'group'}}},ctx);
  assert.deepEqual(calls,[]);
  await handleUpdate({...upload,message:{...upload.message,document:{...upload.message.document,file_size:2**25}}},ctx);
  assert.equal(calls.some(x=>x[0]==='stage'),false);
  await handleUpdate(upload,ctx);
  await handleUpdate(callback('cancel'),ctx);
  await handleUpdate(callback('confirm'),ctx);
  assert.equal(calls.some(x=>x[0]==='committed'),false);
});
test('restore errors do not disclose exception details',async()=>{
  const {ctx,calls}=harness();
  ctx.store.stageRestore=async()=>{throw Error('private diagnostic detail')};
  await handleUpdate(upload,ctx);
  assert.match(calls[0][2],/Restore could not/);
  assert.doesNotMatch(calls[0][2],/private diagnostic/);
});
undefined
import { randomUUID } from 'node:crypto';
import { createPool, PostgresStore } from '../src/store/postgres.mjs';
test('Postgres persists replacement and confirms concurrently exactly once', {skip:!process.env.TEST_DATABASE_URL}, async()=>{
  const pool=await createPool(process.env.TEST_DATABASE_URL);
  const owner='restore-preview-'+randomUUID(), key='c'.repeat(64);
  const store=new PostgresStore(pool,key);
  try {
    await store.migrate();
    await store.append(owner,{kind:'account',date:'2026-12-16',name:'Cash',domain:'business',amount:'20.00'},{requestKey:'open'});
    const backup=await store.backup(owner);
    await pool.query('DELETE FROM builda_ledger_heads WHERE owner_id=$1',[owner]);
    const preview=await store.stageRestore(owner,backup,2);
    const replacement=await store.stageRestore(owner,backup,3);
    assert.equal((await store.events(owner)).length,0);
    assert.equal(await store.stageRestore(owner,backup,2),null);
    assert.equal(await store.confirmRestore(owner,preview.token),null);
    assert.equal(await store.confirmRestore(owner+'-other',replacement.token),null);
    const freshStore=new PostgresStore(pool,key);
    const outcomes=await Promise.all([store.confirmRestore(owner,replacement.token),freshStore.confirmRestore(owner,replacement.token)]);
    assert.equal(outcomes.filter(x=>x?.restored===1).length,1);
    assert.equal((await store.append(owner,{kind:'account',date:'2026-12-16',name:'Cash',domain:'business',amount:'20.00'},{requestKey:'open'})).duplicate,true);
    const onNonempty=await store.stageRestore(owner,backup,4);
    await assert.rejects(store.confirmRestore(owner,onNonempty.token), /empty Builda ledger/);
    assert.equal((await store.events(owner)).length,1);
    const expired=await store.stageRestore(owner,backup,5);
    await pool.query("UPDATE builda_restore_previews SET expires_at=clock_timestamp()-interval '1 second' WHERE owner_id=$1",[owner]);
    assert.equal(await store.confirmRestore(owner,expired.token),null);
  } finally {
    await pool.query('DELETE FROM builda_restore_previews WHERE owner_id=$1',[owner]);
    await pool.query('DELETE FROM builda_ledger_heads WHERE owner_id=$1',[owner]);
    await pool.end();
  }
});
