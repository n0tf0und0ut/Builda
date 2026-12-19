import test from 'node:test';
import assert from 'node:assert/strict';
import { BuildaError } from '../builda-engine.mjs';
import { handleAccountingUpdate } from '../src/accounting-telegram.mjs';

const ownerId='2', privateChat={type:'private',id:2}, from={id:2};
function fixture() {
  let entry, screen, serial=0;
  const events=new Map();
  let interrupt=false;
  const store={async ownerDashboard(){return {messageId:17};},async append(owner,event,{requestKey}){
    assert.equal(owner,ownerId);
    if(!events.has(requestKey))events.set(requestKey,event);
    if(interrupt){interrupt=false;throw Error('Connection interrupted');}
    return {seq:events.size};
  }};
  const drafts=()=>({
    async read(){return structuredClone(entry);},
    async put(old,token,data) {
      if ((entry?.token??null)!==old)return false;
      entry=structuredClone({token,data});return true;
    },
    async remove(token){if(entry?.token!==token)return false;entry=null;return true;},
  });
  const dispatch=input=>handleAccountingUpdate({update_id:++serial,...input},{
    ownerId,store,drafts,api:{answerCallback:async()=>{}},render:(text,keyboard)=>{screen={text,keyboard};},
  });
  const callback=data=>dispatch({callback_query:{id:'cb',from,message:{chat:privateChat},data}});
  const tap=label=>{
    const b=screen.keyboard.inline_keyboard.flat().find(b=>b.text===label);
    assert.ok(b,'Missing '+label+' in '+screen.text);return callback(b.callback_data);
  };
  const reply=text=>dispatch({message:{chat:privateChat,from,text,reply_to_message:{message_id:17,text:screen.text}}});
  return {events,callback,tap,dispatch,reply,screen:()=>screen,interrupt:()=>{interrupt=true;},store};
}

test('account setup does not write before explicit confirmation; retry is idempotent across requests',async()=>{
  const f=fixture();
  await f.callback('acct');await f.tap('Cash and accounts');await f.tap('Open account');
  await f.reply('Operating');
  await f.tap('business');await f.tap('1');await f.tap('.');await f.tap('2');await f.tap('5');await f.tap('Use this value');
  assert.equal(f.events.size,0);
  f.interrupt();
  await f.tap('Confirm and record');assert.equal(f.events.size,1);
  assert.match(f.screen().text,/Retry safely/);
  await f.tap('Retry confirmation');assert.equal(f.events.size,1);
  assert.deepEqual([...f.events.values()].map(x=>[x.kind,x.name,x.domain,x.amount]),[['account','Operating','business','1.25']]);
});

test('cancel and stale buttons are nonmutating and private owner access is enforced',async()=>{
  const f=fixture();
  assert.equal(await f.dispatch({callback_query:{from:{id:5},message:{chat:{type:'private',id:5}},data:'acct'}}),false);
  await f.callback('acct');await f.tap('Cash and accounts');await f.tap('Open account');
  const old=f.screen().keyboard.inline_keyboard.flat().find(x=>x.text==='Cancel draft').callback_data;
  await f.reply('Operating');
  await f.callback(old);assert.match(f.screen().text,/earlier step/);
  await f.tap('Cancel draft');assert.equal(f.events.size,0);
});

test('guided amount correction preserves original date and fields and verifies revision',async()=>{
  const f=fixture();
  const original={kind:'expense',date:'2026-12-01',account:'Cash',category:'Shipping',amount:'25.00'};
  const target='98ca5da3-a5b3-5db8-146c-3a87d915dc61';
  f.store.state=async()=>({version:7,state:{},rows:[{id:target,seq:1,event:original}]});
  const append=f.store.append.bind(f.store);
  f.store.append=(owner,event,options)=>{ assert.equal(options.expectedRevision,7); return append(owner,event,options); };
  await f.callback('acct');await f.tap('Fix ledger entries');await f.tap('Correct a recorded amount');
  await f.tap('#1 2026-12-01 · expense · $25.00');
  await f.tap('2');await f.tap('4');await f.tap('Use this value');
  await f.reply('Statement total'); await f.tap('Confirm and record');
  const [result]=f.events.values();
  assert.equal(result.target,target);assert.equal(result.reason,'Statement total');
  assert.deepEqual(result.replacement,{...original,amount:'24'});
});

test('guided void offers ordinary ledger sales but not completed order settlements',async()=>{
  const f=fixture();
  const sale1='98ca5da3-a5b3-5db8-146c-3a87d915dc61', sale2='e751664f-3300-30b5-3d8e-b15634012857';
  const event={kind:'sale',date:'2026-12-01',amount:'25.00'};
  f.store.state=async()=>({version:2,state:{},rows:[{id:sale1,seq:1,event},{id:sale2,seq:2,event}]});
  f.store.protectedOrderSaleIds=async (owner,ids)=>{
    assert.equal(owner,ownerId);assert.deepEqual(ids,[sale2,sale1]);return new Set([sale2]);
  };
  await f.callback('acct');await f.tap('Fix ledger entries');await f.tap('Void a ledger entry');
  const labels=f.screen().keyboard.inline_keyboard.flat().map(b=>b.text);
  assert.ok(labels.some(b=>b.startsWith('#1 ')));
  assert.ok(!labels.some(b=>b.startsWith('#2 ')));
  assert.equal(f.events.size,0);
});

test('stale correction goes directly to a fresh ledger review without posting',async()=>{
  const f=fixture();let version=7, seen=[];
  const target='98ca5da3-a5b3-5db8-146c-3a87d915dc61';
  const original={kind:'expense',date:'2026-12-01',account:'Cash',category:'Shipping',amount:'25.00'};
  f.store.state=async()=>({version,state:{},rows:[{id:target,seq:1,event:original}]});
  const append=f.store.append.bind(f.store);
  f.store.append=(owner,event,opts)=>{
    seen.push(opts.expectedRevision);
    if(opts.expectedRevision!==version)throw Object.assign(new BuildaError('Ledger changed'),{code:'STALE_LEDGER_REVISION'});
    return append(owner,event,opts);
  };
  const finish=async()=>{
    await f.tap('#1 2026-12-01 · expense · $25.00');
    await f.tap('2');await f.tap('4');await f.tap('Use this value');await f.reply('Corrected receipt');await f.tap('Confirm and record');
  };
  await f.callback('acct');await f.tap('Fix ledger entries');await f.tap('Correct a recorded amount');
  version=8;
  await finish();
  assert.equal(f.events.size,0);
  assert.match(f.screen().text,/Nothing was recorded/);
  await f.tap('Choose an entry to correct');
  await finish();
  assert.deepEqual(seen,[7,8]);
  assert.equal(f.events.size,1);
});

test('legacy sale receivables can be collected only into business accounts',async()=>{
  const f=fixture();const sale='98ca5da3-a5b3-5db8-146c-3a87d915dc61';
  f.store.state=async()=>({version:1,rows:[],state:{
    accounts:[{name:'Business cash',domain:'business'},{name:'Personal cash',domain:'personal'}],
    receivables:[{id:sale,customer:'Synthetic customer',balance:1000}],
  }});
  await f.callback('acct');await f.tap('Bills and receivables');await f.tap('Collect receivable');
  await f.tap('Synthetic customer · business · $10.00');
  assert.ok(!f.screen().keyboard.inline_keyboard.flat().some(x=>x.text==='Personal cash'));
  await f.tap('Business cash');await f.tap('5');await f.tap('Use this value');await f.tap('Confirm and record');
  assert.deepEqual([...f.events.values()].map(x=>[x.kind,x.sale,x.account,x.amount]),[['collect',sale,'Business cash','5']]);
});

test('one tap enables plain text for the active field only and still requires confirmation',async()=>{
  const f=fixture();
  await f.callback('acct');await f.tap('Cash and accounts');await f.tap('Open account');
  const send=text=>f.dispatch({message:{chat:privateChat,from,text}});
  assert.equal(await send('Do not use this'),false);
  await f.tap('Type account name');
  await send('Operating');
  assert.match(f.screen().text,/Type/);
  assert.equal(await send('Do not use this either'),false);
  await f.tap('business');await f.tap('0');await f.tap('Use this value');
  assert.match(f.screen().text,/Operating/);
  assert.equal(f.events.size,0);
  await f.tap('Confirm and record');
  assert.equal(f.events.size,1);
});

test('accounting callback acknowledges before a storage error and offers retry',async()=>{
  const calls=[];
  const result=await handleAccountingUpdate({
    callback_query:{id:'cb',from,message:{chat:privateChat},data:'acct'}
  },{
    ownerId,store:{},api:{async answerCallback(){calls.push('ack');}},
    drafts:()=>({async read(){calls.push('read');throw Error('offline');}}),
    render:(text,markup)=>{calls.push(text);assert.ok(markup.inline_keyboard.flat().some(b=>b.callback_data==='acct'));},
  });
  assert.equal(result,true);
  assert.deepEqual(calls.slice(0,2),['ack','read']);
  assert.match(calls[2],/retry/);
});
