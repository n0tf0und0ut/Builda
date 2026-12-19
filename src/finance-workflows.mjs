import { TAKE_HOME_ACTION_METRIC } from './take-home-tracking.mjs';
import { debtCoverageHorizon } from '../builda-liquidity.mjs';
import { BuildaError, correctionEdits, replay } from '../builda-engine.mjs';
import { checkPeriodWrite } from './period-close.mjs';
import { randomUUID } from 'node:crypto';

const field=(key,label,kind='text',extra={})=>({key,label,kind,...extra});
const money=(key,label,extra)=>field(key,label,'money',extra);
const choice=(key,label,options,extra)=>field(key,label,'choice',{options,...extra});
const choices=(...values)=>values.map(value=>({label:value,value}));
const usd=cents=>new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(cents/100);
const snapshot=ctx=>ctx.store.state(ctx.ownerId,ctx.today);
const select=(property,filter=()=>true,label=x=>x.name,key='id')=>async ctx=>(await snapshot(ctx)).state[property].filter(filter).map(x=>({label:label(x),value:x[key]}));
const command=(id,title,fields,name,args,section='finances')=>({id,section,title,fields,async submit(ctx,v){
  const values=args(v).map(x=>String(x??''));
  if(values.some(x=>x.includes('|')||/[\r\n]/.test(x)))throw new BuildaError('Use a single line without the vertical bar character.');
  try {
    const result=await ctx.execute('/'+name+' '+values.join(' | '));
    const text=typeof result==='string'?result:result.text;
    return text.split('\n').filter(x=>!/(?:Credit|Decision|Order) ID:/.test(x)).join('\n');
  }catch(error){
    if(error instanceof BuildaError&&String(error.message).includes('/rewardreview'))
      throw new BuildaError('There is not enough business evidence to approve a reward. Open Reward value review.');
    throw error;
  }
}});
const report=(id,title,name,section='insights')=>({id,section,title,fields:[],async submit(ctx){
  const result=await ctx.execute('/'+name);return typeof result==='string'?result:result.text;
}});
const entry=(id,title,fields,event,section='finances')=>({id,title,section,fields,async submit(ctx,v){
  const r=await ctx.store.append(ctx.ownerId,{date:ctx.today,...event(v)},{requestKey:ctx.requestKey});
  return {text:r.duplicate?'Already recorded.':'Recorded successfully.'};
}});
const domain=choice('domain','Which books?',choices('business','personal'));
const account=choice('account','Cash account',select('accounts',undefined,x=>x.name,'name'),{create:'finance-account'});
const businessAccounts=select('accounts',x=>x.domain==='business',x=>x.name,'name');
const personalAccounts=select('accounts',x=>x.domain==='personal',x=>x.name,'name');
const person=choice('customer','Customer',select('customers',undefined,x=>x.name),{create:'new-customer'});
const assets=choice('asset','Asset',select('assets',x=>!x.disposed,x=>x.name,'name'),{create:'finance-asset'});
const decisionMeasures=choices('businessCash','debt','receivables','inventory').map((x,i)=>({...x,label:['Business cash','Debt balance','Receivables','Inventory'][i]}));
const reasons=field('reason','Reason');
const settingsFields=[['businessReserve','Business reserve'],['personalReserve','Personal reserve'],['monthlyTax','Monthly tax provision'],['monthlyWorkingCapital','Monthly working capital'],['monthlyPersonalExpenses','Monthly personal expenses'],['monthlyBusinessExpenses','Monthly business expenses']];

async function correctionSnapshot(ctx) {
  const {rows,version}=await snapshot(ctx);
  const targets=new Map();
  for(const r of rows){
    const edits=correctionEdits(r.event);
    if(edits)for(const e of edits){if(targets.has(e.target)) targets.set(e.target,{...targets.get(e.target),event:e.replacement});}
    else targets.set(r.id,r);
  }
  return {rows,version,targets};
}
const correctionKinds={
  account:'Opening cash',expense:'Expense',inflow:'Cash received',transfer:'Transfer',
  debt:'Opening debt',borrow:'Borrowing',repay:'Debt principal repaid',
  payable:'Opening payable',bill:'Supplier bill',payPayable:'Supplier bill payment',
  openingReceivable:'Opening receivable',collect:'Receivable collection',
  asset:'Opening asset',assetPurchase:'Asset purchase',assetDisposal:'Asset disposal',assetAdjustment:'Asset value adjustment',
};
const isCorrectable=e=>!!e&&!e.managedPeriod&&Object.hasOwn(correctionKinds,e.kind)&&typeof e.amount==='string';
const reviewedEntry=choice('entry','Entry to correct',async ctx=>{
  const {targets,version}=await correctionSnapshot(ctx);
  return [...targets.values()].reverse().filter(x=>isCorrectable(x.event)).map(x=>({
    label:[x.event.date,correctionKinds[x.event.kind],x.event.name??x.event.account,'$'+x.event.amount].filter(Boolean).join(' · '),
    value:version+':'+x.id,
  }));
});
async function prepareCorrection(ctx,v) {
  const {rows,version,targets}=await correctionSnapshot(ctx);
  const [revision,target]=String(v.entry).split(':');
  const original=targets.get(target)?.event;
  if(Number(revision)!==version||!isCorrectable(original))
    throw new BuildaError('The ledger changed. Choose the entry again to review the latest records.');
  if(!['void','replace amount'].includes(v.action))throw new BuildaError('Choose an available correction.');
  const replacement=v.action==='void'?null:{...original,amount:v.amount};
  const event={kind:'correct',target,reason:v.reason,replacement,date:ctx.today};
  checkPeriodWrite(rows,event);
  return {event,rows,version,original};
}
const summaryChanges={businessCash:'Business cash',personalCash:'Personal cash',businessDebt:'Business debt',personalDebt:'Personal debt',
  businessPayables:'Business payables',personalPayables:'Personal payables',businessReceivables:'Business receivables',
  personalReceivables:'Personal receivables',businessAssets:'Business assets',personalAssets:'Personal assets'};
function changedBalances(before,after){
  const result=[];
  const accounts=new Map([...before.accounts,...after.accounts].map(x=>[x.name,x]));
  for(const name of accounts.keys()){
    const a=before.accounts.find(x=>x.name===name),b=after.accounts.find(x=>x.name===name);
    if(a?.balance!==b?.balance)result.push(name+': '+(a?usd(a.balance):'Not recorded')+' → '+(b?usd(b.balance):'Not recorded'));
  }
  for(const [key,label] of Object.entries(summaryChanges)){
    const a=before.summary[key],b=after.summary[key];
    if(a!==b)result.push(label+': '+usd(a)+' → '+usd(b));
  }
  return result;
}

const debtSelect=choice('debt','Debt',select('debts',undefined,x=>x.name+' · '+x.domain,'name'),{create:'finance-debt'});
const reviewedDebtOptions=async ctx=>(await snapshot(ctx)).state.debts
  .filter(d=>d.balance>0)
  .map(d=>({value:{name:d.name,domain:d.domain,principal:d.balance,paymentReview:d.paymentReview?.id??null},
    label:d.name+' · '+d.domain+' · '+usd(d.balance)}));
const selectedDebt=choice('debt','Outstanding debt',reviewedDebtOptions,{create:'finance-debt'});

function sameReviewedDebt(state,v){
  const debt=state.debts.find(d=>d.name===v.debt.name&&d.domain===v.debt.domain);
  if(!debt||debt.balance<=0||debt.balance!==v.debt.principal||(debt.paymentReview?.id??null)!==v.debt.paymentReview)
    throw new BuildaError('The debt or its payment review changed. Select and recheck the debt.');
  return debt;
}
function proposalCents(value){
  if(value==null)return 0;
  if(typeof value!=='string'||!/^\d{1,9}(?:\.\d{1,2})?$/.test(value))throw new BuildaError('Enter a valid principal amount.');
  const [d,c='']=value.split('.');
  return Number(d)*100+Number(c.padEnd(2,'0'));
}
function nextDueValidation(value,_ctx,v){
  return (proposalCents(v.amount)===0?value>v.through:value<=v.through)||
    'The next due date must agree with the amount due inside the reviewed dates.';
}
async function debtView(ctx,v){
  const {state}=await snapshot(ctx);
  const debt=sameReviewedDebt(state,v), review=debt.paymentReview;
  const current=review?.through>=debtCoverageHorizon(ctx.today);
  const proposed=proposalCents(v.extra);
  if(proposed>debt.balance)throw new BuildaError('The proposed principal payment exceeds the debt balance.');
  const lines=[debt.name+' · '+debt.domain, 'Outstanding principal: '+usd(debt.balance),
    current?(review.amount===0?'Nothing due through '+review.through+'.':
      'Unpaid amount through '+review.through+': '+usd(review.amount)+'.'):'Current amount due: not verified.',
    ...(current&&review.nextDue?['Next recorded due date: '+review.nextDue]:[]),
    'No monthly payment or savings inferred.'];
  if(proposed>0){
    const accounts=state.accounts.filter(a=>a.domain===debt.domain);
    const cash=state.summary[debt.domain+'Cash'];
    lines.push('', 'Optional extra principal: '+usd(proposed), 'Principal afterward: '+usd(debt.balance-proposed),
      accounts.length?'Recorded '+debt.domain+' cash: '+usd(cash)+' → '+usd(cash-proposed):'Cash effect: not enough account data.');
    if(debt.domain==='business'){
      const headroom=state.summary.liquidity?.cashAfterProtections;
      if(Number.isSafeInteger(headroom)){
        const leftover=headroom-proposed;
        lines.push('Cash after existing protections and extra payment: '+usd(leftover)+
          (leftover<0?' · falls below recorded protections.':'.'));
      }else lines.push('Protected cash: not verified. Affordability is unknown.');
    }else lines.push('Personal cash shown before other obligations.');
    lines.push('Extra payment only; scheduled amounts stay reserved. Quote any interest or fees separately. No payment is sent.');
  }
  return lines.join('\n');
}
const debtViewWorkflow={id:'debt-balance-preview',title:'Debt balance and payment preview',section:'finances',readOnly:true,
  fields:[selectedDebt,money('extra','Optional extra principal payment',{optional:true,min:0,
    validate:(v,_ctx,values)=>proposalCents(v)<=values.debt.principal||'Enter no more than the outstanding principal.'})],
  preview:debtView,submit:debtView};
const debtAccount=choice('account','Account that paid the interest',async(ctx,v)=>{
  const {state}=await snapshot(ctx);
  const debt=state.debts.find(d=>d.name===v.debt);
  return debt?state.accounts.filter(a=>a.domain===debt.domain).map(a=>({label:a.name+' · '+a.domain,value:a.name})):[];
},{create:'finance-account'});
const debtInterest={
  id:'finance-interest',section:'finances',title:'Record debt interest paid',
  fields:[debtSelect,debtAccount,money('amount','Interest actually paid',{min:'0.01'}),field('date','Payment date','date',{optional:true})],
  async preview(_ctx,v){
    return ['Debt: '+v.debt,'Account: '+v.account,'Interest expense: $'+v.amount,
      'This records interest already paid. Debt principal will not change.'].join('\n');
  },
  async submit(ctx,v){
    if(await ctx.store.findRecordedRequest?.(ctx.ownerId,ctx.requestKey))return {text:'Already recorded.'};
    const {state,version}=await snapshot(ctx);
    const debt=state.debts.find(x=>x.name===v.debt), cash=state.accounts.find(x=>x.name===v.account);
    if(!debt||!cash||cash.domain!==debt.domain)
      throw new BuildaError('Choose an account in the same books as the debt.');
    const event={kind:'expense',account:cash.name,category:'Debt interest',amount:v.amount,date:v.date??ctx.today,note:'Interest paid on '+debt.name};
    const result=await ctx.store.append(ctx.ownerId,event,{requestKey:ctx.requestKey,expectedRevision:version});
    return {text:result.duplicate?'Already recorded.':'Interest recorded as an expense. Principal is unchanged.'};
  },
};

export const financeWorkflows=[
  debtInterest,
  entry('finance-account','Open cash account',[field('name','Account name'),domain,money('amount','Opening balance')],v=>({kind:'account',...v}),'setup'),
  entry('finance-debt','Record existing debt',[field('name','Debt name'),domain,money('amount','Outstanding principal')],v=>({kind:'debt',...v}),'setup'),
  debtViewWorkflow,
  {id:'debt-payment-review',title:'Record debt payment coverage',section:'finances',
    fields:[selectedDebt,
      field('through','Statement coverage through','date',{future:true,validate:(value,ctx)=>value>=debtCoverageHorizon(ctx.today)||
        'Choose a date at least 30 calendar days from today.'}),
      money('amount','Still due through that date (principal and interest)',{min:0}),
      field('note','Statement or schedule reference'),
      field('nextDue','Next actual due date','date',{optional:true,future:true,validate:nextDueValidation})],
    async preview(ctx,v){
      const {state}=await snapshot(ctx), debt=sameReviewedDebt(state,v);
      return 'Verified unpaid amount: $'+v.amount+' through '+v.through+' ('+debt.domain+'). '+
        'Confirm zero only if there is nothing due in that period. This does not set a monthly payment.'+
        (debt.domain==='business'?' Include unpaid statements and upcoming payments once; exclude supplier payables already recorded.':' Personal debt does not reduce business cash.');
    },
    async submit(ctx,v){
      if(await ctx.store.findRecordedRequest?.(ctx.ownerId,ctx.requestKey))return 'Debt payment coverage was already recorded.';
      const {state,version}=await snapshot(ctx), debt=sameReviewedDebt(state,v);
      await ctx.store.append(ctx.ownerId,{kind:'debtPaymentReview',date:ctx.today,name:debt.name,
        reviewedPrincipal:(debt.balance/100).toFixed(2),amount:v.amount,through:v.through,note:v.note,
        ...(v.nextDue?{nextDue:v.nextDue}:{})},{expectedRevision:version,requestKey:ctx.requestKey});
      return 'Debt payment coverage recorded. No payment was sent or ledger balance changed.';
    }},
  entry('finance-asset','Record noncash asset',[field('name','Asset name'),domain,money('amount','Opening value')],v=>({kind:'asset',...v}),'setup'),
  entry('finance-ap','Record opening payable',[field('name','Bill or supplier name'),domain,money('amount','Outstanding balance')],v=>({kind:'payable',...v}),'setup'),
  entry('finance-ar','Record opening receivable',[field('name','Receivable name'),domain,money('amount','Outstanding balance')],v=>({kind:'openingReceivable',...v}),'setup'),
  entry('owner-contribution','Record owner contribution',[choice('from','From personal account',personalAccounts,{create:'finance-account'}),choice('to','To business account',businessAccounts,{create:'finance-account'}),money('amount','Amount moved')],v=>({kind:'transfer',account:v.from,to:v.to,amount:v.amount})),
  entry('owner-withdrawal','Record owner withdrawal',[choice('from','From business account',businessAccounts,{create:'finance-account'}),choice('to','To personal account',personalAccounts,{create:'finance-account'}),money('amount','Amount moved')],v=>({kind:'transfer',account:v.from,to:v.to,amount:v.amount})),
  entry('finance-asset-value','Adjust recorded asset value',[assets,money('amount','Verified current value'),reasons],v=>({kind:'assetAdjustment',name:v.asset,amount:v.amount,note:v.reason})),
  entry('finance-asset-buy','Record asset purchase',[field('name','Asset name'),account,money('amount','Cost paid')],v=>({kind:'assetPurchase',...v})),
  entry('finance-asset-sell','Record asset disposal',[assets,account,money('amount','Proceeds received')],v=>({kind:'assetDisposal',name:v.asset,account:v.account,amount:v.amount})),
  command('finance-assumptions','Set reserves and monthly costs',settingsFields.map(([k,l])=>money(k,l)), 'settings',v=>settingsFields.map(([k])=>v[k]),'settings'),
  {...command('finance-scenario','Model a cash scenario',[field('months','Months','integer'),...['Monthly surplus','Debt repayment','Reinvestment','Reserve allocation','Personal draw','Monthly cash shock','One-time cash shock'].map((l,i)=>money('m'+i,l))],'simulate',v=>[v.months,...Array.from({length:7},(_,i)=>v['m'+i])],'insights'),readOnly:true,resultLabel:'Run scenario'},
  command('finance-decision','Record a business decision',[field('name','Decision'),field('metric','Measure'),field('baseline','Starting point'),field('target','Target'),field('due','Review date','date'),choice('tracked','Automatic measure',decisionMeasures,{optional:true}),reasons],'decision',v=>[v.name,v.metric,v.baseline,v.target,v.due,v.tracked,v.reason],'insights'),
  command('finance-outcome','Record a decision outcome',[choice('decision','Decision',select('decisions',x=>!x.outcome&&x.metric!==TAKE_HOME_ACTION_METRIC,x=>x.title)),choice('result','Outcome',choices('met','partly met','not met','inconclusive')),field('actual','Actual result'),reasons],'outcome',v=>[v.decision,v.result,v.actual,v.reason],'insights'),
  {id:'finance-credit',title:'Issue customer credit',section:'finances',fields:[person,choice('type','Kind of credit',choices('goodwill','sale')),choice('sale','Original receipt',async(ctx,v)=>(await snapshot(ctx)).state.sales.filter(x=>x.customerId===v.customer&&x.remainingSaleCredit>0).map(x=>({value:x.id,label:x.date+' · '+x.product+' · up to '+usd(x.remainingSaleCredit)})),{when:v=>v.type==='sale'}),money('amount','Credit amount'),reasons],async submit(ctx,v){
    const {state}=await snapshot(ctx);
    const c=state.customers.find(x=>x.id===v.customer);
    if(!c)throw new BuildaError('Choose an existing customer.');
    const r=await ctx.store.append(ctx.ownerId,{kind:'creditIssue',date:ctx.today,customer:c.name,customerId:c.id,creditType:v.type,amount:v.amount,reason:v.reason,sourceSale:v.sale??''},{requestKey:ctx.requestKey});
    return {text:r.duplicate?'Already recorded.':'Customer credit recorded.'};
  }},
  command('finance-credit-adjust','Reduce customer credit',[choice('credit','Credit balance',select('customerCredits',x=>x.remaining>0,x=>(x.customer??'Customer')+' · '+usd(x.remaining))),money('amount','Amount to remove'),reasons],'creditadjust',v=>[v.credit,v.amount,v.reason]),
  command('finance-reward-value','Approve fixed loyalty reward',[money('amount','Reward amount'),reasons],'rewardvalue',v=>[v.amount,v.reason],'settings'),
  command('finance-reward-issue','Issue an earned reward',[choice('reward','Earned reward',select('loyaltyEntitlements',x=>x.status==='unissued',x=>x.customer+' · '+x.earnedDate))],'rewardissue',v=>[v.reward]),
  command('finance-reward-audit','Acknowledge loyalty exception',[choice('reward','Unresolved loyalty exception',select('loyaltyExceptions',x=>!x.acknowledged,x=>x.customer+' · '+x.date+' · Qualifying order corrected','entitlementId')),reasons],'loyaltyadjust',v=>[v.reward,v.reason]),
  {id:'finance-correction',title:'Review and correct an entry',section:'finances',fields:[reviewedEntry,choice('action','Correction type',choices('replace amount','void')),money('amount','New amount',{when:v=>v.action==='replace amount'}),reasons],async preview(ctx,v){
    const {event,rows,original}=await prepareCorrection(ctx,v);
    const before=replay(rows,ctx.today);
    const after=replay([...rows,{event,id:randomUUID(),seq:(rows.at(-1)?.seq??0)+1,created:Date.now()}],ctx.today);
    const changes=changedBalances(before,after);
    return [original.date+' · '+original.kind, 'Original amount: $'+original.amount,event.replacement?'New amount: $'+event.replacement.amount:'Void this entry.', ...changes, 'Reason: '+v.reason].join('\n');
  },async submit(ctx,v){const {event,version}=await prepareCorrection(ctx,v);const r=await ctx.store.append(ctx.ownerId,event,{expectedRevision:version,requestKey:ctx.requestKey});return {text:r.duplicate?'Already recorded.':'Correction recorded in the audit trail.'};}},
  report('finance-summary','Financial summary','report'),
  report('finance-insights','Business recommendations','recommend'),
  report('finance-replenish','Replenishment','replenish'),
  report('finance-reward-review','Reward value review','rewardreview'),
  {id:'finance-loyalty',title:'Loyalty and entitlements',section:'insights',fields:[person],async submit(ctx,v){
    const {state}=await snapshot(ctx);
    const c=state.customers.find(x=>x.id===v.customer);
    if(!c)throw new BuildaError('Choose an existing customer.');
    const stamps=state.loyaltyStamps.filter(x=>x.customerId===c.id);
    const rewards=state.loyaltyEntitlements.filter(x=>x.customerId===c.id);
    const ids=new Set(rewards.map(x=>x.id));
    const exceptions=state.loyaltyExceptions.filter(x=>ids.has(x.entitlementId)&&!x.acknowledged);
    return {text:[c.name+' · loyalty','Stamps toward next reward: '+c.stamps+'/10','Fixed reward: '+(state.rewardValue===null?'Not approved':usd(state.rewardValue)),
      ...stamps.map(x=>x.date+' · qualifying order '+usd(x.amount)),
      ...rewards.map(x=>x.earnedDate+' · '+x.status),
      exceptions.length+' unresolved correction exceptions.'].join('\n')};
  }},
  {id:'finance-progress',section:'insights',title:'Financial milestones',readOnly:true,fields:[],async submit(ctx){
    const {state}=await snapshot(ctx);
    const s=state.summary;
    return ['Financial milestones',
      'Recorded debt: '+usd(s.debt),
      s.originalDebt>0?'Cumulative principal paid on recorded debt: '+usd(s.originalDebt-s.debt):'No debt baseline recorded.',
      'New borrowing raises the recorded principal baseline. Review current debt alongside cumulative repayment.',
      'Verified sustainable monthly amount: '+(s.sustainable===null?'Not established':usd(s.sustainable)),
      ...(s.liquidity?.blockers??[]).map(x=>'Cash protection not verified: '+x),
      ...state.levels.map(x=>usd(x.target)+'/month · '+(x.progress===null?'Not established':x.achieved?'Target reached on ledger evidence':'Below target')),
      'Reaching an income target is not enough to leave employment. Review reserves, taxes, insurance, benefits and continued income stability.'].join('\n');
  }},
  {id:'finance-ledger-history',section:'finances',title:'Financial activity history',readOnly:true,
    fields:[choice('view','Show',choices('all','cash','debt','bills','collections','corrections')),field('start','On or after','date',{optional:true}),field('end','On or before','date',{optional:true,validate:(date,_c,v)=>!v.start||date>=v.start||'Choose a date on or after the starting date.'})],async submit(ctx,v){
      const {rows}=await snapshot(ctx);
      const kinds={cash:['account','transfer','inflow','expense','reconcile'],debt:['debt','borrow','repay'],
        bills:['bill','payable','payPayable'],collections:['openingReceivable','collect'],corrections:['correct','correctionBatch']};
      const names={account:'Open account',transfer:'Transfer',inflow:'Cash received',expense:'Expense',reconcile:'Reconciliation',
        debt:'Debt opening',borrow:'Borrowing',repay:'Principal repayment',bill:'Supplier bill',payable:'Opening payable',
        payPayable:'Bill payment',openingReceivable:'Opening receivable',collect:'Collection',correct:'Correction',correctionBatch:'Correction batch'};
      const shown=[...rows].reverse().filter(x=>(v.view==='all'||kinds[v.view]?.includes(x.event.kind))&&(!v.start||x.event.date>=v.start)&&(!v.end||x.event.date<=v.end));
      return ['Financial activity · '+v.view,'Original postings and corrections are shown separately.',
        ...shown.map(({event:e})=>[e.date,names[e.kind]??'Recorded activity',e.name??e.account??e.product,e.amount?'$'+e.amount:''].filter(Boolean).join(' · ')),
        shown.length?'':'No matching activity.'].filter(Boolean).join('\n');
  }},
  {id:'finance-credit-history',title:'Customer credit history',section:'finances',fields:[person],async submit(ctx,v){
    const {state}=await snapshot(ctx);
    const c=state.customers.find(x=>x.id===v.customer);
    if(!c)throw new BuildaError('Choose an existing customer.');
    const credits=state.customerCredits.filter(x=>x.customerId===c.id);
    const applications=(state.creditApplications??[]).filter(x=>x.customerId===c.id);
    const adjustments=state.creditAdjustments.filter(x=>x.customerId===c.id);
    return {text:[c.name+' · customer credit','Available: '+usd(c.creditBalance),
      ...credits.map(x=>x.issuedDate+' · '+x.type+' · '+usd(x.remaining)+' remaining of '+usd(x.original)+' · '+x.reason),
      ...applications.map(x=>{const order=state.loyaltyOrders.find(o=>o.id===x.orderId);return (order?.date?order.date+' · ':'')+'Applied '+usd(x.amount)+' to a purchase';}),
      ...adjustments.map(x=>x.date+' · reduced '+usd(x.amount)+' · '+x.reason),
      credits.length?'':'No credits recorded.'].filter(Boolean).join('\n')};
  }},
];
