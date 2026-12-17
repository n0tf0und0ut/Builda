import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createPool, PostgresStore } from '../src/store/postgres.mjs';
import { dayAt } from '../builda-engine.mjs';
import { quotePrice } from '../builda-catalog.mjs';

const enabled = Boolean(process.env.TEST_DATABASE_URL);
test('PostgreSQL append, replay, idempotency, concurrent writes and encrypted restore', { skip: !enabled }, async () => {
  const pool = await createPool(process.env.TEST_DATABASE_URL);
  const secret = 'b'.repeat(64);
  const store = new PostgresStore(pool, secret);
  const owner = 'test-' + randomUUID();
  // The owner identifier is an internal test tenant, not a Telegram identity.
  try {
    await store.migrate();
    await store.append(owner, { kind: 'account', date: '2026-12-16', name: 'Business Cash', domain: 'business', amount: '1000.00' }, { requestKey: 'account-1' });
    const duplicate = await store.append(owner, { kind: 'expense', date: '2026-12-16', account: 'Business Cash', category: 'must-not-write', amount: '1.00' }, { requestKey: 'account-1' });
    assert.equal(duplicate.duplicate, true);

    const categoryId = randomUUID();
    const productId = randomUUID();
    await store.append(owner, { kind: 'categoryCreate', date: '2026-12-16', categoryId, name: 'Flower', fields: [] }, { requestKey: 'category-1' });
    await store.append(owner, { kind: 'product', date: '2026-12-16', productId, categoryId, name: 'Flower', attributes: {} }, { requestKey: 'product-1' });
    await store.append(owner, { kind: 'customer', date: '2026-12-16', customerId: 'customer-jordan', name: 'Jordan', contact: '555-0100', note: 'regular' }, { requestKey: 'customer-1' });
    const productSnapshot = { productId, name: 'Flower', categoryId, categoryName: 'Flower', attributes: {} };
    await store.append(owner, { kind: 'openingStock', date: '2026-12-16', product: 'Flower', productId, productSnapshot,
      quantity: '10', unit: 'g', enteredQuantity: '10', enteredUnit: 'g', amount: '100.00' }, { requestKey: 'stock-1' });
    const pricing = { unitPrices: { g: '20.00' }, quantityDiscounts: [] };
    await store.append(owner, { kind: 'productPricing', date: '2026-12-16', product: 'Flower', pricing }, { requestKey: 'pricing-1' });
    const quote = quotePrice(pricing, 'g', 2);
    await store.append(owner, { kind: 'sale', date: '2026-12-16', product: 'Flower', productId, productSnapshot,
      quantity: '2', unit: 'g', enteredQuantity: '2', enteredUnit: 'g',
      amount: quote.total, received: quote.total, pricingSnapshot: {
        unit: quote.unit, quantity: quote.quantity, unitPrice: quote.unitPrice,
        discountCents: quote.discountCents, discountPercent: quote.discountPercent, totalCents: quote.totalCents,
      }, method: 'pickup', account: 'Business Cash', customer: 'Jordan' }, { requestKey: 'sale-1' });

    const before = await store.state(owner, '2026-12-16');
    assert.equal(before.version, 7);
    assert.equal(before.state.products[0].weight, 8_000_000_000);
    assert.equal(before.state.products[0].cost, 8_000);
    assert.equal(before.state.batches[0].productSnapshot.categoryName, 'Flower');
    assert.equal(before.state.sales[0].productSnapshot.productId, productId);
    assert.equal(before.state.customers[0].sales, 1);
    assert.equal(before.state.customers[0].revenue, 4_000);

    const concurrent = await Promise.all([
      store.append(owner, { kind: 'inflow', date: '2026-12-16', account: 'Business Cash', amount: '1.00' }, { requestKey: 'concurrent-a' }),
      store.append(owner, { kind: 'inflow', date: '2026-12-16', account: 'Business Cash', amount: '2.00' }, { requestKey: 'concurrent-b' }),
    ]);
    assert.deepEqual(concurrent.map((x) => x.seq).sort((a,b) => a-b), [8, 9]);

    await assert.rejects(
      store.append(owner, { kind: 'sale', date: '2026-12-16', product: 'Flower', quantity: '999', unit: 'g',
        productId, productSnapshot, amount: '1.00', received: '1.00', method: 'pickup', account: 'Business Cash' },
        { requestKey: 'invalid-sale' }),
      /Sale exceeds recorded inventory/,
    );
    await assert.rejects(
      store.append(owner, { kind: 'sale', date: '2026-12-16', product: 'Flower', quantity: '1', unit: 'g',
        productId, productSnapshot, amount: '10.00', received: '9.99', method: 'pickup', account: 'Business Cash' },
        { requestKey: 'partial-sale' }),
      /fully settled/,
    );
    await assert.rejects(
      store.append(owner, { kind: 'refund', date: '2026-12-16', sale: 'sale-1', amount: '1.00', account: 'Business Cash' }, { requestKey: 'new-refund' }),
      /disabled/,
    );
    await assert.rejects(
      store.append(owner, { kind: 'returnStock', date: '2026-12-16', sale: 'sale-1', quantity: '1', unit: 'g' }, { requestKey: 'new-return' }),
      /disabled/,
    );
    await assert.rejects(
      store.append(owner, { kind: 'customer', date: '2026-12-16', name: 'Missing ID' }, { requestKey: 'customer-without-id' }),
      /immutable customer ID/,
    );
    await assert.rejects(
      store.append(owner, { kind: 'product', date: '2026-12-16', name: 'Uncategorized new product' }, { requestKey: 'uncategorized-product' }),
      /require a category and immutable product ID/,
    );
    await assert.rejects(
      store.append(owner, { kind: 'openingStock', date: '2026-12-16', product: 'Flower',
        quantity: '1', unit: 'g', amount: '1.00' }, { requestKey: 'stock-without-product-snapshot' }),
      /inventory transactions require an immutable product ID and matching classification snapshot/,
    );
    await assert.rejects(
      store.append(owner, { kind: 'correct', date: '2026-12-16', target: 'product-1',
        replacement: { kind: 'product', name: 'Correction bypass' }, reason: 'Missing catalog identity' },
        { requestKey: 'uncategorized-correction-product' }),
      /require a category and immutable product ID/,
    );
    await assert.rejects(
      store.append(owner, { kind: 'categoryCreate', date: '2026-12-16', categoryId: randomUUID(), name: 'Bad|Category', fields: [] }, { requestKey: 'invalid-category-name' }),
      /cannot contain pipes or line breaks/,
    );


    await assert.rejects(
      store.append(owner, { kind: 'rewardValueApproved', date: dayAt(Date.now()), amount: '5.00', note: 'Bypass attempt' }, { requestKey: 'unqualified-reward-value' }),
      /evidence-based financial ceiling|Run \/rewardreview/i,
    );
    const afterInvalid = await store.state(owner, '2026-12-16');
    assert.equal(afterInvalid.version, 9);

    const backup = await store.backup(owner);
    const client = await pool.connect();
    try {
      await client.query('DELETE FROM builda_events WHERE owner_id=$1', [owner]);
      await client.query('UPDATE builda_ledger_heads SET revision=0 WHERE owner_id=$1', [owner]);
    } finally {
      client.release();
    }
    const restored = await store.restore(owner, backup);
    assert.equal(restored.restored, 9);
    const afterRestore = await store.state(owner, '2026-12-16');
    assert.equal(afterRestore.state.summary.businessCash, 104300);
    assert.equal(afterRestore.state.products[0].weight, 8_000_000_000);
    assert.equal(afterRestore.state.products[0].pricing.unitPrices.g, '20.00');
    assert.equal(afterRestore.state.batches[0].productSnapshot.categoryId, categoryId);
    assert.equal(afterRestore.state.sales[0].productSnapshot.categoryName, 'Flower');
  } finally {
    await pool.query('DELETE FROM builda_ledger_heads WHERE owner_id=$1', [owner]).catch(() => {});
    await pool.end();
  }
});
