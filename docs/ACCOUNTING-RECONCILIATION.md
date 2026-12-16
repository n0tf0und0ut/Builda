# Accounting reconciliation

## Scope

The accounting engine was compared against `n0tfound0ut/daily-bulletin` at source commit `cf5d901bbd28588219615895d19321b01b37ee70` (branch `feature/builda-simulator`). The standalone comparison target was Builda `main` at commit `fa367cd0c9fc0126659c4f5a6690e3270e1582c7`. This is a source-code parity check, followed by deterministic regression tests with explicit expected balances.

## Source comparison

The following standalone modules are byte-for-byte identical to the original branch:

- `builda-journal.mjs`
- `builda-report.mjs`
- `builda-progression.mjs`
- `builda-strategy.mjs`
- `builda-overview.mjs`
- `builda-validation.mjs`
- `builda-checkpoint.mjs`
- `builda-crypto.mjs`

The accounting engine retains the original calculation and journal logic. Its intentional differences are:
- A `customer` event was added so customer records can be created independently of a sale.
- Legacy stock-risk insight generation and its count were removed from the engine's returned insights. Stock disposition is handled by the standalone recommendation layer instead.

No changes were found in the original purchase, sale, cost-of-goods-sold, cash, receivable, payable, debt, asset, monthly close, forecast, milestone, or capital-allocation calculations.

## Regression controls

The domain suite now includes direct accounting parity cases for:

1. **Balanced journals:** every journal entry balances independently inside the business and personal domains.
2. **Control totals:** inventory journal balance equals reported inventory; revenue journal balance equals reported revenue.
3. **Historical cost correction:** correcting an earlier supplier invoice replays downstream COGS and recalculates the remaining batch and inventory carrying cost.
4. **Closed-month qualification:** sustainable income and debt-elimination milestones can be achieved and later reversed when the underlying facts change.
5. **Forecast and capital conservation:** allocation components sum exactly to available deployable capital; debt repayment is constrained by the recorded outstanding balance.

Existing domain tests also cover exact gram/ounce normalization, weighted-average inventory cost, partial receipts, receivables, payables, refunds, physical returns, stock loss, owner transfers, expenses, accrued bills, borrowing, asset purchases/disposals, and read-only scenario simulation.

## Interpretation

Passing these tests establishes that the standalone implementation preserves the original code's accounting behavior and satisfies the listed ledger invariants for the tested scenarios. It does not certify the correctness of source records entered by an operator, independently verify bank statements, or replace a formal accounting review.
