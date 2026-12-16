// Capture only subledger balances a record can touch. Amounts are signed debit cents.
export function beginEntry(event, id, books, month) {
  const { accounts, products, debts, receivables, payables, assets, sales } = books;
  const e = event;
  const watches = new Map();
  function watch(group, map, key, field, sign, defaultDomain) {
    if (typeof key !== 'string' || !key.trim()) return;
    key = key.trim();
    const identity = JSON.stringify([group, key]);
    if (watches.has(identity)) return;
    const read = () => (map.get(key)?.[field] ?? 0) * sign;
    watches.set(identity, {
      group,
      name: key,
      read,
      before: read(),
      domain: () => map.get(key)?.domain ?? defaultDomain,
    });
  }
  for (const key of [e.account, e.to, e.expenseAccount, e.kind === 'account' && e.name]) {
    watch('Cash', accounts, key, 'balance', 1);
  }
  const sale = sales.get(e.sale);
  const credit = books.credits.get(e.creditId);
  watch('Inventory', products, e.product ?? sale?.product, 'cost', 1, 'business');
  watch('Receivable', receivables, e.sale ?? id, 'balance', 1, 'business');
  watch('Payable', payables, e.payable ?? id, 'balance', -1);
  watch('Debt', debts, e.name, 'balance', -1);
  watch('Asset', assets, e.name, 'value', 1);
  const prior = { revenue: month.revenue, cogs: month.cogs, expenses: month.expenses,
    customerCreditLiability: books.customerCreditLiability ?? 0,
    loyaltyRewardPayable: books.loyaltyRewardPayable ?? 0 };
  return () => {
    const lines = [];
    function post(domain, group, name, delta) {
      if (delta)
        lines.push({ domain, group, name, debit: Math.max(0, delta), credit: Math.max(0, -delta) });
    }
    for (const w of watches.values()) post(w.domain(), w.group, w.name, w.read() - w.before);
    post('business', 'Revenue', 'Sales', prior.revenue - month.revenue);
    post('business', 'Expense', 'Cost of goods sold', month.cogs - prior.cogs);
    post(
      'business',
      'Expense',
      (typeof e.category === 'string' && e.category.trim()) ||
        (e.kind === 'sale' ? 'Distribution' :
          e.kind === 'creditIssue' && e.creditType === 'goodwill' ? 'Goodwill customer credit' :
            e.kind === 'creditAdjustment' && credit?.type === 'goodwill' ? 'Goodwill customer credit adjustment' :
              ['rewardValueApproved', 'orderClose', 'rewardIssue'].includes(e.kind) ? 'Loyalty rewards' : 'Inventory loss'),
      month.expenses - prior.expenses,
    );
    if (e.kind === 'expense' && accounts.get(e.account.trim()).domain === 'personal') {
      post('personal', 'Expense', e.category.trim(), lines[0].credit);
    }
    if (e.kind === 'bill' && e.domain === 'personal')
      post('personal', 'Expense', e.category.trim(), lines.find((l) => l.group === 'Payable').credit);
    const liabilityDelta = (books.customerCreditLiability ?? 0) - prior.customerCreditLiability;
    if (liabilityDelta) post('business', 'Customer credit liability', 'Issued customer credits', -liabilityDelta);
    const rewardPayableDelta = (books.loyaltyRewardPayable ?? 0) - prior.loyaltyRewardPayable;
    if (rewardPayableDelta) post('business', 'Loyalty reward payable', 'Earned, unissued rewards', -rewardPayableDelta);
    if (e.kind === 'assetDisposal') {
      const domain = assets.get(e.name.trim()).domain;
      const proceeds = lines.find((l) => l.group === 'Cash')?.debit ?? 0;
      const basis = lines.find((l) => l.group === 'Asset')?.credit ?? 0;
      post(domain, 'Gain or loss', 'Asset disposal', basis - proceeds);
    }
    const equity = {
      account: 'Opening equity',
      openingStock: 'Opening equity',
      debt: 'Opening equity',
      payable: 'Opening equity',
      openingReceivable: 'Opening equity',
      asset: 'Opening equity',
      inflow: 'Owner contributions',
      assetAdjustment: 'Valuation adjustments',
      transfer: 'Owner transfers',
    };
    for (const domain of ['business', 'personal']) {
      const imbalance = lines
        .filter((l) => l.domain === domain)
        .reduce((v, l) => v + BigInt(l.debit) - BigInt(l.credit), 0n);
      if (!imbalance) continue;
      if (
        !equity[e.kind] ||
        imbalance > BigInt(Number.MAX_SAFE_INTEGER) ||
        imbalance < -BigInt(Number.MAX_SAFE_INTEGER)
      ) {
        throw new Error('Unbalanced journal entry');
      }
      post(domain, 'Equity', equity[e.kind], -Number(imbalance));
    }
    return lines.length ? { id, date: e.date, kind: e.kind, lines } : null;
  };
}
