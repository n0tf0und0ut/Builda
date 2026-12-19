import test from 'node:test';
import assert from 'node:assert/strict';
import { handleUpdate } from '../src/app.mjs';
import { TelegramApi } from '../src/telegram.mjs';

const owner=42, chat={id:owner,type:'private'}, dashboard=500;
function harness({deleteFails=false,backupFails=false}={}){
  let latestCash=1000, next=30;
  const calls=[];
  const api={
    async answerCallback(){},
    async sendMessage(id,text,keyboard){calls.push(['send',id,text,keyboard]);return {message_id:501};},
    async editMessage(id,mid,text,keyboard){calls.push(['edit',id,mid,text,keyboard]);},
    async deleteMessage(id,mid){calls.push(['delete',id,mid]);if(deleteFails)throw Error('denied');},
    async downloadFile(){calls.push(['download']);if(backupFails)throw Error('unavailable');return '{}';},
  };
  const store={
    async ownerDashboard(){return {messageId:dashboard,pending:false};},
    async state(){return {state:{accounts:[{domain:'business'}],summary:{businessCash:latestCash,deployable:latestCash},monthly:[]},rows:[]};},
    async stageRestore(){calls.push(['stage']);return {records:0,token:'c377db80-766d-4279-9ce9-92da4a81aa12'};},
  };
  const run=update=>handleUpdate({update_id:++next,...update},{api,store,ownerId:owner,orders:{}});
  const msg=(body,where=chat,who=owner,mid=next)=>run({message:{message_id:mid,from:{id:who},chat:where,...body}});
  return {calls,api,store,msg,setCash(n){latestCash=n;},button(data){return run({callback_query:{id:'x',data,from:{id:owner},message:{chat,message_id:dashboard}}});}};
}

test('removes only the exact new owner message after handling it, keeping one dashboard',async()=>{
  const h=harness();
  await h.msg({text:'/menu'},chat,owner,81);
  assert.deepEqual(h.calls.map(x=>x.slice(0,3)),[['edit',owner,dashboard],['delete',owner,81]]);
  await h.msg({text:'unrelated unarmed text'},chat,owner,82);
  await h.msg({photo:[{file_id:'fixture'}]},chat,owner,83);
  await h.msg({text:'/menu'},{id:-99,type:'group'},owner,84);
  await h.msg({text:'/start'},{id:99,type:'private'},99,85);
  assert.deepEqual(h.calls.filter(x=>x[0]==='delete').map(x=>x.slice(1)),[[owner,81],[owner,82],[owner,83]]);
});

test('refresh reads fresh finances and edits the same message even if cleanup previously failed',async()=>{
  const h=harness({deleteFails:true});
  await h.msg({text:'/menu'},chat,owner,90);
  await h.button('owner:money:overview');
  const before=h.calls.at(-1);
  assert.match(before[3],/Recorded business cash: \$10.00/);
  const refresh=before[4].inline_keyboard.flat().find(x=>x.text==='Refresh');
  assert.ok(refresh);
  h.setCash(2516);
  await h.button(refresh.callback_data);
  const after=h.calls.at(-1);
  assert.deepEqual(after.slice(0,3),['edit',owner,dashboard]);
  assert.match(after[3],/Recorded business cash: \$25.16/);
  assert.equal(h.calls.filter(x=>x[0]==='send').length,0);
});

test('recovery files remain available on both successful preview and failed upload',async()=>{
  const h=harness();
  await h.msg({document:{file_id:'backup',file_size:2}},chat,owner,100);
  assert.deepEqual(h.calls.map(x=>x[0]),['download','stage','send']);
  const failed=harness({backupFails:true});
  await failed.msg({document:{file_id:'backup',file_size:2}},chat,owner,101);
  assert.deepEqual(failed.calls.map(x=>x[0]),['download','send']);
  assert.match(failed.calls.at(-1)[2],/upload was kept/);
});

test('delete sends the documented Telegram method and exact chat and message IDs',async t=>{
  const requests=[];
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    requests.push([new URL(url).pathname.split('/').at(-1),JSON.parse(opts.body)]);
    return Response.json({ok:true,result:true});
  });
  await new TelegramApi('fixture').deleteMessage(owner,108);
  assert.deepEqual(requests,[['deleteMessage',{chat_id:owner,message_id:108}]]);
});
