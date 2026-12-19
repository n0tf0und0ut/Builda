import test from 'node:test';
import assert from 'node:assert/strict';
import { handleCustomerOrderUpdate, handleOwnerOrderUpdate } from '../src/order-telegram.mjs';

function harness(catalog, callbackData) {
  const sent = [];
  const answers = [];
  const api = {
    answerCallback: async (...args) => answers.push(args),
    sendMessage: async (...args) => sent.push(args),
  };
  const orders = { catalog: async () => catalog };
  const update = {
    update_id: 9001,
    callback_query: {
      id: 'callback-1',
      data: callbackData,
      from: { id: 2001, first_name: 'Customer' },
      message: { chat: { id: 2001, type: 'private' }, message_id: 1 },
    },
  };
  return { api, orders, update, sent, answers };
}

test('customer catalog paginates categories beyond the first 30', async () => {
  const catalog = Array.from({ length: 31 }, (_, i) => ({
    id: 'product-' + i,
    name: 'Product ' + i,
    categoryId: 'category-' + String(i + 1).padStart(2, '0'),
    category: 'Category ' + String(i + 1).padStart(2, '0'),
    unit: 'g',
    price: '10.00',
  }));
  const h = harness(catalog, 'cshop:p:2');
  assert.equal(await handleCustomerOrderUpdate(h.update, { api: h.api, orders: h.orders, ownerId: '1001' }), true);
  const markup = h.sent[0][2];
  assert.equal(markup.inline_keyboard[0][0].text, 'Category 31');
  assert.equal(markup.inline_keyboard[0][0].callback_data, 'cshop:c:category-31:1:2');
  assert.deepEqual(markup.inline_keyboard[1], [{ text: 'Previous', callback_data: 'cshop:p:1' }]);
  assert.match(h.sent[0][1], /Page 2 of 2/);
});

test('customer product lists paginate beyond the first 30 and preserve category page navigation', async () => {
  const catalog = Array.from({ length: 31 }, (_, i) => ({
    id: 'product-' + String(i + 1).padStart(2, '0'),
    name: 'Product ' + String(i + 1).padStart(2, '0'),
    categoryId: 'category-01',
    category: 'Flower',
    unit: 'g',
    price: '10.00',
  }));
  const h = harness(catalog, 'cshop:c:category-01:2:2');
  assert.equal(await handleCustomerOrderUpdate(h.update, { api: h.api, orders: h.orders, ownerId: '1001' }), true);
  const markup = h.sent[0][2];
  assert.equal(markup.inline_keyboard[0][0].text, 'Product 31');
  assert.equal(markup.inline_keyboard[0][0].callback_data, 'cview:product-31:2:2');
  assert.deepEqual(markup.inline_keyboard[1], [{ text: 'Previous', callback_data: 'cshop:c:category-01:1:2' }]);
  assert.deepEqual(markup.inline_keyboard[2], [{ text: 'Back to categories', callback_data: 'cshop:p:2' }]);
  assert.match(h.sent[0][1], /Page 2 of 2/);
});

test('customer catalog rejects an invalid page without exposing a broken navigation state', async () => {
  const h = harness([], 'cshop:p:0');
  assert.equal(await handleCustomerOrderUpdate(h.update, { api: h.api, orders: h.orders, ownerId: '1001' }), true);
  assert.match(h.sent[0][1], /catalog page does not exist/i);
  assert.deepEqual(h.answers[0], ['callback-1']);
});

test('customer order history opens details instead of cancelling an order', async () => {
  const orderId = '11111111-1111-4111-8111-111111111111';
  const h = harness([], 'corder:' + orderId);
  let cancelled = false;
  h.orders.customerDetail = async (ownerId, id, customerId) => ({
    order: { id, customer_id: customerId, status: 'pending', payment_status: 'unpaid', total_cents: 2500 },
    lines: [{ product_name: 'Flower', quantity: '1', unit: 'eighth', line_total_cents: 2500 }],
  });
  h.orders.cancelCustomer = async () => { cancelled = true; };
  await handleCustomerOrderUpdate(h.update, { api: h.api, orders: h.orders, ownerId: '1001' });
  assert.match(h.sent[0][1], /Status: pending/);
  assert.match(h.sent[0][1], /Flower/);
  assert.equal(h.sent[0][2].inline_keyboard[0][0].text, 'Cancel this order');
  assert.equal(h.sent[0][2].inline_keyboard[0][0].callback_data, 'cocancelask:' + orderId);
  assert.equal(cancelled, false);
});

test('customer cancellation requires an explicit confirmation callback', async () => {
  const orderId = '22222222-2222-4222-8222-222222222222';
  const h = harness([], 'cocancelask:' + orderId);
  let cancelled = false;
  h.orders.cancelCustomer = async () => { cancelled = true; };
  await handleCustomerOrderUpdate(h.update, { api: h.api, orders: h.orders, ownerId: '1001' });
  const buttons = h.sent[0][2].inline_keyboard;
  assert.equal(buttons[0][0].text, 'Confirm cancellation');
  assert.equal(buttons[0][0].callback_data, 'cocancel:' + orderId);
  assert.equal(buttons[1][0].text, 'Keep order');
  assert.equal(cancelled, false);
});

test('confirmed customer cancellation releases the order through the service', async () => {
  const orderId = '33333333-3333-4333-8333-333333333333';
  const h = harness([], 'cocancel:' + orderId);
  const calls = [];
  h.orders.cancelCustomer = async (...args) => { calls.push(args); return { duplicate: false }; };
  await handleCustomerOrderUpdate(h.update, { api: h.api, orders: h.orders, ownerId: '1001' });
  assert.deepEqual(calls, [['1001', orderId, '2001', '9001']]);
  assert.match(h.sent[0][1], /cancelled/i);
});

test('/myorders lists orders as inspection links, never cancellation actions', async () => {
  const sent = [];
  const api = { sendMessage: async (...args) => sent.push(args) };
  const orders = { list: async () => [{
    id: '44444444-4444-4444-8444-444444444444',
    status: 'pending',
    total_cents: 2500,
  }] };
  const update = {
    update_id: 9002,
    message: {
      text: '/myorders',
      from: { id: 2001, first_name: 'Customer' },
      chat: { id: 2001, type: 'private' },
    },
  };
  await handleCustomerOrderUpdate(update, { api, orders, ownerId: '1001' });
  const button = sent[0][2].inline_keyboard[0][0];
  assert.equal(button.callback_data, 'corder:44444444-4444-4444-8444-444444444444');
  assert.equal(button.callback_data.startsWith('cocancel:'), false);
});

test('product details return to the exact catalog page the customer came from', async () => {
  const h = harness([{
    id: 'product-31',
    name: 'Product 31',
    categoryId: 'category-01',
    category: 'Flower',
    unit: 'g',
    price: '10.00',
  }], 'cview:product-31:2:2');
  await handleCustomerOrderUpdate(h.update, { api: h.api, orders: h.orders, ownerId: '1001' });
  const buttons = h.sent[0][2].inline_keyboard;
  assert.equal(buttons[0][0].callback_data, 'cadd:product-31:g');
  assert.equal(buttons[1][0].callback_data, 'cshop:c:category-01:2:2');
});

test('customer cart displays quantity discounts and the correctly quoted total', async () => {
  const h = harness([{
    id: 'product-flower',
    name: 'Flower',
    categoryId: 'category-01',
    category: 'Flower',
    unit: 'eighth',
    price: '10.00',
    pricing: {
      unitPrices: { eighth: '10.00' },
      quantityDiscounts: [{ unit: 'eighth', minQuantity: 2, percent: 10 }],
    },
  }], 'ccart');
  h.orders.cart = async () => [{ product_id: 'product-flower', quantity: '2', unit: 'eighth' }];
  await handleCustomerOrderUpdate(h.update, { api: h.api, orders: h.orders, ownerId: '1001' });
  assert.match(h.sent[0][1], /Flower — 2 eighth — \$18\.00 \(10% quantity discount\)/);
  assert.match(h.sent[0][1], /Estimated total: \$18\.00/);
  assert.match(h.sent[0][1], /revalidated at checkout/);
});

test('duplicate checkout callbacks do not send a second owner notification', async () => {
  const h = harness([], 'ccheckout:' + 'A'.repeat(43));
  const orderId = '55555555-5555-4555-8555-555555555555';
  const recipients = [];
  h.api.sendMessage = async (chatId, message) => {
    recipients.push({ chatId, message });
  };
  h.orders.expiryMinutes = 30;
  h.orders.submit = async () => ({ id: orderId, duplicate: true, totalCents: 2500 });
  await handleCustomerOrderUpdate(h.update, { api: h.api, orders: h.orders, ownerId: '1001' });
  assert.deepEqual(recipients.map(x => x.chatId), [2001]);
  assert.match(recipients[0].message, /already submitted/);
});

test('duplicate customer cancellation callbacks do not repeat notifications', async () => {
  const orderId = '66666666-6666-4666-8666-666666666666';
  const h = harness([], 'cocancel:' + orderId);
  const recipients = [];
  h.api.sendMessage = async (chatId, message) => {
    recipients.push({ chatId, message });
  };
  h.orders.cancelCustomer = async () => ({ duplicate: true });
  await handleCustomerOrderUpdate(h.update, { api: h.api, orders: h.orders, ownerId: '1001' });
  assert.deepEqual(recipients, []);
  assert.equal(h.answers[0][1], 'Already cancelled.');
});


test('/cancelorder text command requires confirmation before releasing inventory', async () => {
  const sent = [];
  const api = { sendMessage: async (...args) => sent.push(args) };
  let cancelled = false;
  const orders = { cancelCustomer: async () => { cancelled = true; } };
  const update = {
    update_id: 9003,
    message: {
      text: '/cancelorder 77777777-7777-4777-8777-777777777777',
      from: { id: 2001, first_name: 'Customer' },
      chat: { id: 2001, type: 'private' },
    },
  };
  await handleCustomerOrderUpdate(update, { api, orders, ownerId: '1001' });
  assert.equal(cancelled, false);
  assert.match(sent[0][1], /Confirm cancellation/);
  assert.equal(sent[0][2].inline_keyboard[0][0].callback_data, 'cocancel:77777777-7777-4777-8777-777777777777');
  assert.equal(sent[0][2].inline_keyboard[1][0].callback_data, 'corder:77777777-7777-4777-8777-777777777777');
});

test('changed order quote presents current cost and another confirmation', async () => {
  const h = harness([{id:'x',name:'Catalog item',unit:'unit',pricing:{unitPrices:{unit:'22.00'},quantityDiscounts:[]}}], 'ccheckout:'+'A'.repeat(43));
  h.orders.cart = async () => [{product_id:'x',quantity:'1',unit:'unit'}];
  h.orders.submit = async (...args) => {
    assert.equal(args[4],'A'.repeat(43));
    return {needsReview:true};
  };
  await handleCustomerOrderUpdate(h.update,{api:h.api,orders:h.orders,ownerId:'1001'});
  assert.match(h.answers[0][1],/changed/);
  assert.equal(h.sent.length,1);
  const button=h.sent[0][2].inline_keyboard.flat().find(b=>b.text==='Confirm order · $22.00');
  assert.match(button.callback_data,/^ccheckout:[A-Za-z0-9_-]{43}$/);
  assert.notEqual(button.callback_data,h.update.callback_query.data);
});

test('owner settlement resumes with named account, verified split and confirmation',async()=>{
  const owner=1001, orderId='11111111-1111-4111-8111-111111111111';
  const h=harness([],'');
  const draft={token:'22222222-2222-4222-8222-222222222222',
    selection:{total:3000,accounts:['Bank account'],credits:[{type:'goodwill',amount:1000,id:'internal-credit-id'}]}};
  let confirmed=0;
  const orders={openSettlement:async()=>draft,changeSettlement:async(_owner,_token,step,index)=>{
    const s=draft.selection;
    if(step==='a')s.account=s.accounts[index];
    if(step==='m')s.method='pickup';
    if(step==='c'){if(index){s.selectedCredit=s.credits[index-1];s.amountDigits='';}else s.credit=null;}
    if(step==='f')s.credit=s.selectedCredit;
    return draft;
  },confirmSettlement:async()=>{confirmed++;return {orderId}},detail:async()=>({order:{customer_id:2001}})};
  const tap=async(data)=>handleOwnerOrderUpdate({callback_query:{id:'cb',data,from:{id:owner},message:{chat:{type:'private',id:owner}}}},{api:h.api,orders,ownerId:String(owner)});
  const button=text=>h.sent.at(-1)[2].inline_keyboard.flat().find(b=>b.text===text).callback_data;
  await tap('of:'+orderId);
  await tap(button('Bank account'));await tap(button('Pickup'));await tap(button('Credit 1 · goodwill · $10.00'));
  assert.ok(button('0'));await tap(button('Use full available · $10.00'));
  await tap('of:'+orderId); // Opening the order again loads the same durable draft through the handler.
  assert.match(h.sent.at(-1)[1],/Total: \$30\.00[\s\S]*Bank account[\s\S]*Customer credit: \$10\.00[\s\S]*Cash received: \$20\.00/);
  assert.doesNotMatch(JSON.stringify(h.sent),/internal-credit-id/);
  assert.equal(confirmed,0);
  await tap(button('Confirm full settlement'));assert.equal(confirmed,1);
  assert.match(h.sent.at(-1)[1],/Order fulfilled/);
});

test('no-credit settlement confirms exactly the full amount in the named account',async()=>{
  const h=harness([],'');
  const owner='1001', order='11111111-1111-4111-8111-111111111111';
  const draft={token:'22222222-2222-4222-8222-222222222222',
    selection:{total:3000,accounts:['Bank account'],credits:[],account:'Bank account',method:'delivery'}};
  const orders={openSettlement:async()=>draft,changeSettlement:async()=>{draft.selection.credit=null;return draft;}};
  const tap=data=>handleOwnerOrderUpdate({callback_query:{id:'cb',data,from:{id:owner},message:{chat:{type:'private',id:owner}}}},{api:h.api,orders,ownerId:owner});
  await tap('of:'+order);
  await tap(h.sent.at(-1)[2].inline_keyboard.flat().find(b=>b.text==='No credit').callback_data);
  assert.match(h.sent.at(-1)[1],/Business account: Bank account[\s\S]*Method: delivery[\s\S]*Cash received: \$30\.00/);
});
