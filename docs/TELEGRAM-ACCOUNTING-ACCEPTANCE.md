# Telegram accounting and period-close acceptance

Use a synthetic ledger and the actual Telegram update handler with a simulated
Telegram transport. Run against PostgreSQL 16. Record the exact tested commit.
A test run is not live Telegram acceptance or permission to deploy.

## Routine accounting

1. From the owner dashboard, create a business cash account and a personal cash
   account. Use the keypad for amounts and type only names or descriptions.
2. From the main menu, record a purchase, a settled sale, an expense, an inflow
   and a transfer. Check balances, result categories, and stock movements against
   independent expected values. A canceled or incomplete draft must post nothing.
3. Reopen a draft after restarting the runtime. Replay a confirmation and try
   simultaneous confirmations. One transaction must post and attributable
   corrections must remain visible in audit history.
4. Verify a customer or a forwarded/group callback cannot enter an owner form.
   Reopen each flow with only one active owner dashboard.

## Reconciliation, close, and reopen

Create a prior month with $100 business cash and $50 personal cash, a $25
business expense and a $10 business-to-personal transfer. Post a $40 business
inflow in the following month. The prior month must show **$65 business**
and **$60 personal** even though the current balances are $105 and $60.

- A $64.99 statement must not verify the $65 account. Require a statement
  reference and a matching amount for every account before close.
- Reject closing the current month or closing without the required verifications.
  Cancel once and verify no ledger change. Restart before confirmation and
  submit the same confirmation twice. The month closes once.
- Verify direct and Telegram entry, corrections, and order posting cannot change
  a closed period. Reopen with a reason; correct the expense to $24. The business
  account now reconciles to $66 and its former statement is audit evidence, not
  current verification. Verify again and re-close with no duplicated money.
- Cover zero and negative balances, a leap February, later-dated movements and a
  stale review whose ledger revision changes before confirmation.

## Native Telegram acceptance

Run the same checklist using synthetic records in a separately authorized Telegram
environment. Include genuine button delivery, navigation, restart, and retry.
Neither production credentials nor live customer or ledger records are needed.
Keep the native result explicitly pending if no compatible authorized test
environment is available.

## Current workflow boundaries

- Record activity supports account setup, inventory entry, purchases, cash sales, expenses, inflows, account transfers, borrowing and principal repayment, bills and payments, receivables and collections, and asset opening entries. The customer Orders workflow handles mixed cash and credit.
- The guided correction can revise an expense, inflow, or transfer amount, or void and record a reason for an eligible entry. It does not accept arbitrary replacement JSON or pretend to support every complex correction.
- Use Change date at the start of a transaction to select a past date. The existing ledger still checks whether that date is in open books. Only the latest managed close can be reopened, with a reason.
- The owner must compare to the actual statement: a typed statement label and matching balance record the owner's verification rather than independently verifying a bank statement.
