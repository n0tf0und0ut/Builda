import test from 'node:test';
import assert from 'node:assert/strict';
import {financeWorkflows} from '../src/finance-workflows.mjs';
import {replay} from '../builda-engine.mjs';
const by=id=>financeWorkflows.find(x=>x.id===id);
test('owner withdrawal uses existing cross-domain transfer with stable request id',async()=>{
 const calls=[],ctx={ownerId:'owner',requestKey:'draft1',today:'2026-09-05',store:{append:async(...args)=>{calls.push(args);return {};}}};
 await by('owner-withdrawal').submit(ctx,{from:'Business',to:'Personal',amount:'0.09'});
 assert.deepEqual(calls,[['owner',{kind:'transfer',date:ctx.today,account:'Business',to:'Personal',amount:'0.09'},{requestKey:'draft1'}]]);
});
test('correction uses audited original, previews actual balance, binds review revision',async()=>{
 let version=2;const calls=[];
 const rows=[{seq:1,id:'a',event:{kind:'account',domain:'business',name:'Cash',amount:'100',date:'2026-09-01'}},{seq:2,id:'e',event:{kind:'expense',account:'Cash',category:'Taxi',amount:'25',date:'2026-09-02'}}];
 const today='2026-09-04';
 const ctx={today,ownerId:'owner',requestKey:'fix',store:{state:async()=>({rows,version,state:replay(rows,today)}),append:async(...args)=>{calls.push(args);return {};}}};
 const wf=by('finance-correction'), v={entry:'2:e',action:'replace amount',amount:'24',reason:'Receipt'};
 assert.match(await wf.preview(ctx,v),/Cash: \$75\.00 → \$76\.00/);
 await wf.submit(ctx,v);
 assert.equal(calls[0][1].replacement.date,'2026-09-02');
 assert.deepEqual(calls[0][2],{requestKey:'fix',expectedRevision:2});
 version=3;
 await assert.rejects(()=>wf.submit(ctx,v),/ledger changed/i);
 assert.equal(calls.length,1);
});
test('sale credit selection uses immutable customer identity, remaining eligible amount, and audited kind',async()=>{
 const calls=[],ctx={today:'2026-09-04',ownerId:'owner',requestKey:'credit',store:{state:async()=>({state:{customers:[{id:'c',name:'Case'}],sales:[{id:'sale',customerId:'c',date:'2026-09-01',product:'Mug',remainingSaleCredit:625}]}}),append:async(...args)=>{calls.push(args);return {};}}};
 const wf=by('finance-credit');
 assert.deepEqual(await wf.fields.find(x=>x.key==='sale').options(ctx,{customer:'c'}),[{label:'2026-09-01 · Mug · up to $6.25',value:'sale'}]);
 await wf.submit(ctx,{customer:'c',type:'sale',sale:'sale',amount:'2.05',reason:'Price adjustment'});
 assert.equal(calls[0][1].sourceSale,'sale');
 assert.equal(calls[0][1].customerId,'c');
});

test('milestones distinguish missing verified income from zero and ledger history filters without exposing identifiers', async()=>{
  const state={summary:{debt:110000,originalDebt:130000,sustainable:null},levels:[{target:240000,progress:null,achieved:false}]};
  const rows=[{id:'hidden-1',event:{date:'2026-11-29',kind:'repay',name:'Note',amount:'50.00'}},{id:'hidden-2',event:{date:'2026-12-02',kind:'borrow',name:'Note',amount:'200.00'}},{id:'hidden-3',event:{date:'2026-12-03',kind:'inflow',amount:'500.00'}}];
  const c={store:{state:async()=>({state,rows})}};
  const progress=await financeWorkflows.find(w=>w.id==='finance-progress').submit(c);
  assert.match(progress,/Recorded debt: \$1,100\.00/);
  assert.match(progress,/Not established/);
  assert.match(progress,/not enough to leave employment/);
  const history=await financeWorkflows.find(w=>w.id==='finance-ledger-history').submit(c,{view:'debt',start:'2026-12-01'});
  assert.match(history,/Borrowing · Note · \$200\.00/);
  assert.doesNotMatch(history,/hidden|Principal repayment|500\.00/);
});

test('guided debt correction previews principal and cash impact and refuses invalid or dependency-breaking edits',async()=>{
 const today='2026-09-10';
 const rows=[
  {seq:1,id:'bank',event:{kind:'account',domain:'business',name:'Cash',amount:'100',date:'2026-09-01'}},
  {seq:2,id:'loan',event:{kind:'borrow',account:'Cash',name:'Stock loan',amount:'80',date:'2026-09-02'}},
  {seq:3,id:'payment',event:{kind:'repay',account:'Cash',name:'Stock loan',amount:'20',date:'2026-09-03'}},
 ];
 const ctx={today,ownerId:'owner',store:{state:async()=>({rows,version:3,state:replay(rows,today)})}};
 const w=by('finance-correction');
 assert.match((await w.fields[0].options(ctx))[0].label,/Debt principal repaid/);
 const preview=await w.preview(ctx,{entry:'3:payment',action:'replace amount',amount:'25',reason:'Bank statement'});
 assert.match(preview,/Cash: \$160\.00 → \$155\.00/);
 assert.match(preview,/Business debt: \$60\.00 → \$55\.00/);
 await assert.rejects(()=>w.preview(ctx,{entry:'3:payment',action:'replace amount',amount:'100',reason:'Invalid'}),/Repayment exceeds debt/);
 await assert.rejects(()=>w.preview(ctx,{entry:'3:loan',action:'void',reason:'Invalid'}),/Debt does not exist/i);
});

test('interest payment uses the debt domain, posts exact cash expense and preserves principal',async()=>{
 const today='2026-09-10';
 const rows=[
  {seq:1,id:'bank',event:{kind:'account',domain:'business',name:'Till',amount:'100.00',date:today}},
  {seq:2,id:'personal',event:{kind:'account',domain:'personal',name:'Wallet',amount:'90.00',date:today}},
  {seq:3,id:'loan',event:{kind:'debt',domain:'business',name:'Stock loan',amount:'80.00',date:today}},
 ];
 const c={today,ownerId:'owner',requestKey:'interest-1',store:{
  state:async()=>({rows,version:3,state:replay(rows,today)}),
  async append(owner,event,options){
    assert.equal(owner,'owner');
    assert.deepEqual(options,{requestKey:'interest-1',expectedRevision:3});
    rows.push({seq:4,id:'interest',event});return {};
  },
 }};
 const w=by('finance-interest'), v={debt:'Stock loan',account:'Till',amount:'2.15'};
 assert.deepEqual(await w.fields[1].options(c,v),[{label:'Till · business',value:'Till'}]);
 await assert.rejects(()=>w.submit(c,{...v,account:'Wallet'}),/same books/);
 assert.match(await w.preview(c,v),/Debt principal will not change/);
 await w.submit(c,v);
 const state=replay(rows,today);
 assert.equal(state.summary.businessDebt,8000);
 assert.equal(state.summary.businessCash,9785);
 assert.equal(state.monthly[0].expenses,215);
 assert.equal(rows[3].event.note,'Interest paid on Stock loan');
});

test('loyalty exception review offers only unresolved exceptions and sends the entitlement ID',async()=>{
  const commands=[];
  const state={
    loyaltyEntitlements:[{id:'regular',customer:'Rae',earnedDate:'2026-12-01'}],
    loyaltyExceptions:[
      {entitlementId:'pending',customer:'Cam',date:'2026-12-02',acknowledged:false},
      {entitlementId:'resolved',customer:'Dee',date:'2026-12-03',acknowledged:true},
    ],
  };
  const ctx={store:{state:async()=>({state})},execute:async cmd=>{commands.push(cmd);return 'Recorded.';}};
  const form=by('finance-reward-audit');
  const options=await form.fields[0].options(ctx);
  assert.deepEqual(options,[{value:'pending',label:'Cam · 2026-12-02 · Qualifying order corrected'}]);
  await form.submit(ctx,{reward:options[0].value,reason:'Checked records'});
  assert.deepEqual(commands,['/loyaltyadjust pending | Checked records']);
  state.loyaltyExceptions[0].acknowledged=true;
  assert.deepEqual(await form.fields[0].options(ctx),[]);
});
