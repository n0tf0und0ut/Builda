import { liquidityReview } from '../builda-liquidity.mjs';
import { simulate } from '../builda-engine.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { replay } from '../builda-engine.mjs';
import { monthlyOwnerCashCapacity } from '../builda-progression.mjs';

test('six verified closes do not let a one-time asset receipt create an employment replacement milestone',()=>{
 const rows=[];
 const add=(date,kind,rest)=>rows.push({seq:rows.length+1,id:'activity-'+(rows.length+1),event:{date,kind,...rest}});
 // Manual expected amounts: $3,500 collections x 6. April alone has a $1,250 inventory
 // cash investment, offset by selling equipment at its $1,250 carrying value.
 // April reported cash flow and profit are $3,500, but qualifying cash is $2,250.
 add('2026-01-01','account',{name:'Cash',domain:'business',amount:'20000'});
 add('2026-01-01','settings',{businessReserve:'1000',personalReserve:'1000',monthlyTax:'100',
  monthlyWorkingCapital:'100',monthlyBusinessExpenses:'50',monthlyPersonalExpenses:'100'});
 add('2026-01-01','product',{name:'Stock'});
 add('2026-01-01','openingStock',{product:'Stock',quantity:'100',unit:'g',amount:'0'});
 add('2026-01-01','product',{name:'Expansion stock'});
 add('2026-01-01','asset',{name:'Equipment',domain:'business',amount:'1250'});
 for(let i=1;i<=6;i++){
  const month='2026-0'+i;
  add(month+'-10','sale',{product:'Stock',quantity:'1',unit:'g',amount:'3500',received:'3500',
   settled:true,account:'Cash',method:'pickup'});
  if(i===4){
   add(month+'-11','purchase',{product:'Expansion stock',quantity:'10',unit:'g',amount:'1250',paid:'1250',account:'Cash'});
   add(month+'-12','assetDisposal',{name:'Equipment',account:'Cash',amount:'1250'});
  }
  add(new Date(Date.UTC(2026,i,0)).toISOString().slice(0,10),'reconcile',
   {account:'Cash',amount:String(20000+3500*i),statementRef:'Bank statement '+month,note:'Matches'});
  add('2026-0'+(i+1)+'-01','monthClose',{period:month,note:'Verified'});
 }
 const s=replay(rows,'2026-07-02');
 const april=s.monthly.find(x=>x.month==='2026-04');
 assert.equal(s.verifiedMonths.length,6);
 assert.equal(april.businessCashFlow,350000);
 assert.equal(april.netProfit,350000);
 assert.equal(april.assetDisposalProceeds,125000);
 assert.equal(s.summary.sustainable,205000);
 assert.deepEqual(s.levels.map(x=>[x.target,x.achieved]),[[240000,false],[300000,false],[350000,false]]);
 assert.equal(s.achievements.some(x=>x.metric.startsWith('historical monthly cash capacity')),false);
 assert.equal(replay(rows.slice(0,-1),'2026-07-02').summary.sustainable,null);
});

test('a pre-field monthly projection cannot certify zero disposal proceeds',()=>{
 assert.equal(monthlyOwnerCashCapacity({netProfit:400000,businessCashFlow:400000,debtRepaid:0},{monthlyTax:0,monthlyWorkingCapital:0}),null);
});

test('fully credit-settled sales and at-cost equipment disposals cannot be repeated as operating cash in the forecast',()=>{
 const rows=[];
 const add=(date,kind,rest)=>{const id='fixture-'+(rows.length+1);
  rows.push({seq:rows.length+1,id,event:{date,kind,...rest}});return id;};
 const opening='2025-12-31';
 add(opening,'account',{name:'Cash',domain:'business',amount:'0'});
 add(opening,'settings',{businessReserve:'0',personalReserve:'0',monthlyTax:'0',monthlyWorkingCapital:'0',
  monthlyBusinessExpenses:'0',monthlyPersonalExpenses:'0'});
 add(opening,'product',{name:'Stock'});
 add(opening,'openingStock',{product:'Stock',quantity:'6',unit:'g',amount:'0'});
 add(opening,'customer',{name:'Customer',customerId:'customer'});
 const creditId=add(opening,'creditIssue',{customer:'Customer',customerId:'customer',creditType:'goodwill',
   amount:'21000',reason:'Documented opening credit'});
 for(let i=1;i<=6;i++)add(opening,'asset',{name:'Equipment '+i,domain:'business',amount:'3500'});
 for(let i=1;i<=6;i++){
  const month='2026-0'+i,name='Equipment '+i;
  // At carrying value: cash proceeds are $3,500 and accounting gain is $0.
  add(month+'-10','sale',{product:'Stock',quantity:'1',unit:'g',amount:'3500',received:'0',customer:'Customer',
    customerId:'customer',creditId,creditApplied:'3500',closeOrder:true,settled:true,account:'Cash',method:'pickup'});
  add(month+'-11','assetDisposal',{name,account:'Cash',amount:'3500'});
  add(new Date(Date.UTC(2026,i,0)).toISOString().slice(0,10),'reconcile',
   {account:'Cash',amount:String(3500*i),statementRef:'Bank statement '+month,note:'Matches'});
  add('2026-0'+(i+1)+'-01','monthClose',{period:month,note:'Verified'});
 }
 const state=replay(rows,'2026-07-02');
 const june=state.monthly.find(x=>x.month==='2026-06');
 assert.equal(june.netProfit,350000);
 assert.equal(june.assetGain,0);
 assert.equal(june.businessCashFlow,350000);
 assert.equal(state.summary.sustainable,0);
 assert.deepEqual(state.forecast.samples.map(x=>x.netCash),Array(6).fill(0));
 assert.deepEqual(state.forecast.scenarios.map(x=>x.monthlyCash),[0,0,0]);
});

test('cash protection nets credits and rewards exactly once and blocks spending on unknown debt service',()=>{
  const now='2026-07-10', rows=[];
  const add=(kind,fields)=>{const n=rows.length+1,id='funds'+n;
    rows.push({id,seq:n,event:{kind,date:now,...fields}});return id;};
  add('account',{name:'Cash',domain:'business',amount:'10000'});
  add('settings',{businessReserve:'2000',monthlyTax:'500',monthlyWorkingCapital:'1500',personalReserve:'0',monthlyBusinessExpenses:'0',monthlyPersonalExpenses:'0'});
  add('bill',{name:'Supplier',domain:'business',amount:'2000',category:'Materials'});
  add('customer',{customerId:'customer-1',name:'Fixture Customer'});
  add('creditIssue',{customerId:'customer-1',customer:'Fixture Customer',creditType:'goodwill',amount:'1200',reason:'Documented credit'});
  add('debt',{name:'Loan',domain:'business',amount:'2000'});
  const unknown=replay(rows,now);
  assert.equal(unknown.summary.deployable,null);
  assert.equal(unknown.allocation,null);
  assert.equal(unknown.summary.liquidity.remainingAfterKnownProtections,280000);
  add('debtPaymentReview',{name:'Loan',reviewedPrincipal:'2000',amount:'600',through:'2026-09-01',note:'Verified lender statement'});
  const covered=replay(rows,now);
  assert.equal(covered.summary.deployable,220000);
  assert.equal(covered.allocation.debtRepayment,null,'Do not blindly pay more while the principal portion of service is unknown');
  assert.equal(covered.summary.businessCash,1000000,'Review is not a payment');
  assert.equal(covered.summary.businessDebt,200000);
  add('repay',{name:'Loan',account:'Cash',amount:'100'});
  assert.equal(replay(rows,now).summary.deployable,null,'An old statement cannot silently cover a modified principal');
  assert.equal(replay(rows.slice(0,-1),'2026-08-10').summary.deployable,null,'Insufficient horizon is unknown, not zero');
});

test('transfer from earned unissued loyalty to issued credit cannot reduce cash protections twice',()=>{
  const base={today:'2026-07-10',businessCash:1_000_000,businessDebt:0,businessPayables:200_000,businessAccountKnown:true,debts:[],
    settings:{businessReserve:200_000,monthlyTax:50_000,monthlyWorkingCapital:150_000},
    customerCreditLiability:120_000,loyaltyRewardPayable:30_000,unpricedLoyalty:false};
  assert.equal(liquidityReview(base).available,250_000);
  assert.equal(liquidityReview({...base,customerCreditLiability:150_000,loyaltyRewardPayable:0}).available,250_000);
  assert.equal(liquidityReview({...base,loyaltyRewardPayable:0,unpricedLoyalty:true}).available,null);
});

test('stress scenarios show negative protection headroom even while bank cash is positive',()=>{
  const state={settings:{businessReserve:200000},summary:{businessCash:1000000,businessDebt:0,personalCash:0,
    deployable:400000,liquidity:{cashAfterProtections:400000}}};
  const result=simulate(state,{months:'3',monthlySurplus:'0',repayment:'0',reinvestment:'0',reserves:'0',oneTimeShock:'5000'});
  assert.equal(result.stress.endingBankCash,500000);
  assert.equal(result.stress.endingProtectionHeadroom,-100000);
  assert.equal(result.stress.firstProtectionBreachMonth,0);
});
