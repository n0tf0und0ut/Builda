import { takeHomeMetrics } from './take-home-metrics.mjs';
import { takeHomePlans } from './take-home-tracking.mjs';

const whole=(n)=>Number.isSafeInteger(n);
const usd=n=>new Intl.NumberFormat('en-US',{style:'currency',currency:'USD',maximumFractionDigits:2,minimumFractionDigits:2}).format(n/100);
const amount=n=>whole(n)?usd(n):'Not established';
const clean=(s,n=130)=>String(s??'').replace(/[\u0000-\u001f\u007f]/g,' ').slice(0,n);
const button=(text,callback_data)=>({text,callback_data});
const priorMonth=(m)=>{const d=new Date(m+'-01T00:00:00Z');d.setUTCMonth(d.getUTCMonth()-1);return d.toISOString().slice(0,7);};

// Pure, independently testable prioritization. Each candidate is an alternative,
// not an additive promise. Only verified deployable cash can cover upfront costs.
export function rankTakeHomeActions(plans,{deployableCents,gapCents}, {today}={}){
  const candidates=plans.filter(p=>!p.periodConfirmationCurrent&&['planned','due','open','pending','active','unreviewed'].includes(p.status)&&
    whole(p.monthlyImpactCents)&&p.monthlyImpactCents>0&&whole(p.upfrontCents)&&p.upfrontCents>=0&&
    !!p.basis&&!!p.risk&&p.estimateEvidence==='documented'&&!['onetime','one-off','one-time'].includes(p.kind)&&(!today||!p.reviewDate||today<=p.reviewDate));
  const eligible=whole(deployableCents)?candidates.filter(p=>p.upfrontCents<=deployableCents):[];
  eligible.sort((a,b)=>b.monthlyImpactCents-a.monthlyImpactCents||a.upfrontCents-b.upfrontCents||String(a.id).localeCompare(String(b.id)));
  return {
    ranked:eligible.slice(0,3).map(p=>({...p,
      gapLeftCents:whole(gapCents)?Math.max(0,gapCents-p.monthlyImpactCents):null})),
    fundingOrEvidenceBlocked:candidates.length-eligible.length,
  };
}

// These are places to investigate, not assumed savings or projected sales.
// Expenses must be observed as paid in three consecutive verified periods.
export function takeHomeLeads(state, latestMonth){
  const hints=[];
  if(typeof latestMonth==='string'&&/^\d{4}-\d{2}$/.test(latestMonth)){
    const periods=[latestMonth,priorMonth(latestMonth),priorMonth(priorMonth(latestMonth))];
    if(periods.every(m=>(state.verifiedMonths??[]).includes(m))){
      const buckets=new Map();
      for(const item of state.journal??[]){
        const period=item.date?.slice(0,7);
        if(item.kind!=='expense'||!periods.includes(period))continue;
        const cash=item.lines?.find(l=>l.domain==='business'&&l.group==='Cash'&&l.credit>0);
        const expense=item.lines?.find(l=>l.domain==='business'&&l.group==='Expense'&&l.debit>0);
        if(!cash||!expense||cash.credit!==expense.debit||expense.name==='Debt interest')continue;
        let perPeriod=buckets.get(expense.name);
        if(!perPeriod)buckets.set(expense.name,perPeriod=new Map());
        perPeriod.set(period,(perPeriod.get(period)??0)+cash.credit);
      }
      const recurring=[...buckets].filter(([,m])=>m.size===3&&[...m.values()].every(whole))
        .map(([category,m])=>({category,minimum:Math.min(...m.values())}))
        .sort((a,b)=>b.minimum-a.minimum)[0];
      if(recurring)hints.push('Check recurring '+clean(recurring.category,55)+' costs: paid at least '+usd(recurring.minimum)+
        ' in each of the last 3 verified months. Confirm actual avoidable cost before estimating savings.');
    }
  }
  if((state.analytics?.returningCustomers??0)>0)hints.push('Test repeat sales or better margins on an existing product. Use documented demand and the extra cash left after stock, delivery and other costs, not sales revenue.');
  if((state.summary?.businessDebt??0)>0)hints.push('Review the debt balance and any actual due date. Paying principal down uses cash now; count recurring savings only if documented.');
  return hints.slice(0,2);
}

export function takeHomeDashboard(state, rows, today){
  const m=takeHomeMetrics(state,{today,period:priorMonth(today.slice(0,7))});
  const lines=['PATH TO $2,400 TAKE-HOME',
    'Ledger-estimated monthly owner cash: '+amount(m.sustainableCents),
    'Gap to $2,400: '+(m.gapCents===null?'Not established':amount(m.gapCents)+'/month on recorded assumptions'),
    'Verified closes: '+m.verifiedCloseCount+'/6',
    'Uses recorded taxes and cash protections only. Any unrecorded owner taxes or costs can reduce take-home.',
    ...(whole(m.sustainableCents)&&m.sustainableCents>=240000?
      [m.nextTargetCents===null?'The current estimate is above all three goals. Keep checking actual take-home at every close.':
        'The current estimate is at or above $2,400. Next: '+usd(m.nextTargetCents)+'/month · gap '+usd(m.nextTargetCents-m.sustainableCents)+'/month.']:[]),
    '',(m.period??'Last finished month')+' recorded owner cash'+(m.periodStatus==='verified'?' · verified':' · not verified'),
    'Withdrawals: '+amount(m.withdrawalsCents)+' | Contributions: '+amount(m.contributionsCents),
    'Net cash received by owner: '+amount(m.netOwnerCashCents)+' (not necessarily sustainable earnings).'];
  if(whole(m.personalDebtPaidCents)&&(m.personalDebtPaidCents>0||(state.summary?.personalDebt??0)>0))
    lines.push('Recorded personal debt paid: '+amount(m.personalDebtPaidCents)+
      ' · Net owner cash after those payments: '+amount(m.netOwnerCashAfterPersonalDebtCents)+
      ' (before other personal spending; benchmark unchanged).');
  if(!whole(m.sustainableCents)){
    for(const blocker of (state.summary?.liquidity?.blockers??[]).slice(0,4))lines.push('Missing: '+clean(blocker));
  }
  const plans=takeHomePlans(state,rows,today);
  const comparisonTarget=whole(m.sustainableCents)?m.nextTargetCents:m.targetCents;
  const comparisonGap=whole(comparisonTarget)&&whole(m.sustainableCents)?Math.max(0,comparisonTarget-m.sustainableCents):null;
  const {ranked,fundingOrEvidenceBlocked}=rankTakeHomeActions(plans,{
    deployableCents:state.summary?.deployable,gapCents:comparisonGap,
  },{today});
  lines.push('', 'RECURRING CASH ACTIONS');
  if(!ranked.length)lines.push('None with documented estimates and verified funding.');
  for(const [i,p] of ranked.entries())lines.push(
    (i+1)+'. '+clean(p.title,75)+' · est. '+usd(p.monthlyImpactCents)+'/month',
    'Cash up front: '+usd(p.upfrontCents)+(p.gapLeftCents===null?'':' · If realized, gap left: '+usd(p.gapLeftCents)+'/month toward '+usd(comparisonTarget)),
    'Basis: '+clean(p.basis,95)+' | Risk: '+clean(p.risk,95));
  if(ranked.length)lines.push('Estimates are alternatives, not earned cash. Do not add them.');
  const reviewCount=plans.filter(p=>p.status==='overdue'||p.status==='needs-recheck').length;
  if(reviewCount)lines.push(reviewCount+' action(s) need review or renewed closing evidence.');
  if(fundingOrEvidenceBlocked)lines.push(fundingOrEvidenceBlocked+' candidate(s) withheld: cash up front is not covered by verified deployable cash.');
  const leads=takeHomeLeads(state,m.period);
  if(leads.length)lines.push('', 'VERIFY NEXT', ...leads);
  if((state.summary?.businessReceivables??0)>0)lines.push('Collecting old invoices can release cash once; it does not close a recurring gap.');
  const plan=button('Plan action','gw:o:take-home-action');
  const review=button('Review result','gw:o:take-home-review');
  const close=button('Monthly close','monthly');
  const needsCloses=!whole(m.sustainableCents)&&m.verifiedCloseCount<6;
  const insights=button('Business insights','gw:s:insights');
  const protections=button('Cash protections','owner:money:cash');
  const needsProtections=!whole(m.sustainableCents)&&!needsCloses;
  const next=needsCloses?close:needsProtections?protections:reviewCount?review:plan;
  const nextText=needsCloses?'Verify the missing monthly closes.':needsProtections?'Check current cash protections.':reviewCount?'Review overdue actions or ones needing new evidence.':'Plan an action using records or a current quote.';
  lines.splice(4,0,'Next: '+nextText);
  return {
    text:lines.join('\n'),
    keyboard:{inline_keyboard:[
      [next],
      [plan,review,close].filter(b=>b!==next),
      [button('Action history','gw:o:take-home-action-log'),insights].filter(b=>b!==next),
      [button('Debt balance and payment preview','gw:o:debt-balance-preview')],
      [button('Refresh','take-home:path'),button('Home','menu')],
    ]},
  };
}
