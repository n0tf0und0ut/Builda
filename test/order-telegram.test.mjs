import test from 'node:test';
import assert from 'node:assert/strict';
import { handleCustomerOrderUpdate } from '../src/order-telegram.mjs';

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
  assert.equal(markup.inline_keyboard[0][0].callback_data, 'cview:product-31');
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
