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
const reviewedEntry=choice('entry','Entry to correct',async ctx=>{
  const {targets,version}=await correctionSnapshot(ctx);
  return [...targets.values()].reverse().filter(x=>['expense','inflow','transfer'].includes(x.event?.kind)).map(x=>({
    label:x.event.date+' · '+x.event.kind+' · '+x.event.account+' · $'+x.event.amount,
    value:version+':'+x.id,
  }));
});
async function prepareCorrection(ctx,v) {
  const {rows,version,targets}=await correctionSnapshot(ctx);
  const [revision,target]=String(v.entry).split(':');
  const original=targets.get(target)?.event;
  if(Number(revision)!==version||!original||!['expense','inflow','transfer'].includes(original.kind))
    throw new BuildaError('The ledger changed. Choose the entry again to review the latest records.');
  const replacement=v.action==='void'?null:{...original,amount:v.amount};
  const event={kind:'correct',target,reason:v.reason,replacement,date:ctx.today};
  checkPeriodWrite(rows,event);
  return {event,rows,version,original};
}

export const financeWorkflows=[
  entry('finance-account','Open cash account',[field('name','Account name'),domain,money('amount','Opening balance')],v=>({kind:'account',...v}),'setup'),
  entry('finance-debt','Record existing debt',[field('name','Debt name'),domain,money('amount','Outstanding principal')],v=>({kind:'debt',...v}),'setup'),
  entry('finance-asset','Record noncash asset',[field('name','Asset name'),domain,money('amount','Opening value')],v=>({kind:'asset',...v}),'setup'),
  entry('finance-ap','Record opening payable',[field('name','Bill or supplier name'),domain,money('amount','Outstanding balance')],v=>({kind:'payable',...v}),'setup'),
  entry('finance-ar','Record opening receivable',[field('name','Receivable name'),domain,money('amount','Outstanding balance')],v=>({kind:'openingReceivable',...v}),'setup'),
  entry('owner-contribution','Record owner contribution',[choice('from','From personal account',personalAccounts,{create:'finance-account'}),choice('to','To business account',businessAccounts,{create:'finance-account'}),money('amount','Amount moved')],v=>({kind:'transfer',account:v.from,to:v.to,amount:v.amount})),
  entry('owner-withdrawal','Record owner withdrawal',[choice('from','From business account',businessAccounts,{create:'finance-account'}),choice('to','To personal account',personalAccounts,{create:'finance-account'}),money('amount','Amount moved')],v=>({kind:'transfer',account:v.from,to:v.to,amount:v.amount})),
  entry('finance-asset-value','Adjust recorded asset value',[assets,money('amount','Verified current value'),reasons],v=>({kind:'assetAdjustment',name:v.asset,amount:v.amount,note:v.reason})),
  entry('finance-asset-buy','Record asset purchase',[field('name','Asset name'),account,money('amount','Cost paid')],v=>({kind:'assetPurchase',...v})),
  entry('finance-asset-sell','Record asset disposal',[assets,account,money('amount','Proceeds received')],v=>({kind:'assetDisposal',name:v.asset,account:v.account,amount:v.amount})),
  command('finance-assumptions','Set reserves and monthly costs',settingsFields.map(([k,l])=>money(k,l)), 'settings',v=>settingsFields.map(([k])=>v[k]),'settings'),
  command('finance-scenario','Model a cash scenario',[field('months','Months','integer'),...['Monthly surplus','Debt repayment','Reinvestment','Reserve allocation','Personal draw','Monthly cash shock','One-time cash shock'].map((l,i)=>money('m'+i,l))],'simulate',v=>[v.months,...Array.from({length:7},(_,i)=>v['m'+i])],'insights'),
  command('finance-decision','Record a business decision',[field('name','Decision'),field('metric','Measure'),field('baseline','Starting point'),field('target','Target'),field('due','Review date','date'),choice('tracked','Automatic measure',decisionMeasures,{optional:true}),reasons],'decision',v=>[v.name,v.metric,v.baseline,v.target,v.due,v.tracked,v.reason],'insights'),
  command('finance-outcome','Record a decision outcome',[choice('decision','Decision',select('decisions',x=>!x.outcome,x=>x.title)),choice('result','Outcome',choices('met','partly met','not met','inconclusive')),field('actual','Actual result'),reasons],'outcome',v=>[v.decision,v.result,v.actual,v.reason],'insights'),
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
  command('finance-reward-audit','Review a loyalty exception',[choice('reward','Reward entitlement',select('loyaltyEntitlements',undefined,x=>x.customer+' · '+x.earnedDate)),reasons],'loyaltyadjust',v=>[v.reward,v.reason]),
  {id:'finance-correction',title:'Review and correct an entry',section:'finances',fields:[reviewedEntry,choice('action','Correction type',choices('replace amount','void')),money('amount','New amount',{when:v=>v.action==='replace amount'}),reasons],async preview(ctx,v){
    const {event,rows,original}=await prepareCorrection(ctx,v);
    const before=replay(rows,ctx.today);
    const after=replay([...rows,{event,id:randomUUID(),seq:(rows.at(-1)?.seq??0)+1,created:Date.now()}],ctx.today);
    const changes=before.accounts.flatMap(x=>{const other=after.accounts.find(a=>a.name===x.name);return other&&other.balance!==x.balance?[x.name+': '+usd(x.balance)+' → '+usd(other.balance)]:[];});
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
      s.originalDebt>0?'Principal paid on recorded debt: '+usd(s.originalDebt-s.debt):'No debt baseline recorded.',
      'New borrowing raises the recorded principal baseline. Review current debt alongside cumulative repayment.',
      'Verified sustainable monthly amount: '+(s.sustainable===null?'Not established':usd(s.sustainable)),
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
