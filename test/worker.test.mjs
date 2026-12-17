import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import worker, { createWorkerServices, orderExpiryMinutes, notifyExpiredOrders } from '../src/worker.mjs';
import { WorkerPostgresStore } from '../src/store/worker-postgres.mjs';

test('Worker exposes a non-sensitive health endpoint', async () => {
  const response = await worker.fetch(new Request('https://builda.example/'), {});
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { service: 'Builda', status: 'ok' });
});

test('Worker rejects unknown paths and methods', async () => {
  const response = await worker.fetch(new Request('https://builda.example/nope'), {});
  assert.equal(response.status, 404);
  const method = await worker.fetch(new Request('https://builda.example/telegram'), {});
  assert.equal(method.status, 404);
});

test('Worker authenticates webhook before touching the database', async () => {
  const response = await worker.fetch(new Request('https://builda.example/telegram', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ update_id: 1 }),
  }), { TELEGRAM_WEBHOOK_SECRET: 'expected-secret' });
  assert.equal(response.status, 401);
});

test('Worker rejects unconfigured webhook and malformed updates', async () => {
  const unconfigured = await worker.fetch(new Request('https://builda.example/telegram', {
    method: 'POST', body: '{}',
  }), {});
  assert.equal(unconfigured.status, 503);

  const malformed = await worker.fetch(new Request('https://builda.example/telegram', {
    method: 'POST',
    headers: { 'X-Telegram-Bot-Api-Secret-Token': 'expected-secret' },
    body: '{',
  }), { TELEGRAM_WEBHOOK_SECRET: 'expected-secret' });
  assert.equal(malformed.status, 400);

  const invalid = await worker.fetch(new Request('https://builda.example/telegram', {
    method: 'POST',
    headers: { 'X-Telegram-Bot-Api-Secret-Token': 'expected-secret' },
    body: JSON.stringify({ update_id: 'not-an-integer' }),
  }), { TELEGRAM_WEBHOOK_SECRET: 'expected-secret' });
  assert.equal(invalid.status, 400);
});

test('Worker PostgreSQL migration matches the canonical production migration', async () => {
  const executed = [];
  const client = {
    query: async (sql) => { executed.push(sql); return { rows: [] }; },
    release: () => {},
  };
  const pool = { connect: async () => client, query: async (sql) => { executed.push(sql); return { rows: [] }; } };
  const store = new WorkerPostgresStore(pool, '0'.repeat(64));
  await store.migrate();
  const canonical = await readFile(new URL('../migrations/001_initial.sql', import.meta.url), 'utf8');
  const normalize = (sql) => sql.replace(/\s+/g, ' ').trim();
  assert.ok(executed.some((sql) => normalize(sql) === normalize(canonical)));
  assert.ok(executed.includes('BEGIN'));
  assert.ok(executed.includes('SELECT pg_advisory_xact_lock(746271, 1)'));
  assert.ok(executed.includes('COMMIT'));
});


test('Worker service bootstrap includes customer order storage and expiry configuration', async () => {
  const executed = [];
  const client = {
    query: async (sql) => { executed.push(sql); return { rows: [] }; },
    release: () => {},
  };
  const pool = { connect: async () => client, query: async (sql) => { executed.push(sql); return { rows: [] }; } };
  const { store, orders } = createWorkerServices(pool, '0'.repeat(64), 45);
  assert.equal(orders.store, store);
  assert.equal(orders.expiryMinutes, 45);
  await store.migrate();
  await orders.migrate();
  assert.ok(executed.some(sql => /CREATE TABLE IF NOT EXISTS builda_orders/.test(sql)));
  assert.ok(executed.some(sql => /CREATE TABLE IF NOT EXISTS builda_inventory_reservations/.test(sql)));
  assert.throws(() => createWorkerServices(pool, '0'.repeat(64), 4), /Order expiry must be 5–1440 minutes/);
});

test('Worker order expiry accepts default and valid values, rejects malformed values', () => {
  assert.equal(orderExpiryMinutes({}), 30);
  assert.equal(orderExpiryMinutes({ BUILDA_ORDER_EXPIRY_MINUTES: '45' }), 45);
  for (const value of ['4', '1441', '1.5', '30x', '-5', '']) {
    if (value === '') continue;
    assert.throws(() => orderExpiryMinutes({ BUILDA_ORDER_EXPIRY_MINUTES: value }), /BUILDA_ORDER_EXPIRY_MINUTES/);
  }
});

test('scheduled Worker expiry notifies each customer and the owner', async () => {
  const sent = [];
  const orders = { expire: async ownerId => {
    assert.equal(ownerId, '1001');
    return [{ id: 'order-1', customer_id: '2001' }, { id: 'order-2', customer_id: '2002' }];
  } };
  const api = { sendMessage: async (chatId, message) => sent.push([chatId, message]) };
  assert.equal(await notifyExpiredOrders(orders, api, '1001'), 2);
  assert.equal(sent.length, 3);
  assert.equal(sent[0][0], '2001');
  assert.match(sent[0][1], /order-1 expired/);
  assert.equal(sent[1][0], '2002');
  assert.equal(sent[2][0], '1001');
  assert.match(sent[2][1], /order-1/);
  assert.match(sent[2][1], /order-2/);
});

test('scheduled Worker expiry does not notify when no orders expire', async () => {
  const sent = [];
  const count = await notifyExpiredOrders({ expire: async () => [] }, { sendMessage: async (...args) => sent.push(args) }, '1001');
  assert.equal(count, 0);
  assert.equal(sent.length, 0);
});
