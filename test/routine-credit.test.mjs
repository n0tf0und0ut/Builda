import assert from 'node:assert/strict';
import test from 'node:test';
import { routineWorkflows } from '../src/routine-workflows.mjs';

const w=routineWorkflows.find(x=>x.id==='new-cash-sale');
const credit={id:'credit',customerId:'one',type:'goodwill',original:500,remaining:450,issuedDate:'2026-12-01'};
const reward={id:'reward',customerId:'one',type:'reward',original:400,remaining:400,issuedDate:'2026-12-02'};
const other={...credit,id:'other',customerId:'two'};
const setup=()=>{
  const state={customerCredits:[credit,reward,other],customers:[{name:'Customer',id:'one'}],products:[{id:'p',name:'Product',categoryId:'cat'}],categories:[{id:'cat',name:'Category'}]};
  const events=[];
  return {state,events,ownerId:'10',today:'2026-12-10',requestKey:'unique-sale',
    store:{state:async()=>({state}),append:async(...args)=>{events.push(args);return {}}}};
};
const values={product:'p',unit:'g',quantity:'1',amount:'10.00',customer:'one',method:'pickup',account:'Till'};
const choice=w.fields.find(f=>f.key==='credit');
const forCredit=(x)=>({id:x.id,type:x.type,original:x.original});

test('credit choices are restricted to the selected customer and eligible rewards; review and append use the same exact full settlement',async()=>{
  const c=setup(),v={...values,credit:forCredit(credit),creditAmount:'4.23',received:'5.77'};
  assert.deepEqual((await choice.options(c,v)).map(x=>x.value.id),['credit','reward']);
  assert.deepEqual((await choice.options(c,{...v,amount:'3.99'})).map(x=>x.value.id),['credit']);
  assert.match(await w.preview(c,v),/Cash received: \$5\.77\nCustomer credit used: \$4\.23\nUnpaid: \$0\.00/);
  await w.submit(c,v);
  const [[owner,event,meta]]=c.events;
  assert.equal(owner,'10');
  assert.deepEqual([event.settled,event.closeOrder,event.creditId,event.creditApplied,event.received,event.customerId],[true,true,'credit','4.23','5.77','one']);
  assert.equal(meta.requestKey,c.requestKey);
});

test('reject underpayment, stale balances, and other customers; fixed-value reward need not be typed',async()=>{
  const c=setup(),v={...values,credit:forCredit(credit),creditAmount:'4.23',received:'5.77'};
  await assert.rejects(w.submit(c,{...v,received:'5.76'}),/must equal/);
  await assert.rejects(w.submit(c,{...v,credit:forCredit(other)}),/no longer available/);
  c.state.customerCredits=c.state.customerCredits.map(x=>x.id==='credit'?{...x,remaining:400}:x);
  await assert.rejects(w.submit(c,v),/no longer available/);
  assert.equal(c.events.length,0);
  await w.submit(c,{...values,amount:'4.00',credit:forCredit(reward),received:'0'});
  assert.equal(c.events[0][1].creditApplied,'4.00');
});
