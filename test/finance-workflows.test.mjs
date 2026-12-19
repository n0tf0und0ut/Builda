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
