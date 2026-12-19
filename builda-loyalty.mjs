// Evidence-based reward review. It calculates constraints from recorded activity; it never activates or changes the program.
export function rewardReview(state, today) {
  const todayDate = new Date(today + 'T00:00:00Z');
  const months = [];
  for (let i = 2; i >= 0; i--) {
    const d = new Date(Date.UTC(todayDate.getUTCFullYear(), todayDate.getUTCMonth() - i, 1));
    months.push(d.toISOString().slice(0, 7));
  }
  const qualifying = (state.loyaltyOrders ?? []).filter(
    (o) => o.closed && o.customerId && o.amount >= 10000,
  );
  const monthlyCounts = new Map(months.map((m) => [m, 0]));
  for (const order of qualifying) {
    const month = (order.closedDate ?? '').slice(0, 7);
    if (monthlyCounts.has(month)) monthlyCounts.set(month, monthlyCounts.get(month) + 1);
  }
  const avgMonthlyOrders = [...monthlyCounts.values()].reduce((a, b) => a + b, 0) / 3;
  const grossProfitByOrder = new Map();
  for (const sale of state.sales ?? []) {
    if (!sale.orderId) continue;
    const row = grossProfitByOrder.get(sale.orderId) ?? { revenue: 0, cogs: 0, variableCost: 0, saleCredits: 0 };
    row.revenue += sale.revenue;
    row.cogs += sale.cost;
    row.variableCost += sale.distributionCost ?? 0;
    grossProfitByOrder.set(sale.orderId, row);
  }
  const adjustmentsByCredit = new Map();
  for (const adjustment of state.creditAdjustments ?? [])
    adjustmentsByCredit.set(adjustment.creditId, (adjustmentsByCredit.get(adjustment.creditId) ?? 0) + adjustment.amount);
  const saleCreditBySaleId = new Map();
  for (const credit of state.customerCredits ?? []) {
    if (credit.type !== 'sale' || !credit.sourceSale) continue;
    const netCredit = credit.original - (adjustmentsByCredit.get(credit.id) ?? 0);
    saleCreditBySaleId.set(credit.sourceSale, (saleCreditBySaleId.get(credit.sourceSale) ?? 0) + netCredit);
    const source = (state.sales ?? []).find((sale) => sale.id === credit.sourceSale);
    if (source?.orderId && grossProfitByOrder.has(source.orderId))
      grossProfitByOrder.get(source.orderId).saleCredits += netCredit;
  }
  const productStats = new Map();
  const customerProducts = new Map();
  for (const sale of state.sales ?? []) {
    const saleCredit = saleCreditBySaleId.get(sale.id) ?? 0;
    const contribution = sale.revenue - sale.cost - (sale.distributionCost ?? 0) - saleCredit;
    const product = productStats.get(sale.product) ?? { product: sale.product, sales: 0, quantity: 0, revenue: 0, cogs: 0, variableCost: 0, saleCredits: 0, contribution: 0 };
    product.sales++;
    product.quantity += sale.quantity;
    product.revenue += sale.revenue;
    product.cogs += sale.cost;
    product.variableCost += sale.distributionCost ?? 0;
    product.saleCredits += saleCredit;
    product.contribution += contribution;
    productStats.set(sale.product, product);
    if (sale.customerId) {
      const key = JSON.stringify([sale.customerId, sale.product]);
      const row = customerProducts.get(key) ?? { customerId: sale.customerId, product: sale.product, sales: 0, quantity: 0, contribution: 0 };
      row.sales++;
      row.quantity += sale.quantity;
      row.contribution += contribution;
      customerProducts.set(key, row);
    }
  }
  const productStock = new Map((state.products ?? []).map((p) => [p.name, p.weight / 1e9]));
  const productEconomics = [...productStats.values()].map((p) => ({
    ...p,
    currentStockGrams: productStock.get(p.product) ?? 0,
    historicalCostPerGram: p.quantity > 0 ? p.cogs / (p.quantity / 1e9) : null,
    contributionPerGram: p.quantity > 0 ? p.contribution / (p.quantity / 1e9) : null,
    grossMargin: p.revenue > 0 ? p.contribution / p.revenue : null,
  }));
  const redemptionProducts = productEconomics.filter((p) => p.currentStockGrams > 0 && p.contributionPerGram > 0)
    .sort((a, b) => b.contributionPerGram - a.contributionPerGram).slice(0, 5);
  const customerNames = new Map((state.customers ?? []).map((c) => [c.id, c.name]));
  const customerPatterns = [...new Set([...customerProducts.values()].map((x) => x.customerId))]
    .map((customerId) => {
      const rows = [...customerProducts.values()].filter((x) => x.customerId === customerId);
      return {
        customerId,
        customer: customerNames.get(customerId) ?? customerId,
        sales: rows.reduce((n, x) => n + x.sales, 0),
        products: rows.map((x) => ({ ...x, currentStockGrams: productStock.get(x.product) ?? 0,
          contributionPerGram: x.quantity > 0 ? x.contribution / (x.quantity / 1e9) : null }))
          .sort((a, b) => b.sales - a.sales || (b.contributionPerGram ?? 0) - (a.contributionPerGram ?? 0)).slice(0, 3),
      };
    }).sort((a, b) => b.sales - a.sales).slice(0, 20);
  const qualifyingEconomics = qualifying.map((order) =>
    grossProfitByOrder.get(order.id) ?? { revenue: 0, cogs: 0, variableCost: 0, saleCredits: 0 });
  const grossProfits = qualifyingEconomics.map((row) =>
    row.revenue - row.cogs - row.variableCost - row.saleCredits).sort((a, b) => a - b);
  const marginCeiling = grossProfits.length
    ? grossProfits[Math.floor((grossProfits.length - 1) * 0.25)] : null;
  const averageGrossProfit = grossProfits.length ? Math.round(grossProfits.reduce((a, b) => a + b, 0) / grossProfits.length) : null;
  const averageCogs = qualifyingEconomics.length ? Math.round(qualifyingEconomics.reduce((a, b) => a + b.cogs, 0) / qualifyingEconomics.length) : null;
  const averageVariableCost = qualifyingEconomics.length ? Math.round(qualifyingEconomics.reduce((a, b) => a + b.variableCost, 0) / qualifyingEconomics.length) : null;
  const averageSaleCredit = qualifyingEconomics.length ? Math.round(qualifyingEconomics.reduce((a, b) => a + b.saleCredits, 0) / qualifyingEconomics.length) : null;
  const sustainable = state.summary?.sustainable ?? state.summary?.sustainableBeforeUnpricedLoyalty ?? null;
  const liquidity=state.summary?.liquidity;
  const businessCash = state.summary?.businessCash ?? null;
  const reserve = state.settings?.businessReserve ?? null;
  const monthlyTaxProvision = state.settings?.monthlyTax ?? 0;
  const workingCapitalProvision = state.settings?.monthlyWorkingCapital ?? 0;
  const issuedCreditLiability = state.summary?.customerCreditLiability ?? 0;
  const pendingRewardPayable = state.summary?.loyaltyRewardPayable ?? 0;
  const businessPayables = state.summary?.businessPayables ?? 0;
  const businessDebt = state.summary?.businessDebt ?? 0;
  // The denominator below explicitly prices unvalued entitlements. Reuse
  // verified cash after known protections, rather than classifying the
  // prospective obligation as spendable or blocking its own valuation.
  const cashHeadroom=liquidity?(liquidity.readyExceptUnpricedLoyalty?liquidity.remainingAfterKnownProtections:null)
    :businessCash===null||reserve===null||businessDebt>0?null:
      Math.max(0,businessCash-reserve-monthlyTaxProvision-workingCapitalProvision-issuedCreditLiability-pendingRewardPayable-businessPayables);
  const unvaluedEntitlements = (state.loyaltyEntitlements ?? []).filter(
    (e) => e.status === 'unissued' && !e.accrued,
  ).length;
  const missing = [];
  if (!qualifying.length) missing.push('closed, named-customer orders of at least $100');
  if (avgMonthlyOrders <= 0) missing.push('recent qualifying-order frequency across the last three months');
  if (sustainable === null) missing.push('six verified months and the sustainable-income calculation');
  if (marginCeiling === null || marginCeiling <= 0) missing.push('positive realized gross profit on qualifying orders');
  if (reserve === null) missing.push('configured business operating reserve');
  if (cashHeadroom===null&&businessDebt>0) missing.push('verified near-term business debt payments');
  const grossProfitRewardCeiling = marginCeiling === null ? null : Math.max(0, marginCeiling - 1);
  const incomeCeilings = [240000, 300000, 350000].map((target) => {
    const headroom = sustainable === null ? null : Math.max(0, sustainable - target);
    return {
      target,
      headroom,
      maximum: headroom === null || avgMonthlyOrders <= 0 || grossProfitRewardCeiling === null
        ? null : Math.max(0, Math.min(grossProfitRewardCeiling, Math.floor(headroom * 10 / avgMonthlyOrders))),
    };
  });
  const incomeCeiling = incomeCeilings[0].maximum;
  const cashDenominator = unvaluedEntitlements + avgMonthlyOrders * 3 / 10;
  const cashCeiling = cashHeadroom === null || cashDenominator <= 0
    ? null : Math.floor(cashHeadroom / cashDenominator);
  const recommendedMaximum = missing.length || incomeCeiling === null || cashCeiling === null || grossProfitRewardCeiling === null
    ? null : Math.max(0, Math.min(grossProfitRewardCeiling, incomeCeiling, cashCeiling));
  const rewardCredits = (state.customerCredits ?? []).filter((credit) => credit.type === 'reward');
  const valueSet = new Set(rewardCredits.map((credit) => credit.original));
  for (const entitlement of state.loyaltyEntitlements ?? [])
    if (entitlement.value !== null && entitlement.value !== undefined) valueSet.add(entitlement.value);
  const stampOrders = new Set((state.loyaltyStamps ?? []).map((x) => x.orderId));
  const qualifyingOrderIds = new Set(qualifying.map((x) => x.id));
  const missingStamps = qualifying.filter((x) => !stampOrders.has(x.id)).map((x) => x.id);
  const unsupportedStamps = [...stampOrders].filter((id) => !qualifyingOrderIds.has(id));
  const uniformStampTreatment = missingStamps.length === 0 && unsupportedStamps.length === 0;
  const fairness = {
    uniformRewardValue: valueSet.size <= 1,
    uniformStampTreatment,
    observedRewardValues: [...valueSet],
    qualifyingOrdersWithoutStamp: missingStamps,
    stampsWithoutQualifyingOrder: unsupportedStamps,
    exceptions: (state.loyaltyExceptions ?? []).filter((x) => !x.acknowledged).length + missingStamps.length + unsupportedStamps.length,
  };
  if (!fairness.uniformRewardValue || !fairness.uniformStampTreatment || fairness.exceptions > 0)
    missing.push('resolve loyalty fairness or correction exceptions');
  const approvalCeiling = missing.length ? null : recommendedMaximum;
  const candidate = state.rewardValue ?? approvalCeiling ?? 0;
  const sensitivity = [0.5, 1, 1.5].map((volume) => ({
    qualifyingOrderVolume: volume,
    expectedMonthlyRewardAccrual: Math.round(candidate * avgMonthlyOrders * volume / 10),
    redemption: [0.5, 0.75, 1].map((rate) => ({
      rate,
      expectedMonthlyCreditUse: Math.round(candidate * avgMonthlyOrders * volume / 10 * rate),
    })),
  }));
  const verifiedSet = new Set(state.verifiedMonths ?? []);
  const monthly = [...(state.monthly ?? [])].filter((m) => verifiedSet.has(m.month))
    .sort((a, b) => a.month.localeCompare(b.month)).slice(-3);
  const trendPerMonth = monthly.length >= 3 ? (monthly[2].netProfit - monthly[0].netProfit) / 2 : null;
  const candidateMonthlyAccrual = candidate * avgMonthlyOrders / 10;
  const sustainableAfterReward = sustainable === null ? null : sustainable - candidateMonthlyAccrual;
  const milestoneTiming = [240000, 300000, 350000].map((target) => ({
    target,
    sustainableAfterReward,
    estimatedMonthsAtObservedTrend: sustainableAfterReward === null || sustainableAfterReward >= target || trendPerMonth === null || trendPerMonth <= 0
      ? (sustainableAfterReward !== null && sustainableAfterReward >= target ? 0 : null)
      : Math.ceil((target - sustainableAfterReward) / trendPerMonth),
  }));
  return {
    qualifyingOrders: qualifying.length,
    monthlyQualifyingOrders: avgMonthlyOrders,
    observedGrossProfitP25: marginCeiling,
    averageGrossProfitPerQualifyingOrder: averageGrossProfit,
    averageCogsPerQualifyingOrder: averageCogs,
    averageVariableCostPerQualifyingOrder: averageVariableCost,
    averageSaleCreditPerQualifyingOrder: averageSaleCredit,
    estimatedGrossProfitAfterRewardAtP25: marginCeiling === null ? null : marginCeiling - candidate,
    rewardValueAsP25GrossProfitShare: marginCeiling > 0 ? candidate / marginCeiling : null,
    sustainableIncome: sustainable,
    incomeHeadroomAbove2400: incomeCeilings[0].headroom,
    cashHeadroom,
    incomeCeilingPerReward: incomeCeiling,
    cashCeilingPerReward: cashCeiling,
    recommendedMaximum: approvalCeiling,
    milestoneCeilings: incomeCeilings,
    milestoneTiming,
    sensitivity,
    issuedCreditLiability,
    pendingRewardPayable,
    businessPayables,
    businessDebt,
    monthlyTaxProvision,
    workingCapitalProvision,
    unvaluedEntitlements,
    currentRewardValue: state.rewardValue ?? null,
    candidateMonthlyAccrual,
    sustainableAfterReward,
    monitoringStatus: state.rewardValue === null ? 'Not activated' :
      approvalCeiling === null ? 'Insufficient evidence or unresolved fairness exceptions to assess the approved value' :
        state.rewardValue > approvalCeiling ? 'Approved value now exceeds the evidence-based ceiling; review prospectively without changing earned rewards' :
          'Approved value remains within the current evidence-based ceiling',
    fairness,
    redemptionProducts,
    customerPatterns,
    missing,
    note: 'The ceiling is the minimum of the lower-quartile realized gross profit, income headroom above the $2,400 milestone, and conservative cash headroom after operating reserve, tax and working-capital provisions, open payables and recorded customer-credit liabilities. Sensitivity scenarios use observed qualifying-order frequency; they are not forecasts. Trend estimates use verified months only. Outstanding debt is shown, but debt due dates and scheduled payments are not recorded, so debt-service timing and unrecorded overhead remain uncertainties. Owner approval is required.',
  };
}
