// Deterministic private strategy layer. No publishing, payments or external actions.
export function strategyState(state, demandCount) {
  const { summary: s, settings, customerExperience: cx, observations, products, monthly, levels } = state;
  const objectives = [];
  const add = (id, priority, title, evidence, action, completion) =>
    objectives.push({ id, priority, title, evidence, action, completion });
  if (cx.openIssues)
    add(
      'service',
      0,
      'Resolve customer service issues',
      cx.openIssues + ' recorded issues remain open.',
      'Review the recorded concerns and agree an appropriate resolution.',
      'No recorded unresolved service issues.',
    );
  if (!settings)
    add(
      'provisions',
      1,
      'Establish capital protections',
      'Reserve and monthly provision assumptions are missing.',
      'Record operating reserves and monthly provisions.',
      'Reserve settings recorded.',
    );
  if (settings && s.businessCash < settings.businessReserve)
    add(
      'liquidity',
      1,
      'Restore business reserves',
      'Recorded cash is below your stated minimum.',
      'Review expenses, receivables and upcoming obligations.',
      'Business cash covers the stated reserve.',
    );
  if (s.receivables > 0)
    add(
      'receivables',
      2,
      'Review outstanding amounts',
      'Recorded receivables: ' + s.receivables + ' cents.',
      'Review the ledger and record receipts when they actually occur.',
      'Outstanding balances resolved or documented.',
    );
  if (s.debt > 0)
    add(
      'debt',
      2,
      'Reduce outstanding debt',
      'Recorded debt: ' + s.debt + ' cents.',
      'Compare discretionary repayment against reserves and working capital.',
      'Recorded debt reaches zero.',
    );
  const demand = demandCount ?? observations.filter((x) => x.kind === 'demand').length;
  if (demand)
    add(
      'demand',
      3,
      'Review unmet demand',
      demand + ' recorded demand observations; not a count of guaranteed sales.',
      'Group requests by product and evaluate feasibility before committing money.',
      'Decision and outcome documented.',
    );
  const next = levels.find((x) => !x.achieved);
  if (next)
    add(
      'income-' + next.target,
      4,
      'Build sustainable monthly income',
      'Current level ' +
        (s.sustainable === null ? 'not established' : s.sustainable + ' cents/month') +
        '.',
      'Improve recurring profit and close complete monthly records.',
      'Sustainable income reaches ' + next.target + ' cents/month.',
    );
  const debtProgress = s.originalDebt > 0 ? Math.max(0, Math.min(1, 1 - s.debt / s.originalDebt)) : null;
  const stage =
    s.debt > 0 || s.sustainable === null
      ? 'Financial stabilization'
      : s.sustainable < 240000
        ? 'Income development'
        : s.sustainable < 350000
          ? 'Income expansion'
          : 'Capital growth';
  return {
    stage,
    objectives: objectives.sort((a, b) => a.priority - b.priority),
    debtProgress,
    customerExperienceFirst: true,
    confidence: {
      closedMonths: state.closedMonths.length,
      customerFeedbackCount: cx.recorded,
      identifiedSalesShare:
        state.analytics.totalRevenue > 0
          ? Math.max(0, Math.min(1, state.analytics.identifiedRevenue / state.analytics.totalRevenue))
          : null,
      recordedMonths: monthly.length,
    },
  };
}

// A closed-month replenishment estimate. Open or missing months supply no spending signal.
export function capitalPlan(state, today, recordedDraw) {
  const s = state.summary,
    c = state.settings;
  if (!c || s.deployable===null) return null;
  const previous = new Date(today + 'T00:00:00Z');
  previous.setUTCDate(0);
  const period = previous.toISOString().slice(0, 7);
  const reference = state.closedMonths.includes(period)
    ? state.monthly.find((m) => m.month === period)
    : null;
  let remaining = s.deployable;
  const scheduledService=s.liquidity?.protections.scheduledDebt??0;
  // A blended scheduled payment is not a principal balance. Keep the excess
  // in the business until the lender confirms what can safely be paid early.
  const debtRepayment=scheduledService>0&&s.businessDebt>0?null:Math.min(remaining,s.businessDebt);
  remaining-=debtRepayment??0;
  const replacementNeed = reference
    ? Math.max(0, reference.cogs - s.inventory - c.monthlyWorkingCapital)
    : null;
  const reinvestment = replacementNeed === null ? 0 : Math.min(remaining, replacementNeed);
  remaining -= reinvestment;
  const month = today.slice(0, 7);
  const ownerFlows = state.journal
    .filter((j) => j.date.startsWith(month) && j.kind === 'transfer')
    .flatMap((j) => j.lines)
    .filter((l) => l.domain === 'business' && l.group === 'Equity');
  const drawn = Math.max(0, recordedDraw ?? ownerFlows.reduce((v, l) => v + l.debit - l.credit, 0));
  const personalNeed = Math.max(0, c.personalReserve + c.monthlyPersonalExpenses - s.personalCash);
  const income =
    s.sustainable === null ? 0 : Math.min(remaining, personalNeed, Math.max(0, s.sustainable - drawn));
  return {
    available: s.deployable,
    debtRepayment,
    remainingAfterDebt: s.deployable - (debtRepayment??0),
    reinvestment,
    personalIncome: income,
    additionalReserves: remaining - income,
    referencePeriod: reference ? period : null,
    replacementNeed,
    verifiedIncomeLimit: s.sustainable,
    note: debtRepayment===null?'Scheduled debt service combines principal and interest. Confirm the lender’s early-payoff amount before committing any additional debt payment.':'Protect stated provisions, payables, credits, rewards and scheduled debt service first. Retain the balance after verified allocations.',
  };
}
