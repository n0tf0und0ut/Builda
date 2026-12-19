import test from 'node:test';
import assert from 'node:assert/strict';
import { rankTakeHomeActions, takeHomeLeads, takeHomeDashboard } from '../src/take-home-dashboard.mjs';

const plan=(id,impact,upfront,extra={})=>({id,title:id,kind:'expense',monthlyImpactCents:impact,upfrontCents:upfront,
  risk:'Demand may be lower',basis:'Verified invoice',estimateEvidence:'documented',status:'planned',reviewDate:'2027-02-01',...extra});

test('ranking conserves deployable cash, excludes one-time or unsupported ideas, and reports alternatives separately',()=>{
  const rows=[
    plan('funded',25000,10000),
    plan('funded-with-setup',45000,45000),
    plan('over-budget',60000,70000),
    plan('one-off',90000,0,{kind:'one-off'}),
    plan('unsupported',80000,0,{basis:''}),
    plan('unverified assumption',85000,0,{estimateEvidence:'hypothesis'}),
    plan('overdue',82000,0,{reviewDate:'2026-11-28'}),
    plan('reviewed',88000,0,{status:'reviewed',periodConfirmationCurrent:true}),
    plan('lower',10000,0),plan('lowest',9000,0),
  ];
  const opts={today:'2026-12-01'};
  const result=rankTakeHomeActions(rows,{deployableCents:50000,gapCents:60000},opts);
  assert.deepEqual(result.ranked.map(x=>[x.id,x.gapLeftCents]),[['funded-with-setup',15000],['funded',35000],['lower',50000]]);
  assert.equal(result.fundingOrEvidenceBlocked,1);
  assert.equal(rankTakeHomeActions(rows,{deployableCents:null,gapCents:60000},opts).ranked.length,0);
  assert.equal(rankTakeHomeActions(rows,{deployableCents:50000,gapCents:null},opts).ranked[0].gapLeftCents,null);
});

test('repeat cost leads require all three verified months and never infer a saving from a one-time cost',()=>{
  const expense=(date,category,value)=>({date,kind:'expense',lines:[
    {domain:'business',group:'Cash',name:'Bank',credit:value,debit:0},
    {domain:'business',group:'Expense',name:category,credit:0,debit:value},
  ]});
  const state={summary:{businessDebt:0},verifiedMonths:['2026-09','2026-10','2026-11'],
    journal:[expense('2026-09-04','Software',8000),expense('2026-10-04','Software',10000),expense('2026-11-04','Software',9000),
      expense('2026-11-04','One-time repair',50000)]};
  const lines=takeHomeLeads(state,'2026-11');
  assert.equal(lines.length,1);assert.match(lines[0],/Software.*\$80\.00.*Confirm actual avoidable cost/);
  assert.doesNotMatch(lines.join(' '),/repair/);
  assert.deepEqual(takeHomeLeads({...state,verifiedMonths:['2026-10','2026-11']},'2026-11'),[]);
});

test('dashboard reports a concrete $600 gap only from six verified closes and uses the last completed period for actuals',()=>{
  const state={summary:{sustainable:180000,deployable:50000,businessReceivables:60000},
    verifiedMonths:['2026-06','2026-07','2026-08','2026-09','2026-10','2026-11'],journal:[],decisions:[]};
  const full=takeHomeDashboard(state,[],'2026-12-18');
  assert.match(full.text,/Gap to \$2,400: \$600\.00/);assert.match(full.text,/2026-11 recorded owner cash · verified/);
  assert.match(full.text,/does not close a recurring gap/);
  assert.match(full.text,/unrecorded owner taxes or costs can reduce take-home/);
  const unknown=takeHomeDashboard({...state,verifiedMonths:['2026-11']},[],'2026-12-18');
  assert.match(unknown.text,/Gap to \$2,400: Not established/);
  assert.doesNotMatch(unknown.text,/\$600\.00/);
  assert.equal(full.keyboard.inline_keyboard[0][0].text,'Plan action');
  assert.match(takeHomeDashboard({...state,summary:{...state.summary,sustainable:265000}},[],'2026-12-18').text,
    /Next: \$3,000\.00\/month · gap \$350\.00/);
});
