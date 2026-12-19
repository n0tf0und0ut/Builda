import test from 'node:test';
import assert from 'node:assert/strict';
import {handleOwnerSupport,ownerNotificationKeyboard} from '../src/owner-support.mjs';
const cb=(data,id=91,type='private')=>({id:12,data,from:{id},message:{message_id:34,chat:{id,type}}});
const mainMenu={inline_keyboard:[]};

test('only exact private owner support shortcuts are accepted',async()=>{
  const wrong={ownerId:91,store:{},api:{},mainMenu};
  assert.equal(await handleOwnerSupport({...wrong,callback:cb('owner:diagnostics',92)}),false);
  assert.equal(await handleOwnerSupport({...wrong,callback:cb('owner:open',91,'group')}),false);
  assert.equal(await handleOwnerSupport({...wrong,callback:cb('owner:notifications:mutate')}),false);
  assert.equal(await handleOwnerSupport({...wrong,callback:cb('notificationretry some-id')}),false);
  assert.deepEqual(ownerNotificationKeyboard.inline_keyboard.flat().map(x=>x.callback_data),['owner:open','owner:notifications']);
});

test('notification shortcut edits persisted dashboard without adopting notification',async()=>{
  const edits=[];
  const store={ownerDashboard:async()=>({messageId:17,pending:false}),
    adoptDashboard:async()=>assert.fail('must not adopt notification')};
  const api={answerCallback:async()=>{},editMessage:async(...args)=>edits.push(args),
    sendMessage:async()=>assert.fail('no extra dashboard needed')};
  assert.equal(await handleOwnerSupport({ownerId:91,callback:cb('owner:notifications'),store,api,mainMenu,orders:{failedNotifications:async()=>[]}}),true);
  assert.equal(edits[0][1],17);
  assert.match(edits[0][2],/No permanently failed/);
});

test('diagnostics does not expose underlying errors or secret values',async()=>{
  const sent=[];
  await handleOwnerSupport({ownerId:91,callback:cb('owner:diagnostics'),mainMenu,
    api:{answerCallback:async()=>{},sendMessage:async(...x)=>sent.push(x)},
    store:{pool:{query:async()=>{throw Error('do-not-include-me');}}}});
  assert.match(sent[0][1],/Database: Unavailable/);
  assert.match(sent[0][1],/Version: \d+\.\d+/);
  assert.doesNotMatch(sent[0][1],/do-not-include-me/);
});
