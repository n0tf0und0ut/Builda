import { stockRiskDate } from '../builda-engine.mjs';

const DAY = 86400000;
const grams = (nanograms) => nanograms / 1e9;
const money = (cents) => '$' + (cents / 100).toFixed(2);

export function businessRecommendations(state, today = new Date().toISOString().slice(0, 10)) {
  const products = state.products ?? [];
  const sales = state.sales ?? [];
  const recommendations = [];
  for (const product of products) {
    if (!(product.weight > 0)) continue;
    const anchor = stockRiskDate(product);
    if (!anchor || Date.parse(today) - Date.parse(anchor) < 30 * DAY) continue;
    const recent = sales.filter((sale) => sale.product === product.name &&
      sale.date >= new Date(Date.parse(today + 'T00:00:00Z') - 60 * DAY).toISOString().slice(0, 10) &&
      sale.date <= today);
    const recentSold = recent.reduce((sum, sale) => sum + sale.quantity, 0);
    const dailyVelocity = recentSold / 60;
    const stockGrams = grams(product.weight);
    const costPerGramCents = product.weight > 0 ? product.cost / stockGrams : null;
    const historicPricePerGramCents = product.sold > 0 ? product.revenue / grams(product.sold) : null;
    const breakEvenPrice = costPerGramCents === null ? null : money(costPerGramCents);
    let action;
    let rationale;
    if (dailyVelocity <= 0) {
      action = 'HOLD AND STOP REORDERING';
      rationale = 'No sale is recorded in the last 60 days. There is no measured demand basis for a price cut or replenishment quantity. Review product quality, presentation, and recorded customer demand before changing price.';
    } else {
      const daysToClear = stockGrams / grams(dailyVelocity);
      action = daysToClear > 60 ? 'REVIEW A CONTROLLED MARKDOWN' : 'HOLD; DO NOT REORDER YET';
      rationale = `Recorded sales imply approximately ${Math.ceil(daysToClear)} days to clear current stock at the last 60-day pace. This is a historical-rate estimate, not a demand forecast.`;
    }
    const priceGuidance = historicPricePerGramCents !== null && costPerGramCents !== null
      ? `Historic realized price: ${money(historicPricePerGramCents)}/g. Current weighted cost: ${money(costPerGramCents)}/g. Do not set a markdown below ${breakEvenPrice}/g unless an explicitly approved liquidation loss is preferable to holding cost.`
      : 'Insufficient realized price or cost history to calculate a defensible markdown price.';
    recommendations.push({
      type: 'stock_disposition',
      product: product.name,
      stockGrams: Number(stockGrams.toFixed(3)),
      stockCostCents: product.cost,
      daysSinceActivity: Math.floor((Date.parse(today) - Date.parse(anchor)) / DAY),
      action,
      rationale,
      priceGuidance,
      confidence: dailyVelocity > 0 ? 'moderate: based on recorded sales only' : 'low: no recent sales signal',
      automaticAction: false,
    });
  }

  const customers = state.customers ?? [];
  const totalRevenue = state.summary?.businessCash ?? 0;
  const known = customers.filter((c) => c.sales > 0);
  if (known.length) {
    const repeat = known.filter((c) => c.sales > 1).length;
    recommendations.push({
      type: 'customer_analysis',
      action: 'REVIEW CUSTOMER RETENTION',
      rationale: `${known.length} identified customers have recorded purchases; ${repeat} have purchased more than once. These counts exclude anonymous sales.`,
      confidence: 'high: exact ledger counts',
    });
  }

  const payable = (state.payables ?? []).filter((x) => x.domain === 'business' && x.balance > 0);
  if (payable.length) {
    const amount = payable.reduce((sum, x) => sum + x.balance, 0);
    recommendations.push({
      type: 'cash_priority',
      action: 'ACCOUNT FOR RECORDED BUSINESS PAYABLES',
      rationale: `${payable.length} business payable(s) remain open, totaling ${money(amount)}. Reserve this amount before discretionary purchasing or owner draws.`,
      amountCents: amount,
      confidence: 'high: exact recorded balances',
    });
  }
  return recommendations;
}

export function replenishmentAssessment(state, today = new Date().toISOString().slice(0, 10)) {
  const products = state.products ?? [];
  const sales = state.sales ?? [];
  const since = new Date(Date.parse(today + 'T00:00:00Z') - 60 * DAY).toISOString().slice(0, 10);
  return products.filter((p) => p.weight > 0).map((p) => {
    const lifetimeSold = sales.filter((s) => s.product === p.name).reduce((sum, s) => sum + s.quantity, 0);
    const recentSold = sales.filter((s) => s.product === p.name && s.date >= since && s.date <= today)
      .reduce((sum, s) => sum + s.quantity, 0);
    const stockGrams = grams(p.weight);
    const recentDailyGrams = grams(recentSold) / 60;
    return {
      product: p.name,
      currentStockGrams: Number(stockGrams.toFixed(3)),
      recordedLifetimeSalesGrams: Number(grams(lifetimeSold).toFixed(3)),
      recentDailySalesGrams: recentSold > 0 ? Number(recentDailyGrams.toFixed(3)) : null,
      estimatedDaysOfStock: recentDailyGrams > 0 ? Math.ceil(stockGrams / recentDailyGrams) : null,
      recommendation: recentDailyGrams > 0 ? 'Use observed sales pace for planning; quantity withheld pending supplier and cash constraints' : 'Do not reorder from unsupported demand assumptions',
      missingInputs: ['supplier lead time', 'confirmed incoming quantity', 'supplier minimum order', 'owner-approved cash allocation'],
      reason: 'A safe purchase quantity requires verified lead time, incoming orders, minimum order constraints and available capital. Those values are not inferred.',
    };
  });
}
