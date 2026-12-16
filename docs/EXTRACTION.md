# Extraction and migration status

## Source provenance

Extracted from `n0tf0und0ut/daily-bulletin`, PR #50, head commit
`cf5d901bbd28588219615895d19321b01b37ee70` (2026-12-16 inspection).

The PR is still a draft and remains unmerged. This extraction does not merge it,
modify it, or change the Bus Stop repository.

## Retained domain modules

- `builda-engine.mjs`: event replay, double-entry accounting, inventory, customer,
  supplier, receivable/payable, asset, debt, profitability, and forecasting logic.
- `builda-journal.mjs`: journal construction.
- `builda-progression.mjs`: progression and forecast calculations.
- `builda-strategy.mjs`: business priorities and capital allocation.
- `builda-crypto.mjs`: authenticated event encryption primitives.
- `builda-checkpoint.mjs`: checkpoint and recovery primitives.
- `builda-validation.mjs`: append validation and authenticated checkpoint updates.
- `builda-report.mjs`: report and history projections.
- `builda-overview.mjs`: encrypted overview cache.

## Deliberately excluded from the production runtime

The original `app-worker.mjs`, `worker.mjs`, `builda-api.mjs`,
`wrangler.json`, and `mini/builda-*.{mjs,html,css}` are Cloudflare Worker,
D1, Bus Stop, and Mini App integration. They are not part of the new product
runtime because the product requirement is Telegram-native operation on
EthioDeploy with managed PostgreSQL.

The original browser/D1 tests are not represented as passing tests here. They
must be ported to PostgreSQL integration tests before production use.

The copied `builda-checkpoint.mjs`, `builda-validation.mjs`, `builda-report.mjs`, and `builda-overview.mjs` still contain Cloudflare D1-shaped persistence interfaces. They are retained as migration references, not approved production storage adapters. Only the deterministic domain suite is currently portable; its 13 tests pass under Node 22 in GitHub Actions. The original D1/browser integration tests have not been ported and are not counted as passing.

## Required migration gates

1. Build a Telegram-only bot interface; no web dashboard or Mini App.
2. Implement PostgreSQL append-only event persistence with per-owner isolation,
   idempotency, optimistic revision checks, and transactional writes.
3. Port encrypted backup/export and fresh-database restore to PostgreSQL.
4. Replace D1-specific checkpoint/report adapters without weakening integrity.
5. Replace the old stock-risk alert with a 30-day stock-disposition recommendation.
   Thirty days triggers an evaluation, not an automatic markdown.
6. Replenishment recommendations must account for sales velocity, existing stock,
   incoming orders, supplier lead time/minimum order, cash obligations, and
   confidence. Never invent demand or recommend an unsupported quantity.
7. Customer records must support purchase history, repeat intervals, lifetime
   spend, and concentration. Do not create customer-facing product suggestions.
8. Add owner approval, audit history, reversible corrections, and explicit
   explanation of evidence and assumptions for every recommendation.
9. Deploy as an EthioDeploy Background Worker using Node.js and managed PostgreSQL.
   EthioDeploy injects `DATABASE_URL`; Telegram bot token and owner ID are secrets.
10. Test domain regression, PostgreSQL transactions/concurrency, backup/restore,
    access control, idempotency, and Telegram interaction flows before production.
11. Preserve all original source and tests in the source repository; this extraction
    is a new independent project, not a destructive move.

## Hosting notes

EthioDeploy supports Node.js and Telegram long-polling Background Workers.
Use a single active polling worker. Add the managed PostgreSQL addon and use the
injected `DATABASE_URL`. Do not deploy this repository until the runtime and
acceptance gates above are complete.
