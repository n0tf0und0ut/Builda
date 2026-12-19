import test from 'node:test';
import assert from 'node:assert/strict';
import { replay } from '../builda-engine.mjs';
import { customerAliasWorkflows, customerGroupView } from '../src/customer-alias-workflows.mjs';
const today='2026-12-18';
const row=(seq,id,event)=>({seq,id,event:{date:today,...event}});
const base=[
  row(1,'cust-a',{kind:'customer',customerId:'a',name:'First'}),
  row(2,'cust-b',{kind:'customer',customerId:'b',name:'Second'}),
  row(3,'cust-c',{kind:'customer',customerId:'c',name:'Other'}),
  row(4,'credit-b',{kind:'creditIssue',creditType:'goodwill',customer:'Second',customerId:'b',amount:'20.00',reason:'Goodwill'}),
];
const add=row(5,'link-first',{kind:'customerAlias',operation:'add',aliasId:'b',primaryId:'a',reason:'Verified duplicate'});
const remove=row(6,'unlink-first',{kind:'customerAlias',operation:'remove',aliasId:'b',primaryId:'a',linkId:'link-first',reason:'Separate profiles'});
const state=rows=>replay(rows,today);

test('grouping is read-view only and preserves original holders, journal and financial outputs',()=>{
  const nextMonth='2027-01-01';
  const before=replay(base,nextMonth), after=replay([...base,{...add,event:{...add.event,date:nextMonth}}],nextMonth);
  assert.deepEqual(after.customers,before.customers);
  assert.deepEqual(after.customerCredits,before.customerCredits);
  assert.deepEqual(after.loyaltyOrders,before.loyaltyOrders);
  assert.deepEqual(after.loyaltyEntitlements,before.loyaltyEntitlements);
  assert.deepEqual(after.orders,before.orders);
  assert.deepEqual(after.journal,before.journal);
  assert.deepEqual(after.summary,before.summary);
  assert.deepEqual(after.monthly,before.monthly);
  assert.deepEqual(after.customerAliases,[{aliasId:'b',primaryId:'a',linkId:'link-first'}]);
  const view=customerGroupView(after,'b');
  assert.match(view,/Main: First[\s\S]*Credit: \$0\.00[\s\S]*Linked: Second[\s\S]*Credit: \$20\.00/);
  assert.doesNotMatch(view,/Other|credit-b|link-first/);
});

test('rejects duplicate, chain, cycle and non-existent customer in ledger replay',()=>{
  for(const [aliasId,primaryId] of [['b','a'],['a','b'],['c','b'],['a','c'],['a','a'],['missing','a']]){
    const invalid=row(6,'new-link',{...add.event,aliasId,primaryId});
    assert.throws(()=>state([...base,add,invalid]),/standalone|two distinct/);
  }
});

test('removal is linked to the exact grouping event; stale remove cannot unlink a newer pairing',()=>{
  assert.deepEqual(state([...base,add,remove]).customerAliases,[]);
  const newLink=row(7,'new-link',add.event);
  const stale=row(8,'stale-unlink',remove.event);
  assert.throws(()=>state([...base,add,remove,newLink,stale]),/grouping changed/);
  const correction=row(6,'bad-correction',{kind:'correct',target:'link-first',replacement:null,reason:'Do not allow'});
  assert.throws(()=>state([...base,add,correction]),/dedicated workflow/);
});

test('guided group posts one owner-scoped, revision-guarded event and never merges profiles',async()=>{
  const calls=[];
  const ctx={ownerId:'owner',today,requestKey:'stable-confirm-key',store:{
    state:async()=>({version:base.length,state:state(base)}),
    append:async(...args)=>calls.push(args),
  }};
  const w=customerAliasWorkflows.find(w=>w.id==='customer-group');
  const values={primary:'a',alias:'b',reason:'Confirmed duplicate'};
  assert.match(await w.preview(ctx,values),/does not merge/);
  assert.deepEqual(calls,[]);
  await w.submit(ctx,values);
  assert.deepEqual(calls,[['owner',{
    kind:'customerAlias',operation:'add',primaryId:'a',aliasId:'b',reason:'Confirmed duplicate',date:today,
  },{requestKey:'stable-confirm-key',expectedRevision:base.length}]]);
});
