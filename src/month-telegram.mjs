import { dayAt, BuildaError } from '../builda-engine.mjs';
import { readOwnerForm, beginOwnerForm, changeOwnerForm } from './owner-form-store.mjs';

const workflow='month-close';
const monthPattern=/^\d{4}-(?:0[1-9]|1[0-2])$/;
const draftAction=/^mo:(\w{1,2}):([0-9a-f-]{36})(?::(\d{1,2}))?$/i;
const monthAction=/^mp:(o|r|c|v|p):(\d{4}-(?:0[1-9]|1[0-2]))(?::(\d{1,5}))?$/;
const money=cents=>new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(cents/100);
const button=(text,callback_data)=>({text,callback_data});
const home=[button('Main menu','menu')];
const show=(render,text,rows)=>render(text,{inline_keyboard:[...rows,home]});
const nav=(month,offset)=>new Date(Date.UTC(Number(month.slice(0,4)),Number(month.slice(5,7))-1+offset,1)).toISOString().slice(0,7);
const promptError='This step couldn’t be saved. Open Monthly close to check its status before retrying.';

function renderPeriod(render,status,page=0,latest) {
  const { month, accounts, closed, lockedBy }=status;
  const maxPage=Math.max(0,Math.ceil(accounts.length/10)-1);
  page=Math.min(page,maxPage);
  const verified=accounts.filter(a=>a.reconciled).length;
  const firstMissing=accounts.findIndex(a=>!a.reconciled);
  const canVerify=!closed&&!lockedBy;
  const rows=[];
  if (canVerify&&firstMissing>=0) {
    const a=accounts[firstMissing];
    rows.push([button('Verify '+a.name.slice(0,29)+' · '+(a.domain==='personal'?'Personal · ':'')+money(a.ledgerCents),'mp:v:'+month+':'+firstMissing)]);
  } else if(canVerify&&accounts.length) rows.push([button('Review month close','mp:c:'+month)]);
  else if(closed&&!lockedBy) rows.push([button('Reopen month','mp:r:'+month)]);
  const visible=accounts.slice(page*10,page*10+10);
  const accountLine=a=>(a.reconciled?'✓ ':'')+a.name.slice(0,29)+' · '+(a.domain==='personal'?'Personal · ':'')+money(a.ledgerCents);
  if(canVerify) visible.forEach((a,i)=>{
    const index=i+page*10;
    if(index!==firstMissing) rows.push([button(accountLine(a),'mp:v:'+month+':'+index)]);
  });
  const pagers=[];
  if(page>0)pagers.push(button('Previous accounts','mp:p:'+month+':'+(page-1)));
  if(page<maxPage)pagers.push(button('More accounts','mp:p:'+month+':'+(page+1)));
  if(pagers.length)rows.push(pagers);
  const months=[];
  if(month>'1900-01') months.push(button('Earlier month','mp:o:'+nav(month,-1)));
  if(!latest||month<latest) months.push(button('Later month','mp:o:'+nav(month,1)));
  if(months.length)rows.push(months);
  const summary=accounts.length?verified+' of '+accounts.length+' accounts verified.':'No eligible accounts for this month.';
  const next=lockedBy?'Reopen '+lockedBy+' before changing this period.':
    closed?'Statements and ledger are locked. Reopen only to make a correction.':
    !accounts.length?'Record an eligible cash account before closing.':
    firstMissing>=0?'Next: match the month-end balance to its statement.':'Next: review and close. No further account checks needed.';
  const details=!canVerify&&visible.length?'\n\n'+visible.map(accountLine).join('\n'):'';
  return show(render,'MONTHLY CLOSE · '+month+'\n'+(closed?'Closed. ':'Open. ')+summary+'\n'+next+details,rows);
}
function renderDraft(render,d) {
  const b=(label,tag,digit)=>button(label,'mo:'+tag+':'+d.token+(digit===undefined?'':':'+digit));
  const s=d.data, rows=[];
  if(s.posting) return show(render,'Confirmation pending · '+s.month+'\nRetry to verify whether this action was recorded. Retrying cannot post it twice.',[[b('Verify confirmation','y')]]);
  let text;
  if(s.kind==='verify') {
    const cents=Number(s.digits||0)*(s.negative?-1:1);
    text='VERIFY STATEMENT · '+s.month+'\n'+s.account+'\nLedger at month-end: '+money(s.expected)+'\nStatement balance: '+(s.digits===''?'Not entered':money(cents))+'\n'+(s.digits!==''&&cents!==s.expected?'Balances differ. Check the statement or correct the ledger.':'Enter the balance from the actual statement. Tap digits to enter cents.');
    for(let n=1;n<10;n+=3)rows.push([n,n+1,n+2].map(i=>b(String(i),'d',i)));
    rows.push([b('+/−','s'),b('0','d',0),b('Delete digit','b')]);
    if(s.digits!==''&&cents===s.expected){
      text+='\n'+(s.statementRef?'Statement reference: '+s.statementRef:s.textUntil>Date.now()?'Send your statement reference now.':'Tap Type reference to enter a short statement reference.');
      if(!s.statementRef&&!(s.textUntil>Date.now()))rows.push([b('Type reference','t')]);
      if(s.statementRef)rows.push([b('Verify matching balance','y')]);
    }
  }else if(s.kind==='close') {
    text='CLOSE MONTH · '+s.month+'\nAll '+s.count+' account statements match. Closing prevents financial changes to this period until it is reopened with a reason.';
    rows.push([b('Confirm monthly close','y')]);
  }else {
    text='REOPEN MONTH · '+s.month+'\n'+(s.reason?'Reason: '+s.reason:s.textUntil>Date.now()?'Send your reason now.':'Tap Type reason to explain why the month needs reopening.');
    if(s.reason)rows.push([b('Confirm reopen','y')]);
    else if(!(s.textUntil>Date.now()))rows.push([b('Type reason','t')]);
  }
  rows.push([b('Cancel','x')]);
  return show(render,text,rows);
}

export async function dismissMonthText(store,ownerId){
  if(!store.pool)return;
  const record=await readOwnerForm(store,ownerId,workflow);
  if(!record?.data.textUntil)return;
  const data={...record.data};delete data.textUntil;delete data.textAfter;
  await changeOwnerForm(store,ownerId,workflow,record.token,data);
}

export async function handleMonthUpdate(update,{api,store,ownerId,render,today=dayAt(Date.now())}) {
  const callback=update.callback_query, m=update.message, raw=String(callback?.data??'');
  const chat=callback?.message?.chat??m?.chat, actor=callback?.from??m?.from;
  if (chat?.type!=='private'||String(chat.id)!==String(ownerId)||String(actor?.id)!==String(ownerId)) return false;
  const isEntry=raw==='monthly', draft=raw.startsWith('mo:')?draftAction.exec(raw):null, period=monthAction.exec(raw);
  const ordinary=typeof m?.text==='string'&&!m.text.trim().startsWith('/');
  const reply=ordinary&&m.reply_to_message?.message_id;
  if(!isEntry&&!draft&&!period&&!(ordinary&&(reply||store.pool)))return false;
  if(ordinary){
    const data=await readOwnerForm(store,ownerId,workflow);
    const form=data?.data;
    const field=form?.kind==='reopen'?'reason':form?.kind==='verify'&&form.digits!==''&&Number(form.digits)*(form.negative?-1:1)===form.expected?'statementRef':null;
    if(!field||form.posting)return false;
    if(reply){
      const dashboard=await store.ownerDashboard?.(ownerId);
      if(dashboard?.messageId!==m.reply_to_message.message_id)return false;
      const header=field==='reason'?'REOPEN MONTH · ':'VERIFY STATEMENT · ';
      if(!String(m.reply_to_message.text??'').startsWith(header+form.month+'\n'))return false;
    }else if(!(form.textUntil>Date.now()&&Number.isSafeInteger(update.update_id)&&update.update_id>form.textAfter))return false;
    const value=m.text.trim();
    const max=field==='reason'?100:120;
    if(!value||value.length>max){await show(render,'Enter 1 to '+max+' characters.',[[button('Resume monthly close','monthly')]]);return true;}
    const saved={...form,[field]:value};delete saved.textUntil;delete saved.textAfter;
    const next=await changeOwnerForm(store,ownerId,workflow,data.token,saved);
    if(next)await renderDraft(render,next);
    return true;
  }
  await api.answerCallback(callback.id).catch(()=>{});
  const latest=nav(today.slice(0,7),-1);
  try {
    if(isEntry){
      const saved=await readOwnerForm(store,ownerId,workflow);
      if(saved)await renderDraft(render,saved);
      else await renderPeriod(render,await store.monthStatus(ownerId,latest),0,latest);
      return true;
    }
    if(period){
      const [,action,month,index]=period;
      if(!monthPattern.test(month)||month>latest||month<'1900-01')throw new BuildaError('Choose a month that has ended.');
      const status=await store.monthStatus(ownerId,month);
      if(action==='o'||action==='p'){await renderPeriod(render,status,Number(index||0),latest);return true;}
      if(action==='v'){
        const account=status.accounts[Number(index)];
        if(status.closed||status.lockedBy||!account)throw new BuildaError('Reopen a closed month before verifying its statements.');
        await renderDraft(render,await beginOwnerForm(store,ownerId,workflow,{kind:'verify',month,revision:status.revision,account:account.name,expected:account.ledgerCents,digits:'',negative:false}));
      }else if(action==='c'&&!status.closed&&!status.lockedBy&&status.accounts.length&&status.accounts.every(a=>a.reconciled)){
        await renderDraft(render,await beginOwnerForm(store,ownerId,workflow,{kind:'close',month,revision:status.revision,count:status.accounts.length}));
      }else if(action==='r'&&status.closed&&!status.lockedBy) {
        await renderDraft(render,await beginOwnerForm(store,ownerId,workflow,{kind:'reopen',month,revision:status.revision}));
      }else throw new BuildaError('This month changed. Open it again.');
      return true;
    }
    const [,action,token,digit]=draft;
    const current=await readOwnerForm(store,ownerId,workflow);
    if(current?.token!==token)throw new BuildaError('This button is out of date. Open Monthly close to resume.');
    const v=current.data;
    if(v.posting&&action!=='y')return true;
    if(action==='t'){
      const verified=v.kind==='verify'&&v.digits!==''&&Number(v.digits)*(v.negative?-1:1)===v.expected;
      if(v.kind!=='reopen'&&!verified)throw new BuildaError('Enter the matching statement balance first.');
      const next=await changeOwnerForm(store,ownerId,workflow,token,{...v,textUntil:Date.now()+120000,textAfter:update.update_id});
      if(next)await renderDraft(render,next);
    }else if(action==='x') {
      if(await changeOwnerForm(store,ownerId,workflow,token,null))await renderPeriod(render,await store.monthStatus(ownerId,v.month),0,latest);
    }else if(action==='y') {
      const amount=Number(v.digits||0)*(v.negative?-1:1);
      if((v.kind==='verify'&&(v.digits===''||amount!==v.expected||!v.statementRef))||(v.kind==='reopen'&&!v.reason))
        throw new BuildaError('Finish reviewing this step before confirming.');
      const posting=v.posting?current:await changeOwnerForm(store,ownerId,workflow,token,{...v,posting:'month-telegram:'+token});
      if(!posting)return true;
      const requestKey=posting.data.posting;
      try{
        if(v.kind==='verify')await store.reconcileMonthAccount(ownerId,v.month,v.account,amount,v.revision,v.statementRef,requestKey);
        if(v.kind==='close')await store.closeMonth(ownerId,v.month,v.revision,requestKey);
        if(v.kind==='reopen')await store.reopenMonth(ownerId,v.month,v.reason,v.revision,requestKey);
      }catch(error){
        if(error instanceof BuildaError){
          const data={...v};delete data.posting;
          const saved=await changeOwnerForm(store,ownerId,workflow,posting.token,data);
          await show(render,error.message,saved?[[button('Resume reviewed step','monthly')],[button('Discard outdated review','mo:x:'+saved.token)]]:[[button('Monthly close','monthly')]]);
          return true;
        }
        throw error;
      }
      await changeOwnerForm(store,ownerId,workflow,posting.token,null);
      await renderPeriod(render,await store.monthStatus(ownerId,v.month),0,latest);
    }else if(v.kind==='verify'){
      if(action==='d'&&/^[0-9]$/.test(digit??'')&&v.digits.length<11)v.digits=(v.digits+digit).replace(/^0+(?=.)/,'');
      else if(action==='s')v.negative=!v.negative;
      else if(action==='b')v.digits=v.digits.slice(0,-1);
      else throw new BuildaError('Use the statement keypad to enter an amount.');
      delete v.statementRef;delete v.textUntil;delete v.textAfter;
      const next=await changeOwnerForm(store,ownerId,workflow,token,v);
      if(next)await renderDraft(render,next);
    }
  }catch(error){
    await show(render,error instanceof BuildaError ? error.message : promptError,[[button('Monthly close','monthly')]]);
  }
  return true;
}
