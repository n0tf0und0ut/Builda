import test from 'node:test';
import assert from 'node:assert/strict';
import { handleCustomerOrderUpdate, handleOwnerOrderUpdate } from '../src/order-telegram.mjs';

const orderId='11111111-1111-4111-8111-111111111111';
function harness({owner=true,orders={}}={}){
  const sent=[];
  const api={answerCallback:async()=>{},sendMessage:async(_chat,text,keyboard)=>sent.push({text,buttons:keyboard.inline_keyboard.flat()})};
  const id=owner?1001:2001;
  const tap=data=>(owner?handleOwnerOrderUpdate:handleCustomerOrderUpdate)(
    {update_id:1,callback_query:{id:'cb',from:{id},message:{chat:{id,type:'private'}},data}},
    {api,orders,ownerId:'1001'});
  return {sent,tap};
}

test('owner decline opens a reversible review before transitioning an order',async()=>{
  const calls=[];
  const h=harness({orders:{
    detail:async()=>({order:{status:'pending',customer_name:'Jamie',payment_status:'unpaid',total_cents:1700},lines:[]}),
    transition:async(...args)=>{calls.push(args);return {duplicate:false};},expire:async()=>{},list:async()=>[],
  }});
  await h.tap('o:'+orderId);
  assert.match(h.sent.at(-1).text,/Awaiting review · \$17\.00/);
  assert.doesNotMatch(h.sent.at(-1).text,new RegExp(orderId));
  await h.tap(h.sent.at(-1).buttons.find(x=>x.text==='Decline order').callback_data);
  assert.equal(calls.length,0);
  await h.tap('oa:'+orderId+':declined'); // A legacy dashboard is also review-only.
  assert.equal(calls.length,0);
  assert.match(h.sent.at(-1).text,/Reserved stock will be released/);
  assert.match(h.sent.at(-1).text,/Jamie · Awaiting review · \$17.00/);
  const confirmation=h.sent.at(-1).buttons.find(x=>x.text==='Confirm decline').callback_data;
  assert.ok(Buffer.byteLength(confirmation)<=64);
  await h.tap(confirmation);
  assert.equal(calls[0][2],'declined');
  assert.deepEqual(calls[0][4],{expectedStatus:'pending'});
  assert.deepEqual(h.sent.at(-1).buttons.at(-1),{text:'Home',callback_data:'menu'});
});

test('customer history paginates and order details show at most 12 lines per page',async()=>{
  const calls=[];
  const orders={list:async(...args)=>{calls.push(args);return args[2].after?[]:Array.from({length:31},()=>({id:orderId,status:'completed',total_cents:900}));},
    customerDetail:async()=>({order:{status:'completed',payment_status:'paid',total_cents:1300},lines:Array.from({length:13},(_,i)=>({product_name:'Item '+(i+1),quantity:1,unit:'unit',line_total_cents:100}))})};
  const h=harness({owner:false,orders});
  await h.tap('cmyorders');
  await h.tap(h.sent.at(-1).buttons.find(x=>x.text==='Next orders').callback_data);
  assert.equal(calls[1][2].after,orderId);
  await h.tap('corder:'+orderId);
  assert.doesNotMatch(h.sent.at(-1).text,/Item 13/);
  await h.tap(h.sent.at(-1).buttons.find(x=>x.text==='Next items').callback_data);
  assert.match(h.sent.at(-1).text,/Items · 2 of 2[\s\S]*Item 13/);
  assert.ok(h.sent.at(-1).buttons.some(x=>x.callback_data==='chome'));
});

test('missing customer product returns actionable navigation and never exposes identifiers',async()=>{
  const h=harness({owner:false,orders:{catalog:async()=>[]}});
  await h.tap('cview:'+orderId+':1:1');
  assert.deepEqual(h.sent.at(-1).buttons.map(x=>x.callback_data),['cshop','ccart','cmyorders']);
  assert.doesNotMatch(h.sent.at(-1).text,new RegExp(orderId));
});


test('cart pages bound visible items without changing the full checkout total or quote',async()=>{
  const ids=Array.from({length:13},(_,i)=>'11111111-1111-4111-8111-'+String(i).padStart(12,'0'));
  const h=harness({owner:false,orders:{
    cart:async()=>ids.map(product_id=>({product_id,unit:'unit',quantity:'1'})),
    catalog:async()=>ids.map((id,i)=>({id,name:'Item '+String(i+1).padStart(2,'0'),unit:'unit',pricing:{unitPrices:{unit:'1.00'},quantityDiscounts:[]}})),
  }});
  await h.tap('ccart');
  assert.match(h.sent.at(-1).text,/Items · 1 of 2/);
  assert.doesNotMatch(h.sent.at(-1).text,/Item 09/);
  assert.match(h.sent.at(-1).text,/Estimated total: \$13.00/);
  const token=h.sent.at(-1).buttons.find(b=>b.text.startsWith('Confirm order')).callback_data;
  await h.tap('ccart:2');
  assert.match(h.sent.at(-1).text,/Items · 2 of 2/);
  assert.doesNotMatch(h.sent.at(-1).text,/Item 01/);
  assert.equal(h.sent.at(-1).buttons.find(b=>b.text.startsWith('Confirm order')).callback_data,token);
});
