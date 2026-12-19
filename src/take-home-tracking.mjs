import { BuildaError, correctionEdits } from '../builda-engine.mjs';

// Structured, human-readable payloads within existing strategy decision and
// outcome fields; no financial posting or new persistence model is needed.
export const TAKE_HOME_ACTION_METRIC='Take-home action · monthly net cash';
const types={pricing:'Pricing', costs:'Recurring costs', inventory:'Inventory', capacity:'Capacity', onetime:'One-time only', other:'Other'};
const formatCents=c=>c===null?'Not measured':(c<0?'−':'')+'$'+
  Math.trunc(Math.abs(c)/100).toLocaleString('en-US')+'.'+String(Math.abs(c)%100).padStart(2,'0');
const toDecimal=c=>(c<0?'-':'')+Math.trunc(Math.abs(c)/100)+'.'+String(Math.abs(c)%100).padStart(2,'0');
const asCents=(v,signed=true)=>{
  if(v===null||v===undefined)return null;
  const s=String(v);
  if(!(signed?/^-?\d{1,9}(?:\.\d{1,2})?$/:/^\d{1,9}(?:\.\d{1,2})?$/).test(s))
    throw new BuildaError('Enter a valid dollar amount with up to two decimal places.');
  const [integer,fraction='']=s.replace(/^-/,'').split('.');
  return (Number(integer)*100+Number(fraction.padEnd(2,'0')))*(s.startsWith('-')?-1:1)||0;
};
const ask=(k,label,maxLength=80)=>({key:k,label,kind:'text',maxLength});
const choice=(key,label,options)=>({key,label,kind:'choice',options});
const opt=(value,label)=>({value,label});
function short(v,limit){
  if(typeof v!=='string'||!v.trim()||v.trim().length>limit||/[\r\n|\u0000-\u001F\u007F]/u.test(v))
    throw new BuildaError('Use one short line for each description.');
  return v.trim();
}
const estimateLine='Estimated monthly net cash: ';
const upFrontLine='Up-front cost: ';
const amountField=(k,label,signed,optional=false)=>({key:k,label,kind:'money',signed,optional});
const read=ctx=>ctx.store.state(ctx.ownerId,ctx.today);
function parseStored(raw,prefix,signed=true){
  if(typeof raw!=='string'||!raw.startsWith(prefix))return undefined;
  const val=raw.slice(prefix.length);
  if(val==='unknown')return null;
  try{return asCents(val,signed);}catch{return undefined;}
}
const encode=(key,cents)=>key+(cents===null?'unknown':toDecimal(cents));

function effectiveRows(rows){
  if(!Array.isArray(rows))return [];
  const originals=new Map();
  for(const {id,seq,event} of rows){
    const edits=correctionEdits(event);
    if(!edits){originals.set(id,{id,event,seq,revision:seq});continue;}
    for(const edit of edits){
      const prior=originals.get(edit.target);
      if(prior)originals.set(edit.target,{...prior,event:edit.replacement,revision:seq});
    }
  }
  return [...originals.values()];
}

// Follow effective close/reopen events, including revisions; authoritative
// eligibility is still state.verifiedMonths, never the presence of a close alone.
function closedRevisions(rows){
  const result=new Map();
  const periodRows=effectiveRows(rows).filter(x=>['monthClose','monthReopen'].includes(x.event?.kind));
  periodRows.sort((a,b)=>a.event.date.localeCompare(b.event.date)||a.seq-b.seq);
  for(const {event,revision} of periodRows){
    if(event.kind==='monthReopen')result.delete(event.period);
    else result.set(event.period,Math.max(result.get(event.period)??0,revision));
  }
  return result;
}

function metadata(d){
  if(d.metric!==TAKE_HOME_ACTION_METRIC)return null;
  const lines=typeof d.baseline==='string'?d.baseline.split('\n'):[];
  const [kindLine,upfrontLine,basisLine,riskLine,monitorLine,confidenceLine]=lines;
  const kind=kindLine?.match(/^Action type: ([a-z]+)$/)?.[1];
  const monthlyImpactCents=parseStored(d.target,estimateLine),upfrontCents=parseStored(upfrontLine,upFrontLine,false);
  const basis=basisLine?.match(/^Basis: (.+)$/)?.[1],risk=riskLine?.match(/^Risk: (.+)$/)?.[1];
  const monitoringMetric=monitorLine?.match(/^Monitor: (.+)$/)?.[1];
  const estimateEvidence=confidenceLine?.match(/^Evidence: (documented|hypothesis)$/)?.[1]??'hypothesis';
  if(![5,6].includes(lines.length)||!Object.hasOwn(types,kind)||monthlyImpactCents===undefined||upfrontCents===undefined||
    (kind==='onetime'&&monthlyImpactCents!==null)||
    !basis||!risk||!monitoringMetric)return null;
  return {kind,monthlyImpactCents,upfrontCents,basis,risk,monitoringMetric,estimateEvidence};
}

export function takeHomePlans(state,rows=[],today=null){
  const confirmations=closedRevisions(rows), verified=new Set(state?.verifiedMonths??[]);
  return (state?.decisions??[]).flatMap(d=>{
    const meta=metadata(d);
    if(!meta)return [];
    const outcome=d.outcome?.actual?.match(/^Observed (\d{4}-\d{2}): (unknown|-?\d{1,9}\.\d{2}); close (\d+)$/);
    const measurementMonth=outcome?.[1]??null;
    const actualMonthlyImpactCents=outcome&&outcome[2]!=='unknown'?asCents(outcome[2]):null;
    const periodConfirmationCurrent=measurementMonth!==null&&verified.has(measurementMonth)&&
      confirmations.get(measurementMonth)===Number(outcome[3]);
    const status=d.outcome?(!periodConfirmationCurrent?'needs-recheck':actualMonthlyImpactCents===null?'unmeasured':'reviewed'):
      today&&today>d.reviewDate?'overdue':'planned';
    return [{id:d.id,title:d.title,date:d.date,reviewDate:d.reviewDate,status,...meta,
      actualMonthlyImpactCents,measurementMonth,periodConfirmationCurrent,reviewNote:d.outcome?.note??null}];
  });
}

const planList=(snapshot,today)=>takeHomePlans(snapshot.state,snapshot.rows,today);
const reviewable=(p)=>p.status!=='reviewed';
const reviewMonths=(snapshot,p,today,confirmations=closedRevisions(snapshot.rows))=>{
  if(!p)return [];
  return [...(snapshot.state.verifiedMonths??[])].reverse().filter(month=>
    month>p.date.slice(0,7)&&month<today.slice(0,7)&&confirmations.has(month)
  ).map(month=>({...opt({month,revision:confirmations.get(month)},month)}));
};

function draftEvent(ctx,v){
  if(!Object.hasOwn(types,v.kind))throw new BuildaError('Choose a supported action type.');
  const expected=v.kind==='onetime'?null:asCents(v.expected), upfront=asCents(v.upfront,false);
  const [basis,risk,monitor]=[short(v.basis,80),short(v.risk,80),short(v.monitor,80)];
  if(!/^\d{4}-\d{2}-\d{2}$/.test(v.due)||v.due<ctx.today||
    !Number.isFinite(Date.parse(v.due+'T00:00:00Z'))||new Date(v.due+'T00:00:00Z').toISOString().slice(0,10)!==v.due)
    throw new BuildaError('Choose a review date on or after today.');
  return {kind:'strategyDecision',date:ctx.today,name:short(v.title,80),metric:TAKE_HOME_ACTION_METRIC,
    baseline:['Action type: '+v.kind,encode(upFrontLine,upfront),'Basis: '+basis,'Risk: '+risk,'Monitor: '+monitor,'Evidence: '+(v.confidence==='documented'?'documented':'hypothesis')].join('\n'),
    target:encode(estimateLine,expected),reviewDate:v.due,note:'Owner estimate only; no action executed and no income assumed.'};
}

async function preparedReview(ctx,v){
  const snapshot=await read(ctx);
  const p=planList(snapshot,ctx.today).find(x=>x.id===v.plan&&reviewable(x));
  if(!p)throw new BuildaError('This plan is no longer available for review.');
  const month=reviewMonths(snapshot,p,ctx.today).find(o=>o.value.month===v.period?.month&&o.value.revision===v.period?.revision)?.value;
  if(!month)throw new BuildaError('Choose a complete subsequent month that is still verified.');
  if(p.kind==='onetime'&&v.evidence!=='unknown')throw new BuildaError('This is a one-time action. Record the outcome in the review note, not as monthly cash.');
  if(!['observed','unknown'].includes(v.evidence))throw new BuildaError('Say whether the change could be measured.');
  const actual=v.evidence==='unknown'?null:asCents(v.actual);
  if(v.evidence==='observed'&&actual===null)throw new BuildaError('Enter the observed monthly net change, including zero if measured.');
  const expected=p.monthlyImpactCents;
  const result=actual===null||expected===null?'inconclusive':actual>=expected?'met':
    (expected>0&&actual>0)?'partly met':'not met';
  const outcome={kind:'strategyOutcome',date:ctx.today,decision:p.id,result,
    actual:encode('Observed '+month.month+': ',actual)+'; close '+month.revision,note:short(v.note,100)};
  const needsAmendment=['needs-recheck','unmeasured'].includes(p.status);
  const prior=needsAmendment&&effectiveRows(snapshot.rows).find(x=>x.event?.kind==='strategyOutcome'&&x.event.decision===p.id);
  if(needsAmendment&&!prior)throw new BuildaError('The original review could not be verified. Nothing was changed.');
  const event=prior?{kind:'correct',date:ctx.today,target:prior.id,replacement:outcome,reason:'Owner amended action review: '+outcome.note}:outcome;
  return {plan:p,actual,version:snapshot.version,event};
}

const planSummary=p=>[p.title+' · '+types[p.kind],
  'Estimate per month: '+(p.monthlyImpactCents===null?'Unknown':formatCents(p.monthlyImpactCents)),
  'Up-front cost: '+(p.upfrontCents===null?'Unknown':formatCents(p.upfrontCents)),
  'Basis: '+p.basis+' ('+(p.estimateEvidence==='documented'?'owner checked records':'not yet corroborated')+')','Risk: '+p.risk,'Monitor: '+p.monitoringMetric,'Review due: '+p.reviewDate,
  p.measurementMonth?'Observed '+p.measurementMonth+': '+formatCents(p.actualMonthlyImpactCents):'',
  p.reviewNote?'Review note: '+p.reviewNote:'',
  ({planned:'Awaiting verified evidence',overdue:'Review due; choose a fully verified later month',reviewed:'Recorded observation, not proof of cause',
    unmeasured:'Reviewed; evidence was insufficient to measure the change',
    'needs-recheck':'Verification is no longer current; do not count this observation as verified'})[p.status],
].filter(Boolean).join('\n');

export const takeHomeTrackingWorkflows=[
  {id:'take-home-action',section:'insights',title:'Track a take-home action',fields:[
    ask('title','Action or proposal'),choice('kind','Action type',Object.entries(types).map(([k,label])=>opt(k,label))),
    {...amountField('expected','Conservative monthly net cash change (after added costs and taxes; exclude one-time receipts)',true,true),when:v=>v.kind!=='onetime'},
    amountField('upfront','One-time up-front cost',false,true),
    {...choice('confidence','How was the recurring estimate checked?',[
      opt('documented','Checked against records or a current quote'),opt('hypothesis','Not yet supported'),
    ]),when:v=>v.kind!=='onetime'&&v.expected!=null},
    ask('basis','Evidence or assumptions behind the estimate'),ask('risk','Largest risk or trade-off'),
    ask('monitor','Measure to check during review'),{key:'due',label:'Review due date',kind:'date',future:true,
      validate:(v,c)=>v>=c.today||'Choose today or a later date.'},
  ],async preview(ctx,v){
    const event=draftEvent(ctx,v), p=takeHomePlans({decisions:[{id:'preview',title:event.name,date:event.date,metric:event.metric,
      baseline:event.baseline,target:event.target,reviewDate:event.reviewDate}]}).at(0);
    return planSummary(p)+'\n\nAn estimate is not verified income. This action log moves no money and commits to no purchase.';
  },async submit(ctx,v){
    const result=await ctx.store.append(ctx.ownerId,draftEvent(ctx,v),{requestKey:ctx.requestKey});
    return result.duplicate?'Already saved.':'Action recorded for review. No financial transaction was posted.';
  }},
  {id:'take-home-review',section:'insights',title:'Review a take-home action',fields:[
    choice('plan','Action',async c=>{
      const snapshot=await read(c);
      const confirmations=closedRevisions(snapshot.rows);
      return planList(snapshot,c.today).filter(p=>reviewable(p)&&reviewMonths(snapshot,p,c.today,confirmations).length)
        .map(p=>opt(p.id,p.title+' · '+p.reviewDate));
    }),
    choice('period','Complete verified month',async(c,v)=>{
      const snapshot=await read(c);
      return reviewMonths(snapshot,planList(snapshot,c.today).find(p=>p.id===v.plan&&reviewable(p)),c.today);
    }),
    choice('evidence','Evidence available',async(c,v)=>{
      const snapshot=await read(c),plan=planList(snapshot,c.today).find(p=>p.id===v.plan);
      return plan?.kind==='onetime'?[opt('unknown','Record one-time outcome in notes only')]:
        [opt('observed','Observed monthly change'),opt('unknown','Insufficient evidence to measure')];
    }),
    {...amountField('actual','Observed monthly net change',true),when:v=>v.evidence==='observed'},
    ask('note','Review evidence and other factors',100),
  ],async preview(ctx,v){
    const {plan,actual}=await preparedReview(ctx,v);
    return [plan.title,'Month: '+v.period.month,'Expected: '+formatCents(plan.monthlyImpactCents),
      'Observed: '+formatCents(actual),'This is an owner observation; it does not establish the action caused the change.'].join('\n');
  },async submit(ctx,v){
    if(await ctx.store.findRecordedRequest?.(ctx.ownerId,ctx.requestKey))return 'Already saved.';
    const {event,version}=await preparedReview(ctx,v);
    const result=await ctx.store.append(ctx.ownerId,event,{requestKey:ctx.requestKey,expectedRevision:version});
    return result.duplicate?'Already saved.':'Action review saved. No accounting balances changed.';
  }},
  {id:'take-home-action-log',section:'insights',title:'Take-home action log',fields:[],readOnly:true,async submit(ctx){
    const plans=planList(await read(ctx),ctx.today);
    if(!plans.length)return 'No actions recorded. Open Track a take-home action to save a proposal. Use a conservative estimate or leave it unknown.';
    return ['TAKE-HOME ACTION LOG','Review evidence from a fully verified month after the action month. One-time receipts and funding are not recurring take-home. Observations do not establish causation.',
      ...plans.slice().reverse().map(planSummary)].join('\n\n');
  }},
];
