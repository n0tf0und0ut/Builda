import assert from 'node:assert/strict';
import test from 'node:test';
import { replay } from '../builda-engine.mjs';
import { takeHomePlans,takeHomeTrackingWorkflows } from '../src/take-home-tracking.mjs';

const flow=id=>takeHomeTrackingWorkflows.find(x=>x.id==='take-home-'+id);
const Jan='2026-01-01', Mar='2026-03-02', Apr='2026-04-03';
function fixture(){
  const rows=[],writes=[];
  const add=event=>{const id='entry-'+(rows.length+1);rows.push({seq:rows.length+1,event,id});return id;};
  const ctx={today:Jan,ownerId:'77',requestKey:'confirmed',store:{
    state:async(_owner,today)=>({rows,state:replay(rows,today),version:rows.length}),
    append:async(owner,event,opts)=>{
      if(opts.expectedRevision!=null)assert.equal(opts.expectedRevision,rows.length);
      writes.push({owner,event,opts});return {id:add(event)};
    },
  }};
  add({date:Jan,kind:'account',domain:'business',name:'Bank',amount:'3000'});
  return {rows,writes,ctx,add};
}
const plan={title:'Renegotiate packaging supply',kind:'costs',expected:'-12.05',upfront:'0',
  basis:'Verified quote with higher shipping',risk:'Demand may soften',monitor:'Net recurring purchasing cost after taxes',due:'2026-03-01'};
const statement={date:'2026-02-28',kind:'reconcile',amount:'3000',account:'Bank',statementRef:'February PDF',note:'Matched cash',managedPeriod:true};
const closure={date:'2026-03-01',kind:'monthClose',period:'2026-02',note:'Approved',managedPeriod:true};
const notes='Compared February statement with like-for-like invoices. Pricing and demand also changed.';
const review={plan:'entry-2',period:{month:'2026-02',revision:4},evidence:'observed',actual:'-18.02',note:notes};

test('owner confirmed signed estimates persist with exact cents; unknown does not become zero',async()=>{
  const {ctx,rows,writes}=fixture();
  const w=flow('action');
  assert.match(await w.preview(ctx,plan),/−\$12\.05/);
  assert.deepEqual(writes,[]);
  assert.equal(await w.submit(ctx,plan),'Action recorded for review. No financial transaction was posted.');
  await w.submit(ctx,{...plan,title:'No estimate',expected:null,upfront:null});
  const results=takeHomePlans(replay(rows,Jan),rows,Jan);
  assert.deepEqual(results.map(p=>[p.monthlyImpactCents,p.upfrontCents,p.status]),[[-1205,0,'planned'],[null,null,'planned']]);
  assert.equal(writes[0].opts.requestKey,'confirmed');
  assert.equal(results[0].monitoringMetric,plan.monitor);
  await assert.rejects(w.submit(ctx,{...plan,expected:'10.005'}),/two decimal/);
  await assert.rejects(w.submit(ctx,{...plan,due:'2026-02-31'}),/review date/);
  await assert.rejects(w.submit(ctx,{...plan,upfront:'-1'}),/two decimal/);
  assert.equal(replay(rows,Jan).journal.length,1);
  const log=await flow('action-log').submit(ctx);
  assert.match(log,/Unknown/);
  assert.match(log,/do not establish causation/);
});
test('only a complete subsequent statement-verified month is reviewable',async()=>{
  const {ctx,rows,add,writes}=fixture(), w=flow('review');
  await flow('action').submit(ctx,plan);
  ctx.today=Mar;
  assert.deepEqual(await w.fields[0].options(ctx),[]);
  add(closure);
  assert.deepEqual(replay(rows,Mar).verifiedMonths,[]);
  assert.deepEqual(await w.fields[0].options(ctx),[]);
  await assert.rejects(w.submit(ctx,review),/still verified/);
  assert.equal(writes.length,1);
});
test('review captures signed observed change, re-close invalidates evidence, and amended review uses immutable correction',async()=>{
  const {ctx,rows,add,writes}=fixture(), w=flow('review');
  await flow('action').submit(ctx,plan);
  add(statement);add(closure);ctx.today=Mar;
  assert.deepEqual(replay(rows,Mar).verifiedMonths,['2026-02']);
  assert.deepEqual((await w.fields[1].options(ctx,{plan:'entry-2'})).map(x=>x.value),[review.period]);
  assert.match(await w.preview(ctx,review),/does not establish/);
  assert.equal(writes.length,1);
  await w.submit(ctx,review);
  const snapshot=replay(rows,Mar);
  assert.equal(snapshot.summary.businessCash,300000);
  assert.equal(snapshot.decisions[0].outcome.result,'not met');
  let [p]=takeHomePlans(snapshot,rows,Mar);
  assert.equal(p.actualMonthlyImpactCents,-1802);
  assert.equal(p.periodConfirmationCurrent,true);
  assert.equal(p.status,'reviewed');
  await assert.rejects(w.submit(ctx,review),/no longer available/);
  ctx.today=Apr;
  add({date:Apr,kind:'monthReopen',period:'2026-02',note:'Investigate discrepancy',managedPeriod:true});
  [p]=takeHomePlans(replay(rows,Apr),rows,Apr);
  assert.equal(p.status,'needs-recheck');
  assert.equal(p.periodConfirmationCurrent,false);
  add({...closure,date:Apr});
  await assert.rejects(w.submit(ctx,review),/still verified/);
  await w.submit(ctx,{...review,period:{month:'2026-02',revision:7},actual:'0'});
  assert.equal(writes.at(-1).event.kind,'correct');
  assert.equal(writes.at(-1).event.target,'entry-5');
  [p]=takeHomePlans(replay(rows,Apr),rows,Apr);
  assert.equal(p.status,'reviewed');
  assert.equal(p.actualMonthlyImpactCents,0);
  assert.equal(p.periodConfirmationCurrent,true);
});
test('an inconclusive review never invents zero or claims a verified impact',async()=>{
  const {ctx,rows,add}=fixture();
  await flow('action').submit(ctx,plan);
  add(statement);add(closure);ctx.today=Mar;
  await flow('review').submit(ctx,{...review,actual:'2000',evidence:'unknown'});
  const snapshot=replay(rows,Mar),[p]=takeHomePlans(snapshot,rows,Mar);
  assert.equal(snapshot.decisions[0].outcome.result,'inconclusive');
  assert.equal(p.status,'unmeasured');
  assert.equal(p.actualMonthlyImpactCents,null);
});
test('one-time cash is excluded from monthly estimates and monthly observations',async()=>{
  const {ctx,rows,add}=fixture();
  await flow('action').submit(ctx,{...plan,kind:'onetime',expected:'100000.00'});
  add(statement);add(closure);ctx.today=Mar;
  const [p]=takeHomePlans(replay(rows,Mar),rows,Mar);
  assert.equal(p.kind,'onetime');
  assert.equal(p.monthlyImpactCents,null);
  assert.equal(flow('action').fields.find(f=>f.key==='expected').when({kind:'onetime'}),false);
  assert.deepEqual((await flow('review').fields.find(f=>f.key==='evidence').options(ctx,{plan:'entry-2'})).map(o=>o.value),['unknown']);
  await assert.rejects(flow('review').submit(ctx,{...review,actual:'100000.00'}),/one-time action/);
});
