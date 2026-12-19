import { TAKE_HOME_ACTION_METRIC } from './take-home-tracking.mjs';
import {BuildaError, correctionEdits, replay, validDate} from '../builda-engine.mjs';

export function periodEnd(month, today) {
  if (typeof month!=='string' || !/^\d{4}-\d{2}$/.test(month) ||
      !validDate(month+'-01') || month>=today.slice(0,7))
    throw new BuildaError('Select a completed calendar month.');
  const last=new Date(month+'-01T00:00:00Z');
  last.setUTCMonth(last.getUTCMonth()+1,0);
  return last.toISOString().slice(0,10);
}

export function periodStatus(rows, month, today) {
  const asOf=periodEnd(month,today);
  const state=replay(rows,today,{asOf});
  const audit=rows.filter(r=>r.event.managedPeriod===true && r.event.period===month &&
    ['monthClose','monthReopen'].includes(r.event.kind)).map(r=>({
      action:r.event.kind==='monthClose'?'close':'reopen', reason:r.event.note, at:r.event.date,
    }));
  const closed=audit.at(-1)?.action==='close';
  const locked=new Set();
  for(const {event} of rows)if(event.managedPeriod===true){
    if(event.kind==='monthClose')locked.add(event.period);
    if(event.kind==='monthReopen')locked.delete(event.period);
  }
  const newest=[...locked].sort().at(-1);
  return {month,revision:rows.at(-1)?.seq??0,closed,audit,
    lockedBy:newest>month?newest:null,accounts:state.accounts.map(a=>({
    name:a.name,domain:a.domain,ledgerCents:a.balance,
    statementCents:a.statementPeriod===month?a.statementCents:null,
    reconciled:a.statementPeriod===month&&a.statementCents===a.balance,
  }))};
}

export function checkPeriodWrite(rows,event) {
  const closed=new Set();
  const effective=new Map();
  for(const row of rows){
    const e=row.event, edits=correctionEdits(e);
    if(edits) for(const edit of edits) effective.set(edit.target,edit.replacement);
    else effective.set(row.id,e);
    if(e.managedPeriod===true && e.kind==='monthClose')closed.add(e.period);
    if(e.managedPeriod===true && e.kind==='monthReopen')closed.delete(e.period);
  }
  const newest=[...closed].sort().at(-1);
  if(event.kind==='monthClose' || event.kind==='monthReopen'){
    if(event.managedPeriod!==true)throw new BuildaError('Use the guided month-close workflow.');
    if(event.kind==='monthClose' && newest && event.period<=newest)
      throw new BuildaError('A later or matching month is already closed. Reopen it first.');
    if(event.kind==='monthReopen' && newest!==event.period)
      throw new BuildaError('Only the latest closed month can be reopened.');
    return;
  }
  const edits=correctionEdits(event);
  const affected=edits?edits.flatMap(edit=>[effective.get(edit.target),edit.replacement]):[event];
  if(edits && affected.some(e=>e && (e.managedPeriod===true || ['monthClose','monthReopen'].includes(e.kind))))
    throw new BuildaError('Period audit entries are immutable. Use the guided reopen workflow.');
  // A take-home result amends an observation, never measured ledger balances.
  // Still prohibit period/provision edits and any mixed financial correction.
  if(edits?.length===1){
    const prior=effective.get(edits[0].target), replacement=edits[0].replacement;
    const plan=effective.get(prior?.decision);
    if(prior?.kind==='strategyOutcome'&&replacement?.kind==='strategyOutcome'&&
      replacement.decision===prior.decision&&plan?.kind==='strategyDecision'&&plan.metric===TAKE_HOME_ACTION_METRIC)return;
  }
  if(newest && affected.some(e=>e?.date?.slice(0,7)<=newest))
    throw new BuildaError('This activity affects closed books. Reopen the latest affected month first.');
}
