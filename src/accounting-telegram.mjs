import { executeText } from './commands.mjs';
import { BuildaError, correctionEdits, dayAt } from '../builda-engine.mjs';
import { RETAIL_UNITS } from '../builda-catalog.mjs';
import { accountingDrafts } from './accounting-drafts.mjs';

const safe = x => String(x ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ');
const field = (label, kind, choices) => ({ label, kind, choices });
const textField = label => field(label, 'text');
const money = label => field(label, 'money');
const quantity = field('Quantity', 'quantity');
const choose = (label, choices) => field(label, 'choose', choices);
const product = choose('Product', 'products');
const units = choose('Unit', 'units');
const business = choose('Business account', 'business');
const accounts = choose('Account', 'accounts');
const forms = {
  account: { label: 'Open account', fields: [textField('Account name'), choose('Type', ['business','personal']), money('Opening balance')] },
  opening: { label: 'Opening inventory', fields: [product, quantity, units, money('Total cost')] },
  purchase: { label: 'Record purchase', fields: [product, quantity, units, money('Total cost'), money('Amount already paid'), business, textField('Supplier name')] },
  sale: { label: 'Record cash sale', fields: [product, quantity, units, money('Full amount already received'), choose('Fulfillment', ['pickup','delivery']), business] },
  expense: { label: 'Record expense', fields: [accounts,textField('Expense category'),money('Amount paid')] },
  inflow: { label: 'Record cash inflow', fields: [accounts,money('Amount received')] },
  transfer: { label: 'Transfer between accounts', fields: [choose('From account','accounts'),choose('To account','otherAccounts'),money('Amount transferred')] },
  debt: { label: 'Record existing debt', fields: [textField('Debt name'),choose('Type',['business','personal']),money('Principal outstanding')] },
  borrow: { label: 'Record new borrowing', fields: [textField('Debt name'),accounts,money('Principal received')] },
  repay: { label: 'Repay debt principal', fields: [choose('Debt','debts'),choose('Funding account','matchingAccounts'),money('Principal paid')] },
  bill: { label: 'Record supplier bill', fields: [textField('Supplier or bill name'),choose('Type',['business','personal']),textField('Expense category'),money('Amount owed')] },
  pay: { label: 'Pay supplier bill', fields: [choose('Bill','payables'),choose('Funding account','matchingAccounts'),money('Amount paid')] },
  receivable: { label: 'Record existing receivable', fields: [textField('Receivable name'),choose('Type',['business','personal']),money('Amount owed to you')] },
  collect: { label: 'Collect receivable', fields: [choose('Receivable','receivables'),choose('Receiving account','matchingAccounts'),money('Amount received')] },
  asset: { label: 'Record non-cash asset', fields: [textField('Asset name'),choose('Type',['business','personal']),money('Recorded asset value')] },
  correction: { label: 'Correct a recorded amount', fields: [choose('Recent entry','history'),money('Replacement amount'),textField('Correction reason')] },
  void: { label: 'Void a ledger entry', fields: [choose('Recent ledger entry','history'),textField('Reason for void')] },
};
// Menus group existing operations; callbacks for individual forms remain stable.
const sections = {
  cash: { label: 'Cash and accounts', kinds: ['expense','inflow','transfer','account'] },
  stock: { label: 'Sales and inventory', kinds: ['sale','purchase','opening'] },
  lending: { label: 'Debt and assets', kinds: ['repay','borrow','debt','asset'] },
  balances: { label: 'Bills and receivables', kinds: ['bill','pay','receivable','collect'] },
  fixes: { label: 'Fix ledger entries', kinds: ['correction','void'] },
};
const button = (text, callback_data) => ({ text, callback_data });
const nav = [[button('Accounting home','acct'),button('Main menu','menu')]];
const toKeyboard = inline_keyboard => ({inline_keyboard});
const key = (token, action) => 'aw:' + token + ':' + action;
const pages = 8;
const editableDate = kind => !['correction','void'].includes(kind);
const monthMove = (month,step) => {
  const date=new Date(month+'-01T12:00:00Z'); date.setUTCMonth(date.getUTCMonth()+step);
  return date.toISOString().slice(0,7);
};
const dayString=(month,day)=>month+'-'+String(day).padStart(2,'0');
const daysInMonth=month=>new Date(Date.parse(monthMove(month,1)+'-01T12:00:00Z')-86400000).getUTCDate();
const moneyRe = /^\d{1,9}(?:\.\d{1,2})?$/;
const qtyRe = /^\d{1,6}(?:\.\d{1,9})?$/;
const freeText = x => x && x.length <= 100 && !/[|\u0000-\u001f\u007f]/.test(x) && !x.startsWith('/');

function valuesFor(d, f) {
  if (Array.isArray(f.choices)) return f.choices.map(x=>({label:x,value:x}));
  if (f.choices==='matchingAccounts') {
    const key={repay:'debts',pay:'payables',collect:'receivables'}[d.kind];
    const domain=d.options[key]?.find(x=>x.value===d.values[0])?.domain;
    return d.options.accounts.filter(x=>x.domain===domain);
  }
  if (f.choices==='otherAccounts') return d.options.accounts.filter(x=>x.value!==d.values[0]);
  if (f.choices==='units') {
    const count = d.options.products.find(p=>p.value===d.values[0])?.unit==='unit';
    return Object.keys(RETAIL_UNITS).filter(u=>(u==='unit')===count).map(u=>({label:u,value:u}));
  }
  return d.options[f.choices] ?? [];
}

function screen({token,data:d}) {
  const form = forms[d.kind], current = form.fields[d.values.length], rows=[];
  const code = (label, action) => button(label, key(token,action));
  let text = form.label.toUpperCase() + '\n' + d.date;
  if(d.dateMonth) {
    text+='\n\nChoose the actual transaction date · '+d.dateMonth;
    const last=daysInMonth(d.dateMonth), today=dayAt(Date.now());
    for(let i=1;i<=last;i+=7)rows.push(Array.from({length:Math.min(7,last-i+1)},(_,j)=>i+j)
      .filter(day=>dayString(d.dateMonth,day)<=today).map(day=>code(String(day),'date'+day)));
    const monthNav=[];
    if(d.dateMonth>'1900-01')monthNav.push(code('Earlier month','dateprev'));
    if(d.dateMonth<today.slice(0,7))monthNav.push(code('Later month','datenext'));
    if(monthNav.length)rows.push(monthNav);
    rows.push([code('Keep '+d.date,'datekeep')]);
    return {text,keyboard:toKeyboard([...rows.filter(row=>row.length),...nav])};
  }
  if (current) text += '\nStep ' + (d.values.length + 1) + ' of ' + form.fields.length;
  if (!current) {
    text += '\nReview before recording\n\n' + d.values.map((v,i)=>{
      const f=form.fields[i], label=f.kind==='choose'?valuesFor(d,f).find(o=>o.value===v)?.label:v;
      return f.label + ': ' + (f.kind==='money'?'$':'') + safe(label ?? v);
    }).join('\n');
    text += d.processing ? '\n\nIf the previous confirmation was interrupted, retry safely.' :
      d.kind==='void'?'\n\nConfirm only if this ledger entry should be voided.': '\n\nConfirm only if these details are correct.';
    rows.push([code(d.processing?'Retry confirmation':'Confirm and record','yes')]);
  } else if (current.kind==='choose') {
    const options=valuesFor(d,current);
    const page=Math.min(d.page??0,Math.max(0,Math.ceil(options.length/pages)-1));
    text += '\n\n' + current.label + (options.length?'':'\nNo eligible choices. Add the required records, then restart this draft.');
    rows.push(...options.slice(page*pages,page*pages+pages).map((v,i)=>[code(safe(v.label).slice(0,60),'c'+(page*pages+i))]));
    const paging = [];
    if(page>0)paging.push(code('Previous','p'+(page-1)));
    if((page+1)*pages<options.length)paging.push(code('Next','p'+(page+1)));
    if(paging.length)rows.push(paging);
  } else if (current.kind==='text') {
    if(d.textUntil>Date.now()){
      text += '\n\nType '+current.label.toLowerCase()+' and send it here. It stays in the draft until you confirm.';
    }else{
      text += '\n\n' + current.label + '\nTap Type below, or reply to this message.';
      rows.push([code('Type '+current.label.toLowerCase(),'type')]);
    }
  } else {
    const valid=(current.kind==='money'?moneyRe:qtyRe).test(d.digits||'');
    text += '\n\n' + current.label + ': ' + (current.kind==='money'?'$':'') + (d.digits || '0');
    for (let i=1;i<10;i+=3) rows.push([i,i+1,i+2].map(x=>code(String(x),'d'+x)));
    rows.push([code('0','d0'),code('.','dot'),code('Delete','del')]);
    if(valid)rows.push([code('Use this value','value')]);
  }
  if(!d.processing&&!d.values.length&&editableDate(d.kind))rows.push([code('Change date','datepick')]);
  if(!d.processing)rows.push([...(d.values.length?[code('Back','back')]:[]),code('Cancel draft','cancel')]);
  rows.push(...nav);
  return { text, keyboard:toKeyboard(rows) };
}

async function snapshot(store, ownerId, kind, date) {
  if (kind==='account') return {};
  const {state, rows, version} = await store.state(ownerId,dayAt(Date.now()),{asOf:date});
  const option = x => ({label:x.name,value:x.name,domain:x.domain});
  const obligation=x=>({...option(x),value:x.id??x.name,label:(x.name??x.customer??'Customer balance')+' · '+x.domain+' · $'+(x.balance/100).toFixed(2)});
  if(kind==='void'||kind==='correction'){
    const revised=new Map();
    const history=[];
    for(const r of rows??[]) {
      const edits=correctionEdits(r.event);
      if(edits)for(const x of edits)revised.set(x.target,x.replacement);
      else history.push(r);
    }
    const recent=history.map(r=>({...r,event:revised.has(r.id)?revised.get(r.id):r.event}))
      .filter(r=>r.event && !r.event.managedPeriod && (kind==='void'||['expense','inflow','transfer'].includes(r.event.kind)))
      .slice(-30).reverse();
    const protectedIds=kind==='void' ? await store.protectedOrderSaleIds?.(ownerId,recent.filter(r=>r.event.kind==='sale').map(r=>r.id)) : null;
    const choices=recent.filter(r=>!protectedIds?.has(r.id))
      .map(r=>({label:'#'+r.seq+' '+r.event.date+' · '+r.event.kind+(r.event.amount?' · $'+r.event.amount:''),value:r.id,event:r.event}));
    return {history:choices,version};
  }
  return {
    accounts:(state.accounts??[]).map(option),
    business:(state.accounts??[]).filter(x=>x.domain==='business').map(option),
    debts:(state.debts??[]).filter(x=>x.balance>0).map(obligation),
    payables:(state.payables??[]).filter(x=>x.balance>0).map(obligation),
    receivables:(state.receivables??[]).filter(x=>x.balance>0).map(x=>obligation({...x,domain:x.domain??'business'})),
    products:(state.products??[]).filter(x=>x.active!==false).map(x=>({...option(x),unit:x.inventoryUnit??'g'})),
  };
}

async function prepare(d, ownerId, store) {
  const values=d.values;
  if (d.kind==='correction') {
    const target=d.options.history.find(x=>x.value===values[0]);
    if(!target)throw new BuildaError('Cannot find the reviewed entry.');
    return {kind:'correct',date:d.date,target:target.value,reason:values[2],replacement:{...target.event,amount:values[1]}};
  }
  if (['asset','debt'].includes(d.kind)) return {kind:d.kind,date:d.date,name:values[0],domain:values[1],amount:values[2]};
  if (d.kind==='receivable') return {kind:'openingReceivable',date:d.date,name:values[0],domain:values[1],amount:values[2]};
  if (d.kind==='bill') return {kind:'bill',date:d.date,name:values[0],domain:values[1],category:values[2],amount:values[3]};
  if (['borrow','repay'].includes(d.kind)) return {kind:d.kind,date:d.date,name:values[0],account:values[1],amount:values[2]};
  if (d.kind==='pay') return {kind:'payPayable',date:d.date,payable:values[0],account:values[1],amount:values[2]};
  if (d.kind==='collect') return {kind:'collect',date:d.date,sale:values[0],account:values[1],amount:values[2]};
  if (d.kind==='transfer') return {kind:'transfer',date:d.date,account:values[0],to:values[1],amount:values[2]};
  const args=d.kind==='sale'
    ? [values[0],values[1],values[2],values[3],values[3],values[4],values[5]] : values;
  // Values are individual fields, never executable user command text.
  if(args.some(v=>String(v).includes('|')))throw new BuildaError('A selected label contains a separator. Review the entry.');
  let event;
  const collector={state:()=>store.state(ownerId,dayAt(Date.now()),{asOf:d.date}),async append(_owner,prepared){event=prepared;return {seq:0};}};
  await executeText('/'+d.kind+' '+args.join(' | '),{store:collector,ownerId,today:d.date});
  if(!event)throw new BuildaError('This draft could not be prepared.');
  return event;
}

export async function dismissAccountingText(store,ownerId) {
  if(!store.pool)return;
  const db=accountingDrafts(store,ownerId),draft=await db.read();
  if(!draft?.data.textUntil)return;
  const data={...draft.data};delete data.textUntil;delete data.textArmedAt;
  // De-arming does not invalidate the accounting screen's existing buttons.
  await db.put(draft.token,draft.token,data);
}

export async function handleAccountingUpdate(update,{api,store,ownerId,render, drafts= () => accountingDrafts(store,ownerId)}) {
  const cb=update.callback_query, msg=update.message;
  const chat=cb?.message?.chat ?? msg?.chat, actor=cb?.from ?? msg?.from;
  if (chat?.type!=='private'||String(chat?.id)!==String(ownerId)||String(actor?.id)!==String(ownerId))return false;
  const input=cb?.data;
  const isButton=typeof input==='string'&&(input==='acct'||/^ac:[a-z]+$/.test(input)||input.startsWith('aw:'));
  if(cb&&!isButton)return false;
  const typed=typeof msg?.text==='string'&&!msg.text.trimStart().startsWith('/');
  if(!isButton&&!typed)return false;
  if(isButton)await api.answerCallback(cb.id).catch(()=>{});
  try {
  const db=drafts();
  const draft=await db.read();
  const show=async d=>{const s=screen(d);await render(s.text,s.keyboard);};
  const home=async (notice='')=>{
    const rows = draft ? [[button('Resume saved draft',key(draft.token,'resume'))]] :
      Object.entries(sections).map(([kind,section])=>[button(section.label,'ac:'+kind)]);
    const hint = draft ? 'Finish or cancel your saved draft before starting another entry.' : 'Choose what you need to record or fix.';
    await render('ACCOUNTING\n'+hint+(notice?'\n\n'+notice:''),toKeyboard([...rows,[button('Main menu','menu')]]));
  };
  if(typed){
    if(!draft||draft.data.processing||draft.data.dateMonth||forms[draft.data.kind].fields[draft.data.values.length]?.kind!=='text')return false;
    const dashboard=await store.ownerDashboard?.(ownerId);
    const directReply=dashboard?.messageId===Number(msg.reply_to_message?.message_id) &&
      msg.reply_to_message?.text?.startsWith(forms[draft.data.kind].label.toUpperCase()+'\n');
    const armed=!msg.reply_to_message&&draft.data.textUntil>Date.now()&&
      Number.isSafeInteger(update.update_id)&&update.update_id>draft.data.textArmedAt;
    if(!directReply&&!armed)return false;
    const value=msg.text.trim();
    if(!freeText(value)){
      const next=screen(draft);
      await render(next.text+'\n\nUse 1–100 characters without a pipe or line break.',next.keyboard);
      return true;
    }
    if(Number.isSafeInteger(update.update_id)&&update.update_id<=(draft.data.lastText??-1)){await show(draft);return true;}
    const data={...draft.data,values:[...draft.data.values,value],digits:'',page:0,lastText:update.update_id};
    delete data.textUntil;delete data.textArmedAt;
    const token=crypto.randomUUID();
    if(await db.put(draft.token,token,data))await show({token,data});
    return true;
  }
  if(input==='acct'){await home();return true;}
  if(input.startsWith('ac:')){
    const kind=input.slice(3);
    if(Object.hasOwn(sections,kind)){
      if(draft){await home();return true;}
      const section=sections[kind];
      await render(section.label.toUpperCase()+'\nChoose an action.',toKeyboard([
        ...section.kinds.map(form=>[button(forms[form].label,'ac:'+form)]),...nav,
      ]));
      return true;
    }
    if(!Object.hasOwn(forms,kind)){await home();return true;}
    if(draft){await show(draft);return true;}
    const token=crypto.randomUUID(), date=dayAt(Date.now());
    const data={ kind,date,key:token,options:await snapshot(store,ownerId,kind,date),values:[],digits:'',page:0 };
    if(await db.put(null,token,data))await show({token,data});
    return true;
  }
  const m=/^aw:([0-9a-f-]{36}):([a-z0-9]+)$/.exec(input);
  if(!draft||m?.[1]!==draft.token){
    if(draft){const next=screen(draft);await render(next.text+'\n\nThat button was from an earlier step.',next.keyboard);}
    else await home('That screen is no longer current.');
    return true;
  }
  const action=m[2], d=draft.data, f=forms[d.kind].fields[d.values.length];
  if(action==='resume'){await show(draft);return true;}
  if(action==='yes'&&!f){
    let active=draft;
    try {
      if(!d.processing){
        const event=await prepare(d,ownerId,store);
        active={token:crypto.randomUUID(),data:{...d,processing:true,event}};
        if(!await db.put(draft.token,active.token,active.data))return true;
      }
      await store.append(ownerId,active.data.event,{requestKey:'accounting-ui:'+d.key,expectedRevision:['correction','void'].includes(d.kind)?d.options.version:undefined});
      await db.remove(active.token);
      await render('Ledger entry recorded.',toKeyboard(nav));
    } catch(e){
      if(e instanceof BuildaError){
        if(e.code==='STALE_LEDGER_REVISION'&&['correction','void'].includes(d.kind)){
          if(await db.remove(active.token)){
            const action=d.kind==='void'?'Choose an entry to void':'Choose an entry to correct';
            await render('The ledger changed while you were reviewing this entry. Nothing was recorded. Choose the entry again to review the latest ledger.',toKeyboard([[button(action,'ac:'+d.kind)],...nav]));
          }
          return true;
        }
        const token=crypto.randomUUID(), data={...d,processing:false,values:[]};
        delete data.event;
        if(await db.put(active.token,token,data))
          await render('Nothing was recorded. Review the entry again. '+safe(e.message).split(' Use /')[0],toKeyboard([[button('Review draft',key(token,'resume'))],...nav]));
        else if(active.token!==draft.token && await db.put(draft.token,token,data))
          await render('Nothing was recorded. Review the draft.',toKeyboard([[button('Review draft',key(token,'resume'))],...nav]));
      } else {
        const current=await db.read();
        if(current?.data.processing){const s=screen(current);await render('Could not confirm the result. Retry safely from this draft.\n\n'+s.text,s.keyboard);}
        else await render('The result could not be confirmed. Check ledger history before recording it again.',toKeyboard(nav));
      }
    }
    return true;
  }
  if(d.processing){await show(draft);return true;}
  if(action==='cancel'){
    if(await db.remove(draft.token))await render('Draft canceled. No ledger entry changed.',toKeyboard(nav));
    return true;
  }
  let data={...d,values:[...d.values]};
  delete data.textUntil;delete data.textArmedAt;
  if(action==='type'&&f?.kind==='text'&&!d.dateMonth&&Number.isSafeInteger(update.update_id)){
    data.textUntil=Date.now()+120000;data.textArmedAt=update.update_id;
  }
  else if(action==='datepick'&&!data.values.length&&editableDate(d.kind))data.dateMonth=d.date.slice(0,7);
  else if(d.dateMonth) {
    const today=dayAt(Date.now());
    if(action==='datekeep')delete data.dateMonth;
    else if(action==='dateprev'&&d.dateMonth>'1900-01')data.dateMonth=monthMove(d.dateMonth,-1);
    else if(action==='datenext'&&d.dateMonth<today.slice(0,7))data.dateMonth=monthMove(d.dateMonth,1);
    else if(/^date[1-9]\d?$/.test(action)) {
      const day=Number(action.slice(4)), date=dayString(d.dateMonth,day);
      if(day>daysInMonth(d.dateMonth)||date>today)return true;
      data.date=date;delete data.dateMonth;
      data.options=await snapshot(store,ownerId,d.kind,date);
    }else return true;
  }
  else if(action==='back'&&data.values.length){data.values.pop();data.page=0;data.digits='';}
  else if(f?.kind==='choose'&&/^c\d+$/.test(action)){
    const idx=Number(action.slice(1)), page=d.page??0;
    const option=valuesFor(d,f)[idx];
    if(!option||Math.floor(idx/pages)!==page)return true;
    data.values.push(option.value);data.page=0;
  } else if(f?.kind==='choose'&&/^p\d+$/.test(action)){
    const p=Number(action.slice(1));
    if(!Number.isSafeInteger(p)||p<0||p>=Math.ceil(valuesFor(d,f).length/pages))return true;
    data.page=p;
  } else if(['money','quantity'].includes(f?.kind)){
    const re=f.kind==='money'?moneyRe:qtyRe;
    if(action==='value'&&re.test(data.digits)){data.values.push(data.digits);data.digits='';}
    else if(action==='del')data.digits=data.digits.slice(0,-1);
    else if(action==='dot'&&!data.digits.includes('.'))data.digits=(data.digits||'0')+'.';
    else if(/^d\d$/.test(action)&&re.test(data.digits+action[1]))data.digits+=action[1];
    else return true;
  } else return true;
  const token=crypto.randomUUID();
  if(await db.put(draft.token,token,data))await show({token,data});
  return true;
  } catch {
    if(!isButton)return false;
    await render('Could not open this accounting step. Check the ledger for any confirmation already attempted, or open accounting to retry.',toKeyboard(nav));
    return true;
  }
}
