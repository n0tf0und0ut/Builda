// Cents from a verified month. Investing outflows still use real cash; one-off
// asset sale receipts cannot substitute for recurring operating collections.
export function monthlyOwnerCashCapacity(month, settings) {
  // Pre-change D1 checkpoints lack evidence of gross proceeds, even if recorded
  // gain was zero. Fail closed until rebuilt from ledger events; PG replays them.
  if (!Number.isSafeInteger(month.assetDisposalProceeds)) return null;
  return Math.min(
    month.netProfit - Math.max(0, month.assetGain ?? 0),
    month.businessCashFlow - month.assetDisposalProceeds,
  ) - month.debtRepaid - settings.monthlyTax - settings.monthlyWorkingCapital;
}

export function milestoneObserver(amounts, confirmed, emit) {
  const prior = new Map();
  function observe(metric, value, threshold, date, condition = value >= threshold) {
    if (value === null) return;
    const before = prior.get(metric) ?? false;
    if (before !== condition)
      emit({ metric, date, status: condition ? 'achieved' : 'lost', value, threshold });
    prior.set(metric, condition);
  }
  return ({ date, hadDebt, debt, cash, payables, settings }) => {
    if (hadDebt) observe('debt elimination', debt, 0, date, debt === 0);
    if (!settings) return;
    const reserve = settings.businessReserve;
    if (reserve > 0) observe('business reserve', cash, reserve, date);
    const when = new Date(date + 'T00:00:00Z');
    when.setUTCDate(1);
    const free = [];
    for (let i = 0; i < 6; i++) {
      when.setUTCMonth(when.getUTCMonth() - 1);
      const k = when.toISOString().slice(0, 7),
        m = amounts.get(k);
      if (!confirmed(k, date) || !m) return;
      const available = monthlyOwnerCashCapacity(m, settings);
      if (available === null) return;
      free.push(available);
    }
    const income = Math.max(0, Math.min(cash - reserve - payables, ...free));
    for (const level of [240000, 300000, 350000]) observe('historical monthly cash capacity before all obligations ' + level, income, level, date);
  };
}
// Reconstruct milestones from effective records so historical corrections propagate.
export function progressHistory(active, journal, approvals, monthly, today, revisionSeq) {
  const confirmed = new Set(),
    history = [];
  const amounts = new Map(monthly.map((m) => [m.month, m]));
  const entries = new Map(journal.map((j) => [j.id, j]));
  let cash = 0,
    debt = 0,
    payables = 0,
    hadDebt = false,
    settings = null;
  const cents = (value) => {
    const [a, b = ''] = value.split('.');
    return Number(a) * 100 + Number(b.padEnd(2, '0'));
  };
  const dayObserver = milestoneObserver(
    amounts,
    (k) => confirmed.has(k),
    (x) => history.push(x),
  );
  const evaluate = (date) =>
    dayObserver({
      date,
      hadDebt,
      debt,
      cash,
      payables,
      settings: settings && {
        businessReserve: cents(settings.businessReserve),
        monthlyTax: cents(settings.monthlyTax),
        monthlyWorkingCapital: cents(settings.monthlyWorkingCapital),
      },
    });
  for (let i = 0; i < active.length; i++) {
    const { event: e, id } = active[i];
    if (e.kind === 'settings') settings = e;
    if (e.kind === 'monthClose' && approvals.get(e.period) === (revisionSeq.get(id) ?? active[i].seq))
      confirmed.add(e.period);
    for (const l of entries.get(id)?.lines ?? []) {
      const delta = l.debit - l.credit;
      if (l.group === 'Debt') {
        debt -= delta;
        if (debt > 0) hadDebt = true;
      }
      if (l.domain === 'business' && l.group === 'Cash') cash += delta;
      if (l.domain === 'business' && l.group === 'Payable') payables -= delta;
    }
    if (active[i + 1]?.event.date !== e.date) evaluate(e.date);
  }
  if (active.at(-1)?.event.date !== today) evaluate(today);
  return history;
}

export function forecast(state, today) {
  const when = new Date(today + 'T00:00:00Z');
  when.setUTCDate(1);
  const samples = [];
  for (let i = 0; i < 6; i++) {
    when.setUTCMonth(when.getUTCMonth() - 1);
    const period = when.toISOString().slice(0, 7);
    if (!state.verifiedMonths?.includes(period)) break;
    const m = state.monthly.find((x) => x.month === period);
    if (!m||!Number.isSafeInteger(m.assetDisposalProceeds)) break;
    // Projection models cash after principal and actual historical investments,
    // excluding asset sales as a repeatable funding source.
    samples.unshift({ period, netCash: m.businessCashFlow - m.assetDisposalProceeds - m.debtRepaid });
  }
  if (samples.length < 3) return { samples, scenarios: null };
  const values = samples.map((s) => s.netCash).sort((a, b) => a - b);
  const middle = Math.floor(values.length / 2);
  const median =
    values.length % 2 ? values[middle] : Number((BigInt(values[middle]) + BigInt(values[middle - 1])) / 2n);
  return {
    samples,
    scenarios: [
      ['Conservative', values[0]],
      ['Baseline', median],
      ['Optimistic', values.at(-1)],
    ].map(([name, monthlyCash]) => ({
      name,
      monthlyCash,
      endingCash: [1, 3, 6].map((months) => {
        const end = BigInt(state.summary.businessCash) + BigInt(monthlyCash) * BigInt(months);
        return {
          months,
          cents:
            end > BigInt(Number.MAX_SAFE_INTEGER) || end < -BigInt(Number.MAX_SAFE_INTEGER)
              ? null
              : Number(end),
        };
      }),
    })),
  };
}
