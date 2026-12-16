# Extraction and migration record

## Source provenance

Extracted from `n0tf0und0ut/daily-bulletin`, PR #50, head commit
`cf5d901bbd28588219615895d19321b01b37ee70`.

The source PR remains separate and untouched. Builda does not import the Bus Stop worker, admin/security modules, D1 database, publishing system, or Mini App.

## Domain modules preserved

- `builda-engine.mjs`: event replay, double-entry accounting, inventory, customer,
  supplier, receivable/payable, asset, debt, profitability, and forecasting logic.
- `builda-journal.mjs`: journal construction.
- `builda-progression.mjs`: progression and forecast calculations.
- `builda-strategy.mjs`: business priorities and capital allocation.
- `builda-crypto.mjs`: authenticated AES-GCM event encryption.
- `builda-checkpoint.mjs`, `builda-validation.mjs`, `builda-report.mjs`,
  `builda-overview.mjs`: original D1-specific projection and recovery references.

## Independent runtime

The live application path is now:

- `src/index.mjs`: process bootstrap and single-worker lock.
- `src/telegram.mjs`: Telegram Bot API long polling, messages and backup documents.
- `src/app.mjs`: owner-only update routing.
- `src/commands.mjs`: Telegram commands and business views.
- `src/store/postgres.mjs`: encrypted transactional PostgreSQL ledger.
- `src/recommendations.mjs`: private inventory disposition and business review.
- `migrations/001_initial.sql`: PostgreSQL schema.

The old D1 files remain in the repository for traceability but are not imported by the production runtime.

## Business rules carried forward

- Personal and business books remain separate.
- Weighted-average inventory cost and exact depletion are preserved.
- Customer profiles are created explicitly or from recorded sales; anonymous sales remain anonymous.
- Customer analytics are business-owner records, not customer-facing recommendations.
- A 30-day no-sale period triggers a private disposition evaluation, not a stock alert.
- A markdown is not automatically selected. Historic realized price and weighted cost establish a break-even floor when enough data exists.
- Replenishment quantities are withheld until supplier lead time, incoming orders, minimum order and cash constraints are known. The software does not fabricate these inputs.
- The six-month sustainable income indicator continues to require recorded reconciliation and close evidence.

## Validation

CI includes the original 13 deterministic domain regression tests, Telegram command/security tests, and PostgreSQL integration coverage for transactional append, replay, duplicate request protection, concurrent writers, invalid event rejection, encrypted backup and restore.
