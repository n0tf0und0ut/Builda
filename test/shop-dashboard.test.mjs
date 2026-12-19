import assert from 'node:assert/strict';
import test from 'node:test';
import { handleCustomerOrderUpdate } from '../src/order-telegram.mjs';

function fixture(){
  const state=new Map(), messages=[], edits=[], answers=[];
  const store={
    async ownerDashboard(key){return state.get(key)??{messageId:null,pending:false};},
    async claimDashboard(key,expected,ticket){
      const row=await this.ownerDashboard(key);
      if(row.pending||row.messageId!==expected)return false;
      state.set(key,{...row,pending:true,ticket});return true;
    },
    async finishDashboard(key,ticket,id){
      const row=state.get(key);
      if(row?.ticket!==ticket)return false;
      state.set(key,{messageId:id,pending:false});return true;
    },
    async adoptDashboard(){throw Error('Never adopt historic shop messages or receipts.');},
  };
  const api={
    async sendMessage(chatId,text,keys){const id=100+messages.length;messages.push({id,chatId,text,keys});return {message_id:id};},
    async editMessage(chatId,id,text,keys){edits.push({chatId,id,text,keys});},
    async answerCallback(id,text){answers.push({id,text});},
    async deleteMessage(){throw Error('No customer messages should be deleted.');},
  };
  const orders={store,expiryMinutes:30,list:async()=>[],cart:async()=>[],catalog:async()=>[]};
  const open=(id,ownerId='1001')=>handleCustomerOrderUpdate({message:{text:'/start',from:{id},chat:{id,type:'private'}}},{api,orders,ownerId});
  const tap=(id,source,data,ownerId='1001')=>handleCustomerOrderUpdate({callback_query:{id:'cb',data,from:{id},message:{message_id:source,chat:{id,type:'private'}}}},{api,orders,ownerId});
  return {state,messages,edits,answers,api,orders,open,tap};
}
test('repeat shop visits, Cart, My orders and a receipt link edit one canonical message',async()=>{
  const h=fixture();
  await h.open(2001);
  const canonical=h.messages[0].id;
  await h.tap(2001,canonical,'ccart');
  assert.match(h.edits.at(-1).text,/cart is empty/i);
  await h.tap(2001,4000,'cmyorders');
  assert.match(h.edits.at(-1).text,/No orders yet/);
  await h.open(2001);
  assert.equal(h.messages.length,1);
  assert.ok(h.edits.every(edit=>edit.id===canonical&&edit.chatId===2001));
});
test('customer receipt survives subsequent checkout navigation and stale writes are declined',async()=>{
  const h=fixture();
  let submits=0;h.orders.submit=async()=>{submits++;return {totalCents:1234};};
  await h.open(2001);
  const canonical=h.messages[0].id;
  const data='ccheckout:'+'A'.repeat(43);
  await h.tap(2001,4567,data);
  assert.equal(submits,0);
  await h.tap(2001,canonical,data);
  assert.equal(submits,1);
  assert.match(h.messages[1].text,/Order submitted/);
  await h.tap(2001,h.messages[1].id,'cmyorders');
  assert.ok(h.edits.every(edit=>edit.id===canonical));
});
test('dashboard store keys isolate users and business owners and recover only scoped ticket',async()=>{
  const h=fixture();
  await h.open(2001);
  await h.open(2002);
  await h.open(2001,'1002');
  assert.equal(h.state.size,3);
  assert.ok([...h.state.keys()].every(key=>key.startsWith('shop:')));
  // A receipt is edit-ineligible even if its message ID belongs to a different customer.
  await h.tap(2002,h.messages[0].id,'cshop');
  assert.equal(h.edits.at(-1).id,h.messages[1].id);
  assert.equal(h.edits.at(-1).chatId,2002);
});

test('ambiguous delivery is recovered only from the correctly scoped shop ticket',async()=>{
  const h=fixture();
  // Simulate Telegram delivering one screen but losing the HTTP response.
  const send=h.api.sendMessage;
  h.api.sendMessage=async(...args)=>{await send(...args);throw Error('disconnected');};
  await h.open(2001);
  const delivered=h.messages[0];
  const ticket=delivered.keys.inline_keyboard[0][0].callback_data;
  assert.match(ticket,/^shop-dashboard-resume:/);
  await h.tap(2002,delivered.id,ticket);
  assert.equal(h.edits.length,0);
  await h.tap(2001,delivered.id,ticket,'1002');
  assert.equal(h.edits.length,0);
  await h.tap(2001,delivered.id,ticket);
  assert.equal(h.edits.length,1);
  assert.equal(h.edits[0].id,delivered.id);
  assert.equal(h.edits[0].chatId,2001);
  assert.match(h.edits[0].text,/^Shop/);
});

test('unavailable and unquotable cart items can be removed but not incremented',async()=>{
  const h=fixture();
  h.orders.cart=async()=>['gone','bad','valid'].map(product_id=>({product_id,quantity:'1',unit:'unit'}));
  h.orders.catalog=async()=>[
    {id:'bad',unit:'unit',name:'No price',pricing:{unitPrices:{}}},
    {id:'valid',unit:'unit',name:'Available',pricing:{unitPrices:{unit:'12.00'}}},
  ];
  await h.open(2001);
  await h.tap(2001,h.messages[0].id,'ccart');
  const routes=h.edits.at(-1).keys.inline_keyboard.flat().map(button=>button.callback_data);
  assert.deepEqual(routes.filter(route=>route.startsWith('cinc:')),['cinc:valid:unit']);
  assert.deepEqual(routes.filter(route=>route.startsWith('cremove:')),['cremove:gone','cremove:bad','cremove:valid']);
  assert.ok(!routes.some(route=>route.startsWith('ccheckout:')));
});
test('explicit shop recovery replaces only that customer dashboard and keeps receipts separate',async()=>{
  const h=fixture(), retired=[];
  h.api.deleteMessage=async (chatId,id)=>retired.push({chatId,id});
  await h.open(2001);
  const old=h.messages[0].id, receipt=(await h.api.sendMessage(2001,'Order submitted.',{})).message_id;
  await h.open(2002);
  const other=h.messages.at(-1).id;
  const incoming={text:'/recover',message_id:777,from:{id:2001},chat:{id:2001,type:'private'}};
  await handleCustomerOrderUpdate({message:incoming},{api:h.api,orders:h.orders,ownerId:'1001'});
  const replacement=h.messages.at(-1).id;
  assert.notEqual(replacement,old);
  assert.deepEqual(retired,[{chatId:2001,id:old}]);
  assert.ok(!retired.some(entry=>[other,777,receipt].includes(entry.id)));
  let adds=0;
  h.orders.catalog=async()=>[{id:'catalog',unit:'unit',name:'Catalog item'}];
  h.orders.add=async()=>{adds++;};
  await h.tap(2001,old,'cadd:catalog:unit');
  assert.equal(adds,0);
  await h.tap(2001,receipt,'cmyorders');
  assert.equal(h.edits.at(-1).id,replacement);
  await h.tap(2002,other,'ccart');
  assert.equal(h.edits.at(-1).id,other);
});
