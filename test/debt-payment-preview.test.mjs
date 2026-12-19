import test from 'node:test';
import assert from 'node:assert/strict';
import {replay} from '../builda-engine.mjs';
import {financeWorkflows} from '../src/finance-workflows.mjs';

const w=financeWorkflows.find(x=>x.id==='debt-balance-preview');
const date='2026-07-10';
const base=[
  {kind:'account',domain:'business',name:'Business',amount:'1000'},
  {kind:'debt',domain:'business',name:'Loan',amount:'5000'},
  {kind:'settings',businessReserve:'600',personalReserve:'0',monthlyTax:'0',monthlyWorkingCapital:'0',
    monthlyBusinessExpenses:'0',monthlyPersonalExpenses:'0'},
];
const review={kind:'debtPaymentReview',name:'Loan',reviewedPrincipal:'5000',amount:'0',
  through:'2026-08-09',nextDue:'2026-12-01',note:'Verified statement'};
const stateAt=(today,events)=>replay(events.map((event,i)=>({event:{date,...event},id:'event-'+i,seq:i+1})),today);
function scenario(state,today,extra){
  const ctx={today,store:{state:async()=>({state}),append:async()=>assert.fail('Preview must not post')}};
  return {ctx,values:{debt:{name:'Loan',domain:'business',principal:500000,paymentReview:state.debts[0].paymentReview?.id??null},extra}};
}

test('a verified zero due leaves the full balance and previews an optional payoff without new entries',async()=>{
  const state=stateAt(date,[...base,review]);
  const {ctx,values}=scenario(state,date,'500.01');
  assert.equal(state.summary.liquidity.protections.scheduledDebt,0);
  const text=await w.submit(ctx,values);
  assert.match(text,/Outstanding principal: \$5,000\.00/);
  assert.match(text,/Nothing due through 2026-08-09/);
  assert.match(text,/Next recorded due date: 2026-12-01/);
  assert.match(text,/No monthly payment or savings inferred/);
  assert.match(text,/Principal afterward: \$4,499\.99/);
  assert.match(text,/Cash after existing protections and extra payment: -\$100\.01 · falls below/);
  await assert.rejects(()=>w.preview(ctx,{...values,extra:'5000.01'}),/exceeds the debt balance/);
  await assert.rejects(()=>w.preview(ctx,{...values,debt:{...values.debt,paymentReview:null}}),/changed/);
  await assert.rejects(()=>w.preview(ctx,{...values,debt:{...values.debt,domain:'personal'}}),/changed/);
});

test('stale or absent due reviews do not become zero, and dates must agree with the reviewed amount',async()=>{
  const days=['2026-07-11',date];
  for(const [i,today] of days.entries()){
    const state=stateAt(today,i===0?[...base,review]:base);
    const {ctx,values}=scenario(state,today,'1');
    const text=await w.submit(ctx,values);
    assert.match(text,/Current amount due: not verified/);
    assert.match(text,/Affordability is unknown/);
    assert.doesNotMatch(text,/Nothing due through/);
  }
  assert.throws(()=>stateAt(date,[...base,{...review,nextDue:'2026-08-01'}]),/due date must agree/);
  assert.throws(()=>stateAt(date,[...base,{...review,amount:'10'}]),/due date must agree/);
});
