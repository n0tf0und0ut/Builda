import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createPool, PostgresStore } from '../src/store/postgres.mjs';
import { dayAt } from '../builda-engine.mjs';

test('PostgreSQL alias writes are revision-guarded and recover from encrypted ledger backup',
  {skip:!process.env.TEST_DATABASE_URL},async()=>{
    const pool=await createPool(process.env.TEST_DATABASE_URL);
    const store=new PostgresStore(pool,'a'.repeat(64));
    const owner='alias-test-'+randomUUID(), date=dayAt(Date.now());
    try{
      await store.migrate();
      for(const [customerId,name] of [['a','Alpha'],['b','Bravo'],['c','Charlie']]){
        await store.append(owner,{kind:'customer',date,customerId,name});
      }
      const version=(await store.state(owner,date)).version;
      const events=['a','c'].map(primaryId=>({kind:'customerAlias',date,operation:'add',aliasId:'b',primaryId,reason:'Explicit owner review'}));
      const writes=await Promise.allSettled(events.map((e,i)=>store.append(owner,e,{expectedRevision:version,requestKey:'alias-'+i})));
      const winningIndex=writes.findIndex(w=>w.status==='fulfilled');
      assert.equal(writes.filter(w=>w.status==='fulfilled').length,1);
      assert.equal(writes.find(w=>w.status==='rejected').reason.code,'STALE_LEDGER_REVISION');
      const retry=await store.append(owner,events[winningIndex],{expectedRevision:version,requestKey:'alias-'+winningIndex});
      assert.equal(retry.duplicate,true);
      const saved=(await store.state(owner,date)).state;
      assert.equal(saved.customerAliases.length,1);
      assert.equal(saved.customerAliases[0].primaryId,events[winningIndex].primaryId);
      assert.equal(saved.customers.length,3);
      const backup=await store.backup(owner);
      assert.equal(backup.revision,4);
      await pool.query('DELETE FROM builda_events WHERE owner_id=$1',[owner]);
      await pool.query('UPDATE builda_ledger_heads SET revision=0 WHERE owner_id=$1',[owner]);
      assert.equal((await store.restore(owner,backup)).restored,4);
      const restored=(await store.state(owner,date)).state;
      assert.deepEqual(restored.customerAliases,saved.customerAliases);
      assert.deepEqual(restored.customers,saved.customers);
      assert.deepEqual(restored.summary,saved.summary);
      const retryAfterRestore=await store.append(owner,events[winningIndex],{expectedRevision:version,requestKey:'alias-'+winningIndex});
      assert.equal(retryAfterRestore.duplicate,true);
    }finally{
      await pool.query('DELETE FROM builda_events WHERE owner_id=$1',[owner]);
      await pool.query('DELETE FROM builda_ledger_heads WHERE owner_id=$1',[owner]);
      await pool.end();
    }
  });
