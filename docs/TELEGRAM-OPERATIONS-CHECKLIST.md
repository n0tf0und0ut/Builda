# Builda Telegram workflows and release checklist

Repository: `notfoundout/Builda`. The application is a Telegram bot using the
existing Node.js worker and PostgreSQL. No Mini App, new service, or separate
ledger is needed.

## Everyday navigation

- **Settings → Set up Builda:** open business or personal cash accounts, record
  existing debts/receivables/payables and assets, configure reserve assumptions,
  and add categories, products, or opening stock. Unknown values are not
  calculated or inferred. Consenting to a draft does not post it.
- **Record activity:** guided opening/ordinary amounts, purchases, cash sales,
  and transfers. Select a historical date using the calendar. For customer-order
  settlement including credit, use **Orders**.
- **Products:** categories, custom fields, classification, descriptions, selling
  units, prices, discounts, and publication. New guided products are unpublished
  until explicitly published; pre-existing product availability is preserved.
  Archive and publication are independent. Existing event snapshots are immutable.
- **Inventory / Customers:** quantity and carrying-cost views distinguish
  reserved and available stock. Physical counts cannot consume reservations.
  Increased counts require a documented valuation. Contacts and notes can be edited
  without changing the customer identity or prior purchases.
- **Finances / Business insights:** financial reports, reserves, debt, credits,
  loyalty, decisions and reconciliation reuse the ledger. Check a statement before
  confirming the month; only the latest managed close can be reopened.
- **Settings → Saved drafts / System status:** use **Type** to arm the next
  ordinary message for the named draft field. Search is also explicitly armed.
  Navigating away disarms text. **Save draft** leaves the ledger unchanged.
  Duplicate confirmations use the same request key. Read-only owner status
  shortcuts do not authorize financial mutations.

## Repository acceptance

- [x] Verify the fork baseline and inspect the existing Node/Telegram/PG paths.
- [x] Encrypted guided workflow persistence, owner-only routing, keypad,
  dates, search/sort/pagination, optional values, explicit review and confirmation.
- [x] First-time account/catalog setup and return from nested prerequisites.
- [x] Product metadata, separate publication, inventory/supplier views and physical
  counts, customer contact/notes, and guided reporting/settings.
- [x] Existing monthly close, financial policy and backup regressions preserved.
- [x] Operational restore checks include workflow table counts when present,
  without invalidating earlier authenticated manifests.
- [ ] Verified customer consent/linking and cross-record consolidation spanning
  existing orders, credit, loyalty and historical records.
- [x] Multiple independent drafts, including more than one draft of the same operation.
- [ ] Complete guided correction across all existing activity types; broad test of
  every legacy entrypoint and notification lifecycle.
- [ ] A full-year simulation and combined operational recovery with live-order history.
  The automated blank-database journey covers account/catalog setup, sale, physical
  count, statement reconciliation, month close, and Telegram ledger restore into a
  disposable database. The separate full archive test exercises operational state.
- [ ] Exact fork GitHub CI, final independent review and authorized protected or
  standard merge. Do not bypass tests, review or deployment safeguards.

## Backups and hosting

Telegram accepts encrypted ledger-only backups into an empty ledger. A complete
operational PostgreSQL archive and restoration use the separately documented
offline runbook in [Backup and Restore](BACKUP-AND-RESTORE.md). These are not the
same backup. Older exports without an authenticated manifest are not treated as
trusted restores.

Keep the current EthioDeploy PostgreSQL background worker. Configure the existing
ledger key and bot token as runtime-only variables. `BUILDA_RELEASE_SHA` may be
supplied by the host for the private status screen. Do not expose secrets, use
live inputs for automated acceptance, or redeploy as part of the GitHub review.
