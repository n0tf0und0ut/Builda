import test from 'node:test';
import assert from 'node:assert/strict';
import { replay } from '../builda-engine.mjs';
import { rewardReview } from '../builda-loyalty.mjs';

const date = '2026-12-16';
const base = () => [
  { seq: 1, id: 'cash', event: { kind: 'account', date, name: 'Cash', domain: 'business', amount: '1000.00' } },
  { seq: 2, id: 'product', event: { kind: 'product', date, name: 'Flower' } },
  { seq: 3, id: 'stock', event: { kind: 'openingStock', date, product: 'Flower', quantity: '1000', unit: 'g', amount: '1000.00' } },
  { seq: 4, id: 'customer', event: { kind: 'customer', date, customerId: 'customer-1', name: 'Jordan' } },
];
function append(rows, kind, fields, id) {
  rows.push({ seq: rows.length + 1, id: id ?? 'event-' + (rows.length + 1), event: { kind, date, ...fields } });
  return rows.at(-1).id;
}
function sale(rows, id, amount, options = {}) {
  return append(rows, 'sale', {
    product: 'Flower', quantity: '1', unit: 'g', amount, received: options.received ?? amount,
    settled: true, method: 'pickup', account: 'Cash', customer: 'Jordan', customerId: 'customer-1',
    orderId: options.orderId ?? id, closeOrder: options.closeOrder ?? true,
    ...(options.creditId ? { creditId: options.creditId, creditApplied: options.creditApplied } : {}),
  }, id);
}
function assertBalanced(state) {
  for (const entry of state.journal) {
    for (const domain of ['business', 'personal']) {
      const lines = entry.lines.filter((line) => line.domain === domain);
      assert.equal(lines.reduce((v, line) => v + line.debit - line.credit, 0), 0, entry.kind + ' ' + domain);
    }
  }
}

test('loyalty stamps use the inclusive $100 order threshold and award once per closed order', () => {
  const rows = base();
  sale(rows, 'under', '99.99');
  sale(rows, 'exact', '100.00');
  sale(rows, 'over', '100.01');
  const state = replay(rows, date);
  const customer = state.customers[0];
  assert.equal(customer.stamps, 2);
  assert.equal(customer.rewardsEarned, 0);
  assert.equal(state.loyaltyOrders.length, 3);
});

test('ten stamps earn one permanent entitlement and stamps roll over at eleven and twenty', () => {
  for (const [count, stamps, rewards] of [[10, 0, 1], [11, 1, 1], [20, 0, 2]]) {
    const rows = base();
    for (let i = 1; i <= count; i++) sale(rows, 'sale-' + i, '100.00');
    const state = replay(rows, date);
    assert.equal(state.customers[0].stamps, stamps);
    assert.equal(state.customers[0].rewardsEarned, rewards);
    assert.equal(state.loyaltyEntitlements.length, rewards);
    assert.ok(state.loyaltyEntitlements.every((x) => x.status === 'unissued' && x.value === null));
    assert.equal(state.summary.customerCreditLiability, 0);
  }
});

test('multi-line orders aggregate before earning one stamp and cannot be closed twice', () => {
  const rows = base();
  sale(rows, 'line-1', '50.00', { orderId: 'multi', closeOrder: false });
  sale(rows, 'line-2', '50.00', { orderId: 'multi', closeOrder: false });
  append(rows, 'orderClose', { orderId: 'multi' }, 'close-multi');
  const state = replay(rows, date);
  assert.equal(state.customers[0].stamps, 1);
  assert.equal(state.loyaltyOrders[0].amount, 10000);
  assert.throws(() => replay([...rows, { seq: rows.length + 1, id: 'close-again', event: { kind: 'orderClose', date, orderId: 'multi' } }], date), /already closed/);
});

test('goodwill credit creates a liability, is applied to a fully settled sale, and cannot be over-applied', () => {
  const rows = base();
  append(rows, 'creditIssue', { customer: 'Jordan', customerId: 'customer-1', creditType: 'goodwill', amount: '20.00', reason: 'Service recovery' }, 'goodwill');
  sale(rows, 'redeem', '100.00', { received: '80.00', creditId: 'goodwill', creditApplied: '20.00' });
  const state = replay(rows, date);
  assert.equal(state.summary.customerCreditLiability, 0);
  assert.equal(state.customers[0].creditBalance, 0);
  assert.equal(state.customerCredits[0].remaining, 0);
  assert.equal(state.monthly[0].expenses, 2000);
  assertBalanced(state);

  const over = base();
  append(over, 'creditIssue', { customer: 'Jordan', customerId: 'customer-1', creditType: 'goodwill', amount: '20.00', reason: 'Goodwill' }, 'goodwill');
  sale(over, 'redeem', '100.00', { received: '79.99', creditId: 'goodwill', creditApplied: '20.01' });
  assert.throws(() => replay(over, date), /available balance/);
});

test('sale-related credits are capped cumulatively at original sale value', () => {
  const rows = base();
  const source = sale(rows, 'source-sale', '100.00');
  append(rows, 'creditIssue', { customer: 'Jordan', customerId: 'customer-1', creditType: 'sale', amount: '60.00', reason: 'Price adjustment', sourceSale: source }, 'credit-a');
  append(rows, 'creditIssue', { customer: 'Jordan', customerId: 'customer-1', creditType: 'sale', amount: '40.00', reason: 'Final adjustment', sourceSale: source }, 'credit-b');
  const state = replay(rows, date);
  assert.equal(state.summary.customerCreditLiability, 10000);
  assert.equal(state.customers[0].revenue, 0);
  assertBalanced(state);
  const over = [...rows, { seq: rows.length + 1, id: 'credit-c', event: { kind: 'creditIssue', date, customer: 'Jordan', customerId: 'customer-1', creditType: 'sale', amount: '0.01', reason: 'Over cap', sourceSale: source } }];
  assert.throws(() => replay(over, date), /cannot exceed the original sale value/);
});

test('unpriced earned rewards are disclosed, then accrued exactly once when value is approved', () => {
  const rows = base();
  for (let i = 1; i <= 10; i++) sale(rows, 'sale-' + i, '100.00');
  let state = replay(rows, date);
  assert.equal(state.loyaltyEntitlements.length, 1);
  assert.equal(state.loyaltyEntitlements[0].accrued, false);
  assert.equal(state.summary.customerCreditLiability, 0);
  append(rows, 'rewardValueApproved', { amount: '5.00', note: 'Approved after economic review' }, 'reward-value');
  state = replay(rows, date);
  assert.equal(state.rewardValue, 500);
  assert.equal(state.summary.customerCreditLiability, 0);
  assert.equal(state.summary.loyaltyRewardPayable, 500);
  assert.equal(state.monthly[0].expenses, 500);
  assert.equal(state.loyaltyEntitlements[0].accrued, true);
  assertBalanced(state);
  assert.throws(() => replay([...rows, { seq: rows.length + 1, id: 'change-value', event: { kind: 'rewardValueApproved', date, amount: '6.00', note: 'Attempt to change' } }], date), /cannot be changed/);
});

test('reward issuance reclassifies no liability and redemption releases the liability', () => {
  const rows = base();
  for (let i = 1; i <= 10; i++) sale(rows, 'sale-' + i, '100.00');
  append(rows, 'rewardValueApproved', { amount: '5.00', note: 'Approved after review' }, 'reward-value');
  const entitlement = 'sale-10:reward';
  append(rows, 'rewardIssue', { entitlement, customer: 'Jordan', customerId: 'customer-1', amount: '5.00', earnedDate: date }, 'reward-credit');
  let state = replay(rows, date);
  assert.equal(state.summary.customerCreditLiability, 500);
  assert.equal(state.summary.loyaltyRewardPayable, 0);
  assert.equal(state.customers[0].creditBalance, 500);
  assert.equal(state.customerCredits[0].remaining, 500);
  sale(rows, 'redeem-reward', '100.00', { received: '95.00', creditId: 'reward-credit', creditApplied: '5.00' });
  state = replay(rows, date);
  assert.equal(state.summary.customerCreditLiability, 0);
  assert.equal(state.customers[0].creditBalance, 0);
  assertBalanced(state);
});

test('customer identity is stable across case and whitespace variants and rejects duplicate IDs', () => {
  const rows = base();
  const state = replay([...rows, { seq: rows.length + 1, id: 'sale', event: { kind: 'sale', date, product: 'Flower', quantity: '1', unit: 'g', amount: '10.00', received: '10.00', settled: true, method: 'pickup', account: 'Cash', customer: '  jordan  ', customerId: 'customer-1', orderId: 'single', closeOrder: true } }], date);
  assert.equal(state.customers.length, 1);
  assert.equal(state.customers[0].id, 'customer-1');
  const duplicate = [...rows, { seq: rows.length + 1, id: 'other-customer', event: { kind: 'customer', date, name: '  JORDAN ', customerId: 'customer-2' } }];
  assert.throws(() => replay(duplicate, date), /same normalized identity/);
});

test('reward review does not invent a value without verified sustainable income and qualifying history', () => {
  const state = replay(base(), date);
  const review = rewardReview(state, date);
  assert.equal(review.recommendedMaximum, null);
  assert.ok(review.missing.length > 0);
});

test('unused customer credit can only be reduced through a reasoned adjustment event', () => {
  const rows = base();
  append(rows, 'creditIssue', { customer: 'Jordan', customerId: 'customer-1', creditType: 'goodwill', amount: '20.00', reason: 'Service recovery' }, 'goodwill');
  append(rows, 'creditAdjustment', { creditId: 'goodwill', amount: '5.00', reason: 'Correct unused portion' }, 'adjustment');
  const state = replay(rows, date);
  assert.equal(state.summary.customerCreditLiability, 1500);
  assert.equal(state.customers[0].creditBalance, 1500);
  assert.equal(state.monthly[0].expenses, 1500);
  const adjustmentEntry = state.journal.find((entry) => entry.id === 'adjustment');
  assert.ok(adjustmentEntry.lines.some((line) => line.group === 'Expense' && line.name === 'Goodwill customer credit adjustment' && line.credit === 500));
  assertBalanced(state);
  const corrected = [...rows, { seq: rows.length + 1, id: 'illegal-void', event: { kind: 'correct', date, target: 'goodwill', replacement: null, reason: 'erase credit' } }];
  assert.throws(() => replay(corrected, date), /explicit, reasoned adjustment/);
});

test('unused reward credit adjustment returns it to pending reward payable without double-expensing', () => {
  const rows = base();
  for (let i = 1; i <= 10; i++) sale(rows, 'sale-' + i, '100.00');
  append(rows, 'rewardValueApproved', { amount: '5.00', note: 'Approved' }, 'reward-value');
  const entitlement = 'sale-10:reward';
  append(rows, 'rewardIssue', { entitlement, customer: 'Jordan', customerId: 'customer-1', amount: '5.00' }, 'reward-credit');
  append(rows, 'creditAdjustment', { creditId: 'reward-credit', amount: '5.00', reason: 'Return unredeemed reward to pending status' }, 'reward-cancel');
  const state = replay(rows, date);
  assert.equal(state.summary.customerCreditLiability, 0);
  assert.equal(state.summary.loyaltyRewardPayable, 500);
  assert.equal(state.customers[0].creditBalance, 0);
  assert.equal(state.loyaltyEntitlements[0].status, 'unissued');
  assert.equal(state.customers[0].rewardsIssued, 0);
  assert.equal(state.monthly[0].expenses, 500);
  assertBalanced(state);
});

test('correcting an order after reward redemption preserves the issued credit and creates an owner-review exception', () => {
  const rows = base();
  for (let i = 1; i <= 10; i++) sale(rows, 'sale-' + i, '100.00');
  append(rows, 'rewardValueApproved', { amount: '5.00', note: 'Approved' }, 'reward-value');
  const entitlement = 'sale-10:reward';
  append(rows, 'rewardIssue', { entitlement, customer: 'Jordan', customerId: 'customer-1', amount: '5.00', earnedDate: date }, 'reward-credit');
  sale(rows, 'redeem-reward', '100.00', { received: '95.00', creditId: 'reward-credit', creditApplied: '5.00' });
  rows.push({
    seq: rows.length + 1, id: 'correct-order',
    event: { kind: 'correct', date, target: 'sale-10', reason: 'Correct original order value',
      replacement: { kind: 'sale', date, product: 'Flower', quantity: '1', unit: 'g', amount: '99.99',
        received: '99.99', settled: true, method: 'pickup', account: 'Cash', customer: 'Jordan',
        customerId: 'customer-1', orderId: 'sale-10', closeOrder: true } },
  });
  let state = replay(rows, date);
  assert.equal(state.customers[0].creditBalance, 0);
  assert.equal(state.summary.customerCreditLiability, 0);
  assert.equal(state.loyaltyExceptions.length, 1);
  assert.equal(state.loyaltyExceptions[0].acknowledged, false);
  const preservedRewardEntry = state.journal.find((entry) => entry.id === 'reward-credit');
  assert.ok(preservedRewardEntry.lines.some((line) => line.group === 'Expense' && line.name === 'Loyalty rewards' && line.debit === 500));
  assertBalanced(state);
  append(rows, 'loyaltyAdjustment', { entitlement, reason: 'Reviewed; preserve redeemed reward as an owner-approved exception' }, 'exception-review');
  state = replay(rows, date);
  assert.equal(state.loyaltyExceptions[0].acknowledged, true);
  assert.equal(state.loyaltyExceptions[0].ownerReason, 'Reviewed; preserve redeemed reward as an owner-approved exception');
  assertBalanced(state);
});

test('a legacy partially paid sale cannot be closed as a qualifying loyalty order', () => {
  const rows = base();
  append(rows, 'sale', { product: 'Flower', quantity: '1', unit: 'g', amount: '100.00', received: '50.00',
    method: 'pickup', account: 'Cash', customer: 'Jordan', orderId: 'partial-order', closeOrder: false }, 'partial-sale');
  append(rows, 'orderClose', { orderId: 'partial-order' }, 'partial-close');
  assert.throws(() => replay(rows, date), /fully settled before it can be closed/);
});

test('sale corrections cannot reassign an immutable customer or order identity', () => {
  const rows = base();
  sale(rows, 'identity-sale', '100.00');
  const replacement = { kind: 'sale', date, product: 'Flower', quantity: '1', unit: 'g',
    amount: '100.00', received: '100.00', settled: true, method: 'pickup', account: 'Cash',
    customer: 'Jordan', customerId: 'customer-1', orderId: 'different-order', closeOrder: true };
  rows.push({ seq: rows.length + 1, id: 'identity-correction',
    event: { kind: 'correct', date, target: 'identity-sale', replacement, reason: 'Attempt to move order' } });
  assert.throws(() => replay(rows, date), /immutable order ID/);
  const customerRows = base();
  sale(customerRows, 'identity-sale', '100.00');
  customerRows.push({ seq: customerRows.length + 1, id: 'customer-correction',
    event: { kind: 'correct', date, target: 'identity-sale', reason: 'Attempt to reassign customer',
      replacement: { ...replacement, orderId: 'identity-sale', customerId: 'different-customer' } } });
  assert.throws(() => replay(customerRows, date), /immutable customer ID/);
});

test('reward ceiling uses observed margin, qualifying-order rate, reserves, liabilities and verified income', () => {
  const state = {
    rewardValue: null,
    loyaltyOrders: [
      { id: 'order-oct', customerId: 'customer-1', amount: 10000, closed: true, closedDate: '2026-10-15' },
      { id: 'order-nov', customerId: 'customer-1', amount: 10000, closed: true, closedDate: '2026-11-15' },
      { id: 'order-dec', customerId: 'customer-1', amount: 10000, closed: true, closedDate: '2026-12-15' },
    ],
    loyaltyStamps: ['order-oct', 'order-nov', 'order-dec'].map((orderId) => ({ orderId })),
    loyaltyEntitlements: [],
    loyaltyExceptions: [],
    customerCredits: [],
    creditAdjustments: [],
    sales: [
      { id: 'line-oct', orderId: 'order-oct', customerId: 'customer-1', product: 'Flower', quantity: 1000000000, revenue: 10000, cost: 5000, distributionCost: 0 },
      { id: 'line-nov', orderId: 'order-nov', customerId: 'customer-1', product: 'Flower', quantity: 1000000000, revenue: 10000, cost: 5000, distributionCost: 0 },
      { id: 'line-dec', orderId: 'order-dec', customerId: 'customer-1', product: 'Flower', quantity: 1000000000, revenue: 10000, cost: 5000, distributionCost: 0 },
    ],
    products: [{ name: 'Flower', weight: 2000000000, cost: 10000 }],
    customers: [{ id: 'customer-1', name: 'Jordan' }],
    summary: { sustainable: 300000, businessCash: 100000, customerCreditLiability: 0,
      loyaltyRewardPayable: 0, businessPayables: 0, businessDebt: 0 },
    settings: { businessReserve: 10000, monthlyTax: 0, monthlyWorkingCapital: 0 },
    verifiedMonths: ['2026-10', '2026-11', '2026-12'],
    monthly: [
      { month: '2026-10', netProfit: 280000 },
      { month: '2026-11', netProfit: 290000 },
      { month: '2026-12', netProfit: 300000 },
    ],
  };
  const review = rewardReview(state, date);
  assert.equal(review.observedGrossProfitP25, 5000);
  assert.equal(review.monthlyQualifyingOrders, 1);
  assert.equal(review.cashHeadroom, 90000);
  assert.equal(review.recommendedMaximum, 4999);
  assert.equal(review.averageGrossProfitPerQualifyingOrder, 5000);
  assert.equal(review.averageCogsPerQualifyingOrder, 5000);
  assert.equal(review.candidateMonthlyAccrual, 499.9);
  assert.equal(review.sustainableAfterReward, 299500.1);
  assert.equal(review.estimatedGrossProfitAfterRewardAtP25, 1);
  assert.equal(review.milestoneTiming[1].estimatedMonthsAtObservedTrend, 1);
  assert.equal(review.fairness.uniformStampTreatment, true);
  assert.equal(review.fairness.uniformRewardValue, true);
  assert.equal(review.redemptionProducts[0].product, 'Flower');
  assert.equal(review.redemptionProducts[0].currentStockGrams, 2);
  assert.equal(review.redemptionProducts[0].contributionPerGram, 5000);
  assert.equal(review.customerPatterns[0].customer, 'Jordan');
  const pending={...state,loyaltyEntitlements:[{status:'unissued',accrued:false}],
    summary:{...state.summary,sustainable:null,sustainableBeforeUnpricedLoyalty:300000,businessDebt:15000,
      liquidity:{readyExceptUnpricedLoyalty:true,remainingAfterKnownProtections:1000}}};
  const pendingReview=rewardReview(pending,date);
  assert.equal(pendingReview.cashHeadroom,1000);
  assert.equal(pendingReview.recommendedMaximum,769,'Prospective reward pricing covers the earned promise and projected accrual');
  assert.equal(rewardReview({...pending,summary:{...pending.summary,
    liquidity:{readyExceptUnpricedLoyalty:false,remainingAfterKnownProtections:1000}}},date).recommendedMaximum,null);

  assert.equal(review.customerPatterns[0].products[0].product, 'Flower');
});

test('sale lines cannot be merged into one order across different business dates', () => {
  const rows = base();
  sale(rows, 'day-one', '50.00', { orderId: 'cross-day', closeOrder: false });
  rows.push({ seq: rows.length + 1, id: 'day-two', event: { kind: 'sale', date: '2026-12-17',
    product: 'Flower', quantity: '1', unit: 'g', amount: '50.00', received: '50.00',
    settled: true, method: 'pickup', account: 'Cash', customer: 'Jordan', customerId: 'customer-1',
    orderId: 'cross-day', closeOrder: true } });
  assert.throws(() => replay(rows, '2026-12-17'), /same business date/);
});

test('sale-credit adjustment reverses unused contra-revenue but never reopens the original issuance cap', () => {
  const rows = base();
  sale(rows, 'source-sale', '100.00');
  append(rows, 'creditIssue', { customer: 'Jordan', customerId: 'customer-1', creditType: 'sale',
    amount: '60.00', reason: 'Price adjustment', sourceSale: 'source-sale' }, 'sale-credit-60');
  append(rows, 'creditAdjustment', { creditId: 'sale-credit-60', amount: '10.00', reason: 'Cancel unused balance' }, 'sale-credit-adjust');
  append(rows, 'creditIssue', { customer: 'Jordan', customerId: 'customer-1', creditType: 'sale',
    amount: '40.00', reason: 'Remaining sale allowance', sourceSale: 'source-sale' }, 'sale-credit-40');
  const state = replay(rows, date);
  assert.equal(state.summary.customerCreditLiability, 9000);
  assert.equal(state.customers[0].creditBalance, 9000);
  assert.equal(state.monthly[0].revenue, 1000);
  assertBalanced(state);
  const overCap = [...rows, { seq: rows.length + 1, id: 'sale-credit-over-cap',
    event: { kind: 'creditIssue', date, customer: 'Jordan', customerId: 'customer-1', creditType: 'sale',
      amount: '0.01', reason: 'Over cap', sourceSale: 'source-sale' } }];
  assert.throws(() => replay(overCap, date), /Cumulative sale-related credit cannot exceed the original sale value/);
});
