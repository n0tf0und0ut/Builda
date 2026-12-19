// Cash protection policy v1; balances and reserves are USD cents.
export function debtCoverageHorizon(today) {
  const end = new Date(today + 'T00:00:00Z');
  end.setUTCDate(end.getUTCDate() + 30);
  return end.toISOString().slice(0, 10);
}

export function liquidityReview({today,settings,businessCash,businessDebt,businessPayables,
  businessAccountKnown,debts,customerCreditLiability,loyaltyRewardPayable,unpricedLoyalty}) {
  const blockers=[];
  if(!businessAccountKnown)blockers.push('No business cash account recorded');
  if(!settings)blockers.push('Reserve, tax and working-capital assumptions are missing');
  const horizon=debtCoverageHorizon(today);
  const outstanding=debts.filter(d=>d.domain==='business'&&d.balance>0);
  const debtComplete=outstanding.reduce((n,d)=>n+BigInt(d.balance),0n)===BigInt(businessDebt) &&
    outstanding.every(d=>d.paymentReview?.through>=horizon);
  const scheduledDebt=debtComplete?Number(outstanding.reduce((n,d)=>n+BigInt(d.paymentReview.amount),0n)):null;
  if(scheduledDebt!==null&&!Number.isSafeInteger(scheduledDebt))throw new RangeError('Scheduled payments exceed the monetary range.');
  if(!debtComplete)blockers.push('Current payment coverage is missing for business debt');
  if(unpricedLoyalty)blockers.push('Earned loyalty obligations lack an approved value');
  const protections={
    operatingReserve:settings?.businessReserve??null,
    taxProvision:settings?.monthlyTax??null,
    extraWorkingCapital:settings?.monthlyWorkingCapital??null,
    payables:businessPayables,
    issuedCredit:customerCreditLiability,
    earnedUnissuedLoyalty:loyaltyRewardPayable,
    scheduledDebt,
  };
  const known=Object.values(protections).reduce((n,v)=>n+BigInt(v??0),0n);
  const remaining=BigInt(businessCash)-known;
  const readyExceptUnpricedLoyalty=!!(debtComplete&&settings&&businessAccountKnown);
  const cashAfterProtections=readyExceptUnpricedLoyalty&&!unpricedLoyalty?Number(remaining):null;
  if(cashAfterProtections!==null&&!Number.isSafeInteger(cashAfterProtections))throw new RangeError('Cash protections exceed the monetary range.');
  return {asOf:today,coverageThrough:horizon,businessCash,protections,blockers,
    available:cashAfterProtections===null?null:Math.max(0,cashAfterProtections),
    cashAfterProtections,readyExceptUnpricedLoyalty,
    remainingAfterKnownProtections:businessAccountKnown?Math.max(0,Number(remaining)):null,
    policyVersion:1};
}
