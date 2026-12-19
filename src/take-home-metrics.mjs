const GOALS = Object.freeze([240000, 300000, 350000]);
const MAX_CENTS = BigInt(Number.MAX_SAFE_INTEGER);
const monthKey = /^\d{4}-(?:0[1-9]|1[0-2])$/;
const safeCents = n => n >= -MAX_CENTS && n <= MAX_CENTS ? Number(n) : null;

function datePrefix(date) {
  if (typeof date !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(date)) return null;
  const parsed = new Date(date + 'T00:00:00Z');
  return Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date ? null : date.slice(0, 7);
}

function signedCash(lines, domain) {
  return lines.reduce((amount, line) =>
    line.group === 'Cash' && line.domain === domain
      ? amount + BigInt(line.debit) - BigInt(line.credit)
      : amount, 0n);
}

// state must be a full authoritative replay, not a paginated history or a
// checkpoint summary. The journal already resolves replacements and voids.
export function takeHomeMetrics(state, {period, today} = {}) {
  const current = datePrefix(today);
  const selected = period ?? current;
  if (!current || typeof selected !== 'string' || !monthKey.test(selected) || selected > current)
    throw new RangeError('Choose the current or an earlier business month.');

  const verified = new Set(state.verifiedMonths ?? []);
  const priorMonths = new Date(current + '-01T00:00:00Z');
  let verifiedCloseCount = 0;
  for (let i = 0; i < 6; i++) {
    priorMonths.setUTCMonth(priorMonths.getUTCMonth() - 1);
    if (verified.has(priorMonths.toISOString().slice(0, 7))) verifiedCloseCount++;
  }
  const capacity = state.summary?.sustainable;
  const sustainableCents = verifiedCloseCount === 6 && Number.isSafeInteger(capacity) && capacity >= 0 ? capacity : null;
  const milestones = GOALS.map(targetCents => ({
    targetCents,
    gapCents:sustainableCents === null ? null : Math.max(0, targetCents - sustainableCents),
    reached:sustainableCents === null ? null : sustainableCents >= targetCents,
  }));
  const periodVerified = selected < current && verified.has(selected);
  const journal = Array.isArray(state.journal) ? state.journal : null;
  let hasPostings = false, withdrawals = 0n, contributions = 0n, personalDebtPaid = 0n;
  if (journal) for (const entry of journal) {
    if (typeof entry.date !== 'string' || entry.date.slice(0, 7) !== selected || entry.date > today) continue;
    hasPostings = true;
    // Only personal cash actually paid, not balances, new debt, or accrued expense.
    const personalDebtOutflow = entry.kind === 'repay' ||
      (entry.kind === 'expense' && entry.lines.some(l =>
        l.domain === 'personal' && l.group === 'Expense' && l.name === 'Debt interest' && l.debit > 0));
    if (personalDebtOutflow) {
      const paid = signedCash(entry.lines, 'personal');
      if (paid < 0n) personalDebtPaid -= paid;
    }
    if (entry.kind !== 'transfer') continue;
    const business = signedCash(entry.lines, 'business');
    const personal = signedCash(entry.lines, 'personal');
    if (business === 0n || personal !== -business) continue;
    if (business < 0n) withdrawals -= business;
    else contributions += business;
  }
  const available = journal !== null && (hasPostings || periodVerified);
  const periodStatus = periodVerified ? 'verified' : !available ? 'no-data' : selected === current ? 'in-progress' : 'unverified';

  return {
    period:selected, periodStatus, periodVerified,
    actualsBasis:'recorded-cross-domain-cash-transfers',
    withdrawalsCents:available ? safeCents(withdrawals) : null,
    contributionsCents:available ? safeCents(contributions) : null,
    netOwnerCashCents:available ? safeCents(withdrawals - contributions) : null,
    personalDebtPaidCents:available ? safeCents(personalDebtPaid) : null,
    netOwnerCashAfterPersonalDebtCents:available ? safeCents(withdrawals - contributions - personalDebtPaid) : null,
    capacityAsOf:today, verifiedCloseCount, requiredVerifiedCloses:6,
    sustainableCents, capacityStatus:sustainableCents === null ? 'not-established' : 'ledger-estimate',
    targetCents:GOALS[0], gapCents:milestones[0].gapCents, milestones,
    nextTargetCents:milestones.find(goal => goal.reached !== true)?.targetCents ?? null,
  };
}
