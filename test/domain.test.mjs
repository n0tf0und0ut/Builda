import test from 'node:test';
import assert from 'node:assert/strict';
import {replay,weight,simulate,dayAt} from '../builda-engine.mjs';
const date='2026-12-01';
const row=(kind,fields,i)=>({seq:i,id:'id-'+i,event:{kind,date,...fields}});
const entries=[
 row('account',{name:'Cash',domain:'business',amount:'1000'},1),
 row('account',{name:'Personal',domain:'personal',amount:'100'},2),
 row('product',{name:'Product'},3),
 row('purchase',{product:'Product',quantity:'1',unit:'oz',amount:'100',account:'Cash'},4),
 row('sale',{product:'Product',quantity:'0.5',unit:'oz',amount:'90',received:'40',account:'Cash',method:'pickup',customer:'C'},5),
 row('debt',{name:'Debt',domain:'business',amount:'200'},6),
 row('repay',{name:'Debt',account:'Cash',amount:'50'},7),
 row('transfer',{account:'Cash',to:'Personal',amount:'20'},8)
];
test('exact mass normalization, weighted cost, partial receipt, debt and owner transfer',()=>{
 assert.equal(weight('1','oz'),28349523125);assert.equal(weight('28.349523','g'),28349523000);
 const s=replay(entries,date);
 assert.equal(s.summary.businessCash,87000);assert.equal(s.summary.personalCash,12000);assert.equal(s.summary.inventory,5000);
 assert.equal(s.summary.receivables,5000);assert.equal(s.summary.businessDebt,15000);assert.equal(s.summary.netWorth,94000);
 assert.equal(s.monthly[0].netProfit,4000);assert.equal(s.customers[0].outstanding,5000);assert.equal(s.summary.sustainable,null);
 const collected=replay([...entries,row('collect',{sale:'id-5',account:'Cash',amount:'50'},9)],date);
 assert.equal(collected.summary.receivables,0);assert.equal(collected.summary.netWorth,s.summary.netWorth);
});
test('correction replays all downstream costs and rejects impossible history',()=>{
 const replacement={...entries[3].event,amount:'120'};
 const revised=replay([...entries,{seq:9,id:'c',event:{kind:'correct',target:'id-4',replacement}}],date);
 assert.equal(revised.monthly[0].netProfit,3000);assert.equal(revised.summary.inventory,6000);
 assert.throws(()=>replay([...entries,{seq:9,id:'c',event:{kind:'correct',target:'id-4',replacement:null}}],date),/inventory/);
 assert.throws(()=>replay([...entries,row('sale',{product:'Product',quantity:'2',unit:'oz',amount:'10',received:'0',method:'delivery'},9)],date),/inventory/);
});
test('scenario is read-only and constrained by cash and debt',()=>{
 const state=replay([...entries,row('settings',{businessReserve:'100',personalReserve:'50',monthlyTax:'25',monthlyWorkingCapital:'10',monthlyPersonalExpenses:'50',monthlyBusinessExpenses:'100'},9)],date);
 const before=JSON.stringify(state);const r=simulate(state,{months:'12',monthlySurplus:'100',repayment:'100',reinvestment:'100',reserves:'100'});
 assert.equal(r.remainingBusinessDebt,5000);assert.equal(JSON.stringify(state),before);assert.throws(()=>simulate(state,{months:'12',monthlySurplus:'100',repayment:'200',reinvestment:'0',reserves:'0'}),/debt/);
});
test('payables, recorded refund and physical return do not execute transactions',()=>{
 const input=[...entries,
  row('purchase',{product:'Product',quantity:'1',unit:'oz',amount:'120',paid:'20',account:'Cash',supplier:'Supplier'},9),
  row('payPayable',{payable:'id-9',account:'Cash',amount:'30'},10),
  row('refund',{sale:'id-5',amount:'20',credit:'10',account:'Cash'},11),
  row('returnStock',{sale:'id-5',quantity:'0.5',unit:'oz'},12)];
 const s=replay(input,date);
 assert.equal(s.payables[0].balance,7000);assert.equal(s.summary.receivables,4000);assert.equal(s.summary.inventory,22000);
 assert.equal(s.monthly[0].revenue,7000);assert.equal(s.monthly[0].cogs,0);
 assert.equal(s.summary.businessCash,81000);assert.equal(s.customers[0].outstanding,4000);
});
test('explicit closed periods are required and later corrections invalidate qualification',()=>{
 const rows=[{...entries[0],event:{...entries[0].event,date:'2026-05-01',amount:'10000'}}];
 for(let i=6;i<=11;i++){const m=String(i).padStart(2,'0'),next=String(i+1).padStart(2,'0');
  rows.push({seq:rows.length+1,id:'match-'+m,event:{kind:'reconcile',date:new Date(Date.UTC(2026,i,0)).toISOString().slice(0,10),account:'Cash',amount:'10000',statementRef:'Statement '+m,note:'Cash matches'}});
  rows.push({seq:rows.length+1,id:'close-'+m,event:{kind:'monthClose',date:'2026-'+next+'-01',period:'2026-'+m,note:'Verified records complete'}});
 }
 rows.push(row('settings',{businessReserve:'100',personalReserve:'50',monthlyTax:'25',monthlyWorkingCapital:'10',monthlyPersonalExpenses:'50',monthlyBusinessExpenses:'100'},rows.length+1));
 const s=replay(rows,date);assert.equal(s.closedMonths.length,6);assert.equal(s.verifiedMonths.length,6);assert.equal(s.summary.sustainable,0);
 const newExpense={seq:rows.length+1,id:'late',event:{kind:'account',date:'2026-06-15',name:'New Cash Account',domain:'business',amount:'0'}};
 const revised=replay([...rows,newExpense],date);assert.equal(revised.closedMonths.length,0);assert.equal(revised.summary.sustainable,null);
});

test('one sale captures delivery cost and time, and cannot refund cash not received',()=>{
 const input=[...entries.slice(0,4),row('sale',{product:'Product',quantity:'0.5',unit:'oz',amount:'90',received:'40',account:'Cash',method:'delivery',customer:'C',distributionCost:'10',minutes:'30'},5)];
 const s=replay(input,date);assert.equal(s.summary.businessCash,93000);assert.equal(s.monthly[0].netProfit,3000);assert.equal(s.monthly[0].profitPerHour,6000);
 assert.equal(s.analytics.distribution[0].contribution,3000);
 assert.throws(()=>replay([...input,row('refund',{sale:'id-5',amount:'50',credit:'0',account:'Cash'},6)],date),/received/);
});

test('customer issues are private recorded facts and resolution changes priorities without moving money',()=>{
 const feedback=row('customerFeedback',{name:'Late pickup',customer:'C',method:'pickup',feedbackType:'issue',note:'Waited longer than agreed'},9);
 const before=replay(entries,date),open=replay([...entries,feedback],date);
 assert.equal(open.customerExperience.openIssues,1);
 assert.equal(open.insights[0].kind,'customer');
 assert.deepEqual(open.summary,before.summary);
 const closed=replay([...entries,feedback,row('resolveFeedback',{feedback:'id-9',note:'Agreed pickup window'},10)],date);
 assert.equal(closed.customerExperience.openIssues,0);assert.equal(closed.customerExperience.resolvedIssues,1);
 assert.equal(closed.insights.some(x=>x.kind==='customer'),false);
 assert.deepEqual(closed.summary,before.summary);
});

test('strategy objectives prioritize service and record accountable outcomes without changing finance',()=>{
 const rows=[...entries,row('customerFeedback',{name:'Service delay',method:'delivery',feedbackType:'issue'},9),row('strategyDecision',{name:'Improve reliability',metric:'Late deliveries',baseline:'3',target:'0',reviewDate:'2026-12-07',note:'Agree clear delivery windows'},10),row('strategyOutcome',{decision:'id-10',result:'partly met',actual:'1',note:'One delay remained'},11)];
 const s=replay(rows,date);assert.equal(s.strategy.objectives[0].id,'service');assert.equal(s.decisions[0].outcome.actual,'1');assert.deepEqual(s.summary,replay(entries,date).summary);
});
test('stress simulation explicitly models a cash shortfall and never mutates records',()=>{
 const s=replay([...entries,row('settings',{businessReserve:'100',personalReserve:'50',monthlyTax:'25',monthlyWorkingCapital:'10',monthlyPersonalExpenses:'50',monthlyBusinessExpenses:'100'},9)],date);
 const before=JSON.stringify(s);const r=simulate(s,{months:'12',monthlySurplus:'100',repayment:'0',reinvestment:'0',reserves:'0',monthlyShock:'300',oneTimeShock:'100'});
 assert.equal(r.stress.endingUnallocatedCash,-163000);assert.equal(r.stress.firstShortfallMonth,4);assert.equal(r.stress.reserveFloorBreached,true);assert.equal(JSON.stringify(s),before);
});

test('concurrent writers, indexed history beyond 5000 events and legacy encryption preserve revisions',async t=>{
 const f=await fixture(t);f.env.BUILDA_ENABLED='1';
 const req=(path,token,body,key)=>app.fetch(new Request(origin+'/builda/api/'+path,{method:body?'POST':'GET',headers:{Origin:origin,'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{}),...(key?{'Idempotency-Key':key}:{})},body:body?JSON.stringify(body):undefined}),f.env);
 const login=await req('session',null,{initData:launch(f.env.BOT_TOKEN,Date.now()),verifier:verifier()});
 const {token}=await login.json();
 const date=dayAt(Date.now()),id=randomUUID();
 const body={version:0,event:{kind:'account',domain:'business',name:'Till',amount:'50',date}};
 const dup=await Promise.all([req('record',token,body,id),req('record',token,body,id)]);
 assert.deepEqual(dup.map(r=>r.status),[200,200]);
 const contenders=await Promise.all(['3','5'].map(amount=>req('record',token,{version:1,event:{kind:'expense',account:'Till',amount,category:'Fuel',date}},randomUUID())));
 assert.deepEqual(contenders.map(r=>r.status).sort(),[200,409]);
 const sql=f.db.sqlite;
 assert.equal(sql.prepare("SELECT count(*) n FROM builda_events WHERE event LIKE 'v1.%'").get().n,2);
 const insert=sql.prepare("INSERT INTO builda_events(id,admin,created,event) VALUES(?, '10', 1, ?)");
 sql.exec('BEGIN');
 for(let i=0;i<5010;i++)insert.run(randomUUID(),JSON.stringify({kind:'time',minutes:'1',date}));
 sql.exec('COMMIT');
 async function settledState(){
  for(;;){const response=await req('state',token);if(response.status===429){throw Error('Test migration exhausted the fixture rate bucket');}if(response.status!==202){assert.equal(response.status,200);return response.json();}}
 }
 const state=await settledState();
 assert.equal(state.version,5012);assert.equal(state.history.length,100);
 const page=await (await req('history?before='+state.history.at(-1).seq,token)).json();
 assert.equal(page.history[0].seq,4912);
 assert.equal((await (await req('encrypt-history',token,{})).json()).processed,32);
 const after=await settledState();assert.deepEqual(after,state);
 assert.equal((await (await req('export',token)).json()).events.length,5012);
});

test('asset lifecycle, accrued expenses and borrowing separate operating profit from financing',()=>{
 const rows=[entries[0],entries[1]];
 const push=(kind,fields)=>rows.push(row(kind,fields,rows.length+1));
 push('borrow',{account:'Cash',name:'Loan',amount:'200'});
 push('assetPurchase',{account:'Cash',name:'Equipment',amount:'100'});
 push('assetDisposal',{account:'Cash',name:'Equipment',amount:'130'});
 push('bill',{domain:'business',name:'Repair',category:'Maintenance',amount:'25'});
 push('payPayable',{payable:'id-6',account:'Cash',amount:'10'});
 push('bill',{domain:'personal',name:'Grocer',category:'Food',amount:'5'});
 const s=replay(rows,date);
 assert.equal(s.summary.businessDebt,20000);assert.equal(s.summary.businessPayables,1500);
 assert.equal(s.monthly[0].netProfit,500);assert.equal(s.summary.businessEquity,100500);
 assert.equal(s.summary.personalWorth,9500);
 for(const j of s.journal)for(const domain of ['business','personal'])assert.equal(j.lines.filter(l=>l.domain===domain).reduce((v,l)=>v+l.debit-l.credit,0),0);
 push('assetDisposal',{account:'Cash',name:'Equipment',amount:'1'});
 assert.throws(()=>replay(rows,date),/disposed/);
});

test('backdating a customer observation leaves verified financial history intact',()=>{
 const rows=[entries[0],row('monthClose',{date:'2026-12-01',period:'2026-11',note:'Closed'},2)];
 rows.push(row('customerFeedback',{date:'2026-11-10',name:'Service',method:'general',feedbackType:'positive'},3));
 assert.deepEqual(replay(rows,date).closedMonths,['2026-11']);
});

test('private scenario keeps earmarked reserves owned and owner draws out of operating cash',()=>{
 const state=replay([...entries,row('settings',{businessReserve:'100',personalReserve:'0',monthlyTax:'0',monthlyWorkingCapital:'0',monthlyPersonalExpenses:'0',monthlyBusinessExpenses:'0'},9)],date);
 const r=simulate(state,{months:'1',monthlySurplus:'0',repayment:'0',reinvestment:'0',reserves:'700',personalIncome:'20',oneTimeShock:'60'});
 assert.equal(r.stress.endingUnallocatedCash,9000);
 assert.equal(r.stress.reserveFloorBreached,false);
 assert.equal(r.alternatives.personalCashAfterDraw,14000);
 assert.equal(state.summary.businessCash,87000);
});

test('opening receivables move to the correct cash account without fabricating a sale',()=>{
 const rows=[...entries.slice(0,2),
  row('openingReceivable',{name:'Old invoice',domain:'business',amount:'30'},3),
  row('openingReceivable',{name:'Personal loan owed to me',domain:'personal',amount:'20'},4)];
 const before=replay(rows,date);
 assert.equal(before.summary.personalWorth,12000);assert.equal(before.summary.businessEquity,103000);
 assert.throws(()=>replay([...rows,row('collect',{sale:'id-4',account:'Cash',amount:'20'},5)],date),/personal/);
 const after=replay([...rows,row('collect',{sale:'id-4',account:'Personal',amount:'20'},5)],date);
 assert.equal(after.summary.netWorth,before.summary.netWorth);assert.equal(after.summary.personalReceivables,0);
 assert.equal(after.monthly[0].revenue,0);assert.equal(after.monthly[0].businessCashFlow,0);
});
