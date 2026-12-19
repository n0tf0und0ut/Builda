import test from 'node:test';
import assert from 'node:assert/strict';
import { TelegramApi } from '../src/telegram.mjs';
import { handleUpdate } from '../src/app.mjs';

const id=12345;
const update={update_id:100, callback_query:{id:'callback',data:'help',from:{id},message:{message_id:22,chat:{id,type:'private'}}}};
const cases=[
  ['unchanged Telegram edit', {description:'Bad Request: message is not modified: same text'}, 0],
  ['confirmed missing dashboard', {description:'Bad Request: message to edit not found'}, 1],
  ['unrelated edit rejection', {description:'Bad Request: invalid markup'}, 0],
  ['ambiguous transport failure', new Error('timed out'), 0],
];
for (const [label,result,sends] of cases) test(label,async (t)=>{
  const calls=[];
  t.mock.method(globalThis,'fetch',async (url, options)=>{
    const method=new URL(url).pathname.split('/').at(-1);
    calls.push({method,body:JSON.parse(options.body)});
    if(method==='editMessageText'){
      if(result instanceof Error) throw result;
      return Response.json({ok:false,error_code:400,description:result.description},{status:400});
    }
    return Response.json({ok:true,result:true});
  });
  await handleUpdate(update,{api:new TelegramApi('test'),ownerId:String(id),store:{},orders:{}});
  assert.equal(calls.filter(x=>x.method==='answerCallbackQuery').length,1);
  assert.equal(calls.filter(x=>x.method==='editMessageText').length,1);
  assert.equal(calls.find(x=>x.method==='editMessageText').body.message_id,22);
  assert.equal(calls.filter(x=>x.method==='sendMessage').length,sends);
});

for (const acknowledgementFails of [false,true]) test(
  'catalog acknowledges before its ledger read' + (acknowledgementFails ? ' and survives an expired callback' : ''),
  async () => {
    const calls=[];
    const api={
      async answerCallback() { calls.push('ack'); if(acknowledgementFails) throw Error('expired'); },
      async editMessage(chatId,messageId) { assert.equal(chatId,id); assert.equal(messageId,22); calls.push('edit'); },
      async sendMessage() { assert.fail('catalog must edit the current dashboard'); },
    };
    const state={ categories:[],products:[] };
    await handleUpdate({...update,callback_query:{...update.callback_query,data:'catalog'}},{
      api, ownerId:String(id), orders:{}, store:{async state(){calls.push('read'); return {state};}},
    });
    assert.deepEqual(calls,['ack','read','edit']);
  }
);

function dashboardStoreDb() {
  const row={ messageId:null,pending:false,ticket:null };
  const connect=()=>({
    async ownerDashboard() { return { ...row,...(row.ready && row.ticket ? {resetTicket:row.ticket} : {}) }; },
    async adoptDashboard(_owner, messageId) {
      if(row.messageId!==null || row.pending) return false;
      row.messageId=messageId; return true;
    },
    async claimDashboard(_owner, messageId, ticket) {
      if(row.messageId!==messageId || row.pending) return false;
      row.pending=true; row.ticket=ticket; return true;
    },
    async abandonDashboardClaim(_owner,ticket) {
      if (!row.ready || row.ticket!==ticket) return false;
      row.pending=false; row.ticket=null; return true;
    },
    async finishDashboard(_owner,ticket,messageId) {
      if(ticket!==row.ticket) return false;
      row.pending=false; row.ticket=null; row.messageId=messageId; return true;
    },
  });
  return { row,connect };
}

const command = {update_id:101,message:{text:'/menu',from:{id},chat:{id,type:'private'}}};
const callbackFrom = (message_id,data='help')=>({...update,callback_query:{
  ...update.callback_query,data,message:{...update.callback_query.message,message_id},
}});

test('owner commands and navigation after a runtime restart reuse one dashboard',async()=>{
  const db=dashboardStoreDb(), edits=[];
  let sent=0;
  const api={
    async sendMessage(){sent++;return {message_id:68};},
    async editMessage(_chat,messageId,text,keyboard){edits.push({messageId,text,keyboard});},
    async answerCallback(){},
  };
  const run=(input)=>handleUpdate(input,{api,store:db.connect(),orders:{},ownerId:String(id)});
  await run(command);
  await run(command);
  await run(callbackFrom(68));
  await run(callbackFrom(24));
  assert.equal(sent,1);
  assert.deepEqual(edits.map(e=>e.messageId),[68,68,68,24]);
  assert.deepEqual(edits.at(-1).keyboard.inline_keyboard.flat().map(b=>b.callback_data),['owner:open']);
  assert.equal(db.row.messageId,68);
});

test('confirmed missing replaces just once under concurrent owner requests',async()=>{
  const db=dashboardStoreDb(); db.row.messageId=68;
  let sends=0;
  const api={
    async sendMessage(){sends++;return {message_id:69};},
    async editMessage(_chat,messageId){
      if(messageId===68) throw Object.assign(Error('missing'),{editOutcome:'missing-target'});
    },
  };
  const run=()=>handleUpdate(command,{api,store:db.connect(),orders:{},ownerId:String(id)});
  await Promise.all([run(),run()]);
  assert.equal(sends,1);
  assert.equal(db.row.messageId,69);
});

test('uncertain send persists its claim across restart; recovery button binds its actual message',async()=>{
  const db=dashboardStoreDb();
  let marker,sends=0,edits=0;
  const api={
    async sendMessage(_chat,_text,keyboard){
      if (!keyboard?.inline_keyboard) return {message_id:500};
      assert.equal(keyboard.inline_keyboard.length,1);
      assert.equal(keyboard.inline_keyboard[0].length,1);
      marker=keyboard.inline_keyboard.at(-1)[0].callback_data;
      sends++;
      throw Error('Connection reset after Telegram may have sent the message');
    },
    async editMessage(_chat,messageId){assert.equal(messageId,90);edits++;},
    async answerCallback(){},
  };
  const run=(input)=>handleUpdate(input,{api,store:db.connect(),orders:{},ownerId:String(id)});
  await run(command);
  assert.equal(db.row.pending,true);
  await run(command);
  assert.equal(sends,1);
  await run(callbackFrom(90,marker));
  assert.equal(db.row.messageId,90);
  assert.equal(db.row.pending,false);
  await run(command);
  assert.equal(edits,2);
});

test('owner-confirmed no-delivery recovery clears only the stalled claim and does not resend',async()=>{
  const db=dashboardStoreDb();
  let sends=0,reset;
  const api={
    async sendMessage(_chat,_text,keyboard){
      const action=keyboard?.inline_keyboard?.at(-1)?.[0]?.callback_data;
      if (action?.startsWith('owner-dashboard-reset:')) { reset=action; return {message_id:501}; }
      if(action?.startsWith('owner-dashboard-resume:')){
        if (++sends===1) throw Error('Never delivered');
        return {message_id:502};
      }
      return {message_id:500};
    },
    async editMessage(){},
    async answerCallback(){},
  };
  const run=(input)=>handleUpdate(input,{api,store:db.connect(),orders:{},ownerId:String(id)});
  await run(command);
  await run(command);
  assert.equal(reset,undefined);
  db.row.ready=true;
  await run(command);
  assert.match(reset,/^owner-dashboard-reset:/);
  await run(callbackFrom(501,reset));
  assert.equal(sends,1);
  assert.equal(db.row.pending,false);
  await run(command);
  assert.equal(sends,2);
  assert.equal(db.row.messageId,502);
});

test('real PostgreSQL persists and serializes dashboard replacement claims', {
  skip: !process.env.TEST_DATABASE_URL,
}, async () => {
  const { createPool, PostgresStore } = await import('../src/store/postgres.mjs');
  const pool=await createPool(process.env.TEST_DATABASE_URL);
  const one=new PostgresStore(pool,'a'.repeat(64));
  const two=new PostgresStore(pool,'a'.repeat(64));
  const owner='dashboard-test-'+crypto.randomUUID();
  try {
    await one.migrate();
    assert.deepEqual(await one.ownerDashboard(owner),{messageId:null,pending:false});
    const first=crypto.randomUUID();
    assert.equal(await one.claimDashboard(owner,null,first),true);
    assert.equal(await two.adoptDashboard(owner,22),false);
    assert.deepEqual(await two.ownerDashboard(owner),{messageId:null,pending:true});
    assert.equal(await two.finishDashboard(owner,first,22),true);
    const tickets=[crypto.randomUUID(),crypto.randomUUID()];
    const claims=await Promise.all(tickets.map(ticket=>two.claimDashboard(owner,22,ticket)));
    assert.equal(claims.filter(Boolean).length,1);
    assert.equal(await one.finishDashboard(owner,tickets[claims.indexOf(false)],23),false);
    assert.equal(await one.finishDashboard(owner,tickets[claims.indexOf(true)],24),true);
    assert.deepEqual(await two.ownerDashboard(owner),{messageId:24,pending:false});
    const stalled=crypto.randomUUID();
    assert.equal(await one.claimDashboard(owner,24,stalled),true);
    assert.equal(await two.abandonDashboardClaim(owner,stalled),false);
    await pool.query(
      "UPDATE builda_owner_dashboard SET creation_started_at=clock_timestamp()-interval '3 minutes' WHERE owner_id=$1",
      [owner],
    );
    assert.deepEqual(await two.ownerDashboard(owner),{messageId:24,pending:true,resetTicket:stalled});
    assert.equal(await one.abandonDashboardClaim(owner,stalled),true);
    assert.equal(await two.finishDashboard(owner,stalled,25),false);
    assert.deepEqual(await two.ownerDashboard(owner),{messageId:24,pending:false});
  } finally {
    await pool.query('DELETE FROM builda_owner_dashboard WHERE owner_id=$1',[owner]);
    await pool.end();
  }
});

test('owner order inbox stays on the persisted dashboard and stale order controls do not dispatch',async()=>{
  const db=dashboardStoreDb(), edits=[], acknowledgements=[];
  let sent=0, listings=0, transitions=0;
  const api={
    async sendMessage(){sent++;return {message_id:68};},
    async editMessage(_chat,messageId,text,keyboard){edits.push({messageId,text,keyboard});},
    async answerCallback(_id,text){acknowledgements.push(text);},
  };
  const orders={
    async expire(){}, async list(){listings++;return [];},
    async transition(){transitions++;assert.fail('old order controls must not run');},
  };
  const run=input=>handleUpdate(input,{api,store:db.connect(),orders,ownerId:String(id)});
  await run(command);
  await run(callbackFrom(68,'orders'));
  assert.equal(listings,1);
  assert.equal(sent,1);
  assert.equal(edits.at(-1).messageId,68);
  assert.match(edits.at(-1).text,/No active orders/);
  assert.ok(edits.at(-1).keyboard.inline_keyboard.flat().some(button=>button.callback_data==='menu'));
  await run(callbackFrom(24,'oa:old:accepted'));
  assert.equal(transitions,0);
  assert.match(acknowledgements.at(-1),/no longer current/);
});

test('owner can recover a dashboard hidden by clearing Telegram history', async (t) => {
  const db=dashboardStoreDb(); db.row.messageId=68;
  const calls=[];
  t.mock.method(globalThis,'fetch',async(url, options)=>{
    const method=new URL(url).pathname.split('/').at(-1);
    const body=JSON.parse(options.body);
    calls.push([method,body]);
    // Telegram can still see and edit message 68; the owner cannot.
    return Response.json({ok:true,result:method==='sendMessage'?{message_id:72}:true});
  });
  const run=(text,message_id)=>handleUpdate({
    update_id:message_id,message:{...command.message,text,message_id},
  },{api:new TelegramApi('test'),store:db.connect(),orders:{},ownerId:String(id)});
  await run('/start',70);
  assert.deepEqual(calls.map(([m,b])=>[m,b.message_id]),[['editMessageText',68],['deleteMessage',70]]);
  calls.length=0;
  await run('/recover',71);
  assert.deepEqual(calls.map(([m,b])=>[m,b.message_id]),[
    ['sendMessage',undefined],['editMessageText',72],['deleteMessage',68],['deleteMessage',71],
  ]);
  assert.equal(db.row.messageId,72);
  assert.equal(db.row.pending,false);
  calls.length=0;
  await run('/start',73);
  assert.deepEqual(calls.map(([m,b])=>[m,b.message_id]),[['editMessageText',72],['deleteMessage',73]]);
});

test('rejected replacement preserves the old dashboard and never deletes it', async () => {
  const db=dashboardStoreDb(); db.row.messageId=68;
  const deletions=[];
  let sent=0;
  const api={
    async sendMessage(){
      if(++sent===1)throw Object.assign(new Error('Rejected'),{code:'TELEGRAM_API_ERROR',status:400});
      return {message_id:72};
    },
    async deleteMessage(_chat,id){deletions.push(id);},
  };
  await handleUpdate({update_id:71,message:{...command.message,text:'/recover',message_id:71}},
    {api,store:db.connect(),orders:{},ownerId:String(id)});
  assert.deepEqual(deletions,[71]);
  assert.equal(sent,2);
  assert.equal(db.row.messageId,68);
  assert.equal(db.row.pending,false);
});

test('resume of an ambiguously delivered replacement retires only the previous dashboard',async()=>{
  const db=dashboardStoreDb(); db.row.messageId=68;
  const deleted=[], edits=[];
  let resume;
  const api={
    async sendMessage(_chat,_text,keyboard) {
      resume=keyboard.inline_keyboard[0][0].callback_data;
      throw Error('Telegram response was lost after delivery');
    },
    async deleteMessage(_chat,id){deleted.push(id);},
    async editMessage(_chat,id){edits.push(id);},
    async answerCallback(){},
  };
  const run=(input)=>handleUpdate(input,{api,store:db.connect(),orders:{},ownerId:String(id)});
  await run({...command,message:{...command.message,text:'/recover',message_id:71}});
  assert.deepEqual(deleted,[71]);
  assert.equal(db.row.pending,true);
  await run(callbackFrom(72,resume));
  assert.equal(db.row.messageId,72);
  assert.deepEqual(deleted,[71,68]);
  // If the keyboard edit response is lost, the same Resume still works.
  await run(callbackFrom(72,resume));
  assert.deepEqual(edits,[72,72]);
  assert.deepEqual(deleted,[71,68]);
});
