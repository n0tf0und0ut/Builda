import assert from 'node:assert/strict';
import test from 'node:test';
import { operationsWorkflows } from '../src/operations-workflows.mjs';
const forms=id=>operationsWorkflows.find(x=>x.id===id);
const date='2026-12-01';
const fixture=()=>{
  const writes=[];
  return {writes,ctx:{today:date,ownerId:'42',requestKey:'confirmed',store:{
    state:async()=>({state:{customers:[{id:'c1',name:'Alex',sales:2,revenue:5000,outstanding:0}],products:[{id:'p1',name:'Counted',inventoryUnit:'unit'}]}}),
    append:async(...args)=>writes.push(args)
  }}};
};
test('duplicate normalized name is rejected and customer view is read-only',async()=>{
 const {ctx,writes}=fixture();
 assert.match(await forms('new-customer').fields[0].validate(' Ａlex ',ctx),/already exists/);
 assert.match(await forms('customer-summary').submit(ctx,{customer:'c1'}),/Purchases: 2/);
 assert.equal(writes.length,0);
});
test('stock loss uses established conversion and only the confirmed event is posted',async()=>{
 const {ctx,writes}=fixture(), loss=forms('record-stock-loss');
 await assert.rejects(loss.submit(ctx,{product:'p1',quantity:'1.5',unit:'unit',note:'Damage'}),/whole/);
 await assert.rejects(loss.submit(ctx,{product:'p1',quantity:'1',unit:'g',note:'Damage'}),/match/);
 await loss.submit(ctx,{product:'p1',quantity:'2',unit:'unit',note:'Damage'});
 assert.deepEqual(writes,[['42',{kind:'stockLoss',date,product:'Counted',quantity:'2',unit:'unit',note:'Damage'},{requestKey:'confirmed'}]]);
});
test('supplier terms distinguish omitted values from zero lead days',async()=>{
 const {ctx,writes}=fixture();
 await forms('supplier-terms').submit(ctx,{name:'Vendor',days:0,minimum:'2',unit:'unit'});
 assert.equal(writes[0][1].leadTimeDays,'0');
});
