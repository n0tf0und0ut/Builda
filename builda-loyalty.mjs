// Evidence-based reward-value review. This computes a ceiling; the owner must approve a fixed value.
export function rewardReview(state, today) {
  const start = new Date(today + 'T00:00:00Z');
  const months = [];
  for (let i = 2; i >= 0; i--) {
    const d = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() - i, 1));
    months.push(d.toISOString().slice(0, 7));
  }
  const qualifying = (state.loyaltyOrders ?? []).filter(
    (o) => o.closed && o.customerId && o.amount >= 10000,
  );
  const byMonth = new Map(months.map((m) => [m, 0]));
  for (const o of qualifying) {
    const month = (o.closedDate ?? '').slice(0, 7);
    if (byMonth.has(month)) byMonth.set(month, byMonth.get(month) + 1);
  }
  const salesByOrder = new Map();
  for (const sale of state.sales ?? []) {
    const key = sale.orderId;
    if (!key) continue;
    const row = salesByOrder.get(key) ?? { revenue: 0, cogs: 0, saleCredits: 0 };
    row.revenue += sale.revenue;
    row.cogs += sale.cost;
    salesByOrder.set(key, row);
  }
  for (const credit of state.customerCredits ?? []) {
    if (credit.type === 'sale' && credit.sourceSale) {
      const sale = (state.sales ?? []).find((x) => x.id === credit.sourceSale);
      const row = sale && salesByOrder.get(sale.orderId);
      if (row) row.saleCredits += credit.original;
    }
  }
  const grossProfits = qualifying.map((o) => {
    const row = salesByOrder.get(o.id) ?? [...salesByOrder.entries()].find(([id]) => id === o.id)?.[1];
    // Order ID is carried by each sale; an order record can include multiple sale lines.
    const aggregate = [...(state.sales ?? [])].filter((sale) => sale.orderId === o.id)
      .reduce((v, sale) => v + sale.revenue - sale.cost, 0);
    const credits = (state.customerCredits ?? []).filter((c) => c.type === 'sale' &&
      (state.sales ?? []).some((sale) => sale.id === c.sourceSale && sale.orderId === o.id))
      .reduce((v, c) => v + c.original, 0);
    return aggregate - credits;
  }).sort((a, b) => a - b);
  const avgMonthlyOrders = [...byMonth.values()].reduce((a, b) => a + b, 0) / 3;
  const sustainable = state.summary?.sustainable;
  const unvaluedEntitlements = (state.loyaltyEntitlements ?? []).filter((e) => e.status === 'unissued' && !e.accrued).length;
  const missing = [];
  if (!qualifying.length) missing.push('closed, named-customer orders of at least $100');
  if (sustainable === null || sustainable === undefined) missing.push('six verified months and the sustainable-income calculation');
  if (!avgMonthlyOrders) missing.push('recent qualifying-order frequency');
  if (!grossProfits.length || grossProfits.every((x) => x <= 0)) missing.push('positive realized gross profit on qualifying orders');
  const marginCeiling = grossProfits.length ? grossProfits[Math.floor((grossProfits.length - 1) * 0.25)] : null;
  const incomeHeadroom = sustainable === null || sustainable === undefined ? null : Math.max(0, sustainable - 240000);
  const incomeCeiling = incomeHeadroom === null || !avgMonthlyOrders ? null :
    Math.floor(incomeHeadroom * 10 / avgMonthlyOrders);
  const maxReward = marginCeiling === null || incomeCeiling === null ? null :
    Math.max(0, Math.min(marginCeiling, incomeCeiling));
  return {
    qualifyingOrders: qualifying.length,
    monthlyQualifyingOrders: avgMonthlyOrders,
    observedGrossProfitP25: marginCeiling,
    sustainableIncome: sustainable ?? null,
    incomeHeadroomAbove2400: incomeHeadroom,
    incomeCeilingPerReward: incomeCeiling,
    recommendedMaximum: maxReward,
    milestoneCeilings: [240000, 300000, 350000].map((target) => ({
      target,
      headroom: sustainable == null ? null : Math.max(0, sustainable - target),
      maximum: sustainable == null || !avgMonthlyOrders ? null :
        Math.max(0, Math.min(marginCeiling ?? 0, Math.floor(Math.max(0, sustainable - target) * 10 / avgMonthlyOrders))),
    })),
    unvaluedEntitlements,
    missing,
    note: 'Ceiling uses the lower quartile of realized gross profit on qualifying orders and the three-month qualifying-order rate. It is not a forecast; overhead that is not recorded remains unknown. Owner approval is required.',
  };
}
