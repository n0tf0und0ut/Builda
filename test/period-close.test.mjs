import test from 'node:test';
import assert from 'node:assert/strict';
import {periodEnd,periodStatus,checkPeriodWrite} from '../src/period-close.mjs';
import {replay} from '../builda-engine.mjs';
const today='2026-04-03', month='2026-02';
const acct={kind:'account',name:'Cash',domain:'business',date:'2026-02-01',amount:'30.00'};
const reconcile={kind:'reconcile',date:'2026-02-28',account:'Cash',amount:'30.00',statementRef:'February statement',note:'Matched bank',managedPeriod:true};
const close={kind:'monthClose',period:month,date:'2026-03-01',note:'Authorized',managedPeriod:true};
const reopen={kind:'monthReopen',period:month,date:'2026-03-03',note:'Missing expense',managedPeriod:true};
const rows=(...events)=>events.map((event,i)=>({event,seq:i+1,id:String(i+1),created:i+1}));

test('month-end statement replay excludes later balances and treats leap days correctly',()=>{
 assert.equal(periodEnd('2024-02',today),'2024-02-29');
 assert.throws(()=>periodEnd('2026-04',today),/completed/);
 const status=periodStatus(rows(acct,reconcile,close,{kind:'account',name:'Later',domain:'personal',date:'2026-03-01',amount:'300.00'}),month,today);
 assert.deepEqual(status.accounts,[{name:'Cash',domain:'business',ledgerCents:3000,statementCents:3000,reconciled:true}]);
 assert.equal(status.closed,true);
});

test('financial or corrected dates cannot rewrite locked books; reopen remains auditable',()=>{
 const locked=rows(acct,reconcile,close);
 const edit={kind:'correct',target:'1',replacement:{...acct,amount:'29.00'}};
 assert.throws(()=>checkPeriodWrite(locked,edit),/closed books/);
 assert.throws(()=>checkPeriodWrite(locked,{kind:'reconcile',date:'2026-02-28'}),/closed books/);
 assert.doesNotThrow(()=>checkPeriodWrite(locked,{kind:'expense',date:'2026-03-01'}));
 assert.doesNotThrow(()=>checkPeriodWrite(locked,reopen));
 const opened=rows(acct,reconcile,close,reopen);
 assert.doesNotThrow(()=>checkPeriodWrite(opened,edit));
 assert.throws(()=>checkPeriodWrite(opened,{kind:'correct',target:'3',replacement:null}),/immutable/);
 const final=rows(acct,reconcile,close,reopen,edit);
 assert.equal(periodStatus(final,month,today).accounts[0].reconciled,false);
 assert.deepEqual(periodStatus(final,month,today).audit.map(a=>a.action),['close','reopen']);
 assert.deepEqual(replay(final,today).closedMonths,[]);
});

test('PG serializes statement, close, later posting, reopen and correction', {skip:!process.env.TEST_DATABASE_URL},async()=>{
 const {createPool,PostgresStore}=await import('../src/store/postgres.mjs');
 const pool=await createPool(process.env.TEST_DATABASE_URL);
 const store=new PostgresStore(pool,'7'.repeat(64)), owner='period-test-'+crypto.randomUUID();
 const period='2025-01';
 try {
   await store.migrate();
   const opening=await store.append(owner,{...acct,date:'2025-01-02'});
   let next=await store.monthStatus(owner,period);
   assert.equal(next.accounts[0].ledgerCents,3000);
   await assert.rejects(store.closeMonth(owner,period,next.revision),/Reconcile each/);
   await assert.rejects(store.reconcileMonthAccount(owner,period,'Cash',2999,next.revision,'January statement'),/differs/);
   await store.reconcileMonthAccount(owner,period,'Cash',3000,next.revision,'January statement');
   await assert.rejects(store.closeMonth(owner,period,next.revision),/ledger changed/);
   next=await store.monthStatus(owner,period);
   assert.equal(next.accounts[0].reconciled,true);
   await store.append(owner,{kind:'expense',date:'2025-01-31',account:'Cash',category:'Supplies',amount:'1.00'});
   next=await store.monthStatus(owner,period);
   assert.equal(next.accounts[0].ledgerCents,2900);
   assert.equal(next.accounts[0].reconciled,false);
   await assert.rejects(store.closeMonth(owner,period,next.revision),/Reconcile each/);
   await store.reconcileMonthAccount(owner,period,'Cash',2900,next.revision,'Amended January statement');
   next=await store.monthStatus(owner,period);

   const outcomes=await Promise.allSettled([store.closeMonth(owner,period,next.revision),store.closeMonth(owner,period,next.revision)]);
   assert.equal(outcomes.filter(x=>x.status==='fulfilled').length,1);
   const modified={kind:'correct',target:opening.id,reason:'Bank adjustment',replacement:{...acct,date:'2025-01-02',amount:'31.00'}};
   await assert.rejects(store.append(owner,modified),/closed books/);
   await store.append(owner,{...acct,name:'Later bank',date:'2025-02-01'});
   next=await store.monthStatus(owner,period);
   assert.equal(next.closed,true);assert.equal(next.accounts.length,1);
   await store.reopenMonth(owner,period,'Forgot an entry',next.revision);
   await store.append(owner,modified);
   next=await store.monthStatus(owner,period);
   assert.equal(next.closed,false);assert.equal(next.accounts[0].ledgerCents,3000);
   assert.equal(next.accounts[0].reconciled,false);
   assert.deepEqual(next.audit.map(a=>a.action),['close','reopen']);
   const encrypted=await pool.query('SELECT event FROM builda_events WHERE owner_id=$1 ORDER BY seq',[owner]);
   assert.ok(encrypted.rows.every(r=>r.event.startsWith('v1.')&&!r.event.includes('January statement')));
 } finally {
   await pool.query('DELETE FROM builda_ledger_heads WHERE owner_id=$1',[owner]).catch(()=>{});
   await pool.end();
 }
});

test('an explicitly reopened period preserves a legacy statement as stale evidence after correction',()=>{
  const legacy={...reconcile};delete legacy.managedPeriod;
  const edit={kind:'correct',target:'1',replacement:{...acct,amount:'29.00'}};
  assert.throws(()=>periodStatus(rows(acct,legacy,edit),month,today),/Balance differs/);
  const amended=periodStatus(rows(acct,legacy,close,reopen,edit),month,today);
  assert.equal(amended.accounts[0].ledgerCents,2900);
  assert.equal(amended.accounts[0].reconciled,false);
  assert.deepEqual(amended.audit.map(x=>x.action),['close','reopen']);
});
