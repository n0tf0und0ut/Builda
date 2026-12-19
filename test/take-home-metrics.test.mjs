import test from 'node:test';
import assert from 'node:assert/strict';
import { replay } from '../builda-engine.mjs';
import { takeHomeMetrics } from '../src/take-home-metrics.mjs';

const today='2026-08-12';
const six=['2026-02','2026-03','2026-04','2026-05','2026-06','2026-07'];

test('exact effective transfers distinguish gross draw, owner cash returned and intra-business movement',()=>{
 const rows=[];
 const add=(date,kind,fields)=>{
  const id='row-'+(rows.length+1); rows.push({seq:rows.length+1,id,event:{date,kind,...fields}}); return id;
 };
 add('2026-06-01','account',{name:'Business',domain:'business',amount:'5000'});
 add('2026-06-01','account',{name:'Reserve',domain:'business',amount:'1000'});
 add('2026-06-01','account',{name:'Personal',domain:'personal',amount:'1000'});
 const edited=add('2026-07-07','transfer',{account:'Business',to:'Personal',amount:'1000.12'});
 add('2026-07-08','transfer',{account:'Personal',to:'Business',amount:'100.02'});
 add('2026-07-09','transfer',{account:'Business',to:'Reserve',amount:'1000'});
 const voided=add('2026-07-10','transfer',{account:'Business',to:'Personal',amount:'450'});
 add('2026-07-11','inflow',{account:'Business',amount:'91'});
 add('2026-07-12','expense',{account:'Personal',category:'Rent',amount:'30'});
 add('2026-07-13','debt',{name:'Personal debt',domain:'personal',amount:'1250'});
 add('2026-07-14','repay',{name:'Personal debt',account:'Personal',amount:'225.10'});
 add('2026-07-14','expense',{account:'Personal',category:'Debt interest',amount:'25.01'});
 add('2026-07-15','debt',{name:'Business debt',domain:'business',amount:'900'});
 add('2026-07-16','repay',{name:'Business debt',account:'Business',amount:'50'});
 add('2026-07-16','expense',{account:'Business',category:'Debt interest',amount:'5'});
 add('2026-08-01','transfer',{account:'Business',to:'Personal',amount:'50'});
 add('2026-08-02','correct',{target:edited,reason:'Matched statement',replacement:{
  date:'2026-07-07',kind:'transfer',account:'Business',to:'Personal',amount:'902.36'}});
 add('2026-08-03','correct',{target:voided,reason:'Duplicate',replacement:null});
 const state=replay(rows,today);
 const july=takeHomeMetrics(state,{period:'2026-07',today});
 assert.equal(july.periodStatus,'unverified');
 assert.equal(july.withdrawalsCents,90236);
 assert.equal(july.contributionsCents,10002);
 assert.equal(july.netOwnerCashCents,80234);
 assert.equal(july.personalDebtPaidCents,25011);
 assert.equal(july.netOwnerCashAfterPersonalDebtCents,55223);
 assert.equal(july.targetCents,240000);
 assert.equal(takeHomeMetrics({...state,summary:{...state.summary,sustainable:240000},verifiedMonths:six},{period:'2026-07',today}).gapCents,0);
 assert.equal(july.sustainableCents,null);
 const august=takeHomeMetrics(state,{today});
 assert.equal(august.periodStatus,'in-progress');
 assert.equal(august.withdrawalsCents,5000);
 assert.equal(august.contributionsCents,0);
 assert.equal(august.netOwnerCashCents,5000);
 assert.equal(takeHomeMetrics(state,{period:'2026-05',today}).withdrawalsCents,null);
 assert.equal(takeHomeMetrics(state,{period:'2026-06',today}).withdrawalsCents,0);
});

test('six consecutive verified closes guard affordability independently of recorded owner payments',()=>{
 const state={summary:{sustainable:245000},verifiedMonths:six,journal:[]};
 const july=takeHomeMetrics(state,{period:'2026-07',today});
 assert.equal(july.periodStatus,'verified');
 assert.equal(july.netOwnerCashCents,0);
 assert.equal(july.sustainableCents,245000);
 assert.equal(july.targetCents,240000);
 assert.equal(july.gapCents,0);
 assert.equal(july.nextTargetCents,300000);
 assert.deepEqual(july.milestones,[{targetCents:240000,gapCents:0,reached:true},
  {targetCents:300000,gapCents:55000,reached:false},{targetCents:350000,gapCents:105000,reached:false}]);
 const gap=takeHomeMetrics({...state,summary:{sustainable:205023}},{today});
 assert.equal(gap.gapCents,34977);
 const zero=takeHomeMetrics({...state,summary:{sustainable:0}},{today});
 assert.equal(zero.sustainableCents,0);
 assert.equal(zero.gapCents,240000);
 const unknown=takeHomeMetrics({...state,summary:{sustainable:null}},{today});
 assert.equal(unknown.verifiedCloseCount,6);
 assert.equal(unknown.gapCents,null);
 assert.equal(unknown.milestones[0].reached,null);
 const older=takeHomeMetrics({...state,verifiedMonths:['2026-01',...six.filter(m=>m!=='2026-06')]},{today});
 assert.equal(older.verifiedCloseCount,5);
 assert.equal(older.sustainableCents,null);
 assert.equal(older.nextTargetCents,240000);
 const incomplete=takeHomeMetrics({...state,journal:undefined},{period:'2026-07',today});
 assert.equal(incomplete.periodVerified,true);
 assert.equal(incomplete.netOwnerCashCents,null);
 assert.throws(()=>takeHomeMetrics(state,{period:'2026-09',today}),/earlier business month/);
 assert.throws(()=>takeHomeMetrics(state,{today:'2026-02-30'}),/earlier business month/);
});
