# Builda

Private, owner-operated business and financial recordkeeping with a deterministic decision engine.

Builda is being extracted from the Bus Stop repository so it can evolve and deploy independently. The original ledger engine is preserved as the source of truth; the runtime and persistence adapters are being separated from Cloudflare-specific infrastructure.

## Product constraints

- Telegram is the sole user interface. No website dashboard or Telegram Mini App.
- Deploy as a long-running Telegram bot/background worker on EthioDeploy.
- PostgreSQL is the durable production store. No SQLite or Cloudflare D1 in production.
- Owner-authorized actions only. No customer-facing recommendations, checkout, payment execution, automatic purchasing, or fulfillment.
- Recommendations are advisory, evidence-based, explain their assumptions, and never silently execute.
- Unknown values remain unknown; they are never treated as zero.
- All money is integer USD cents. Inventory quantities and cost calculations retain the original engine's precision rules.
- Customer records are for business analysis: purchase history, repeat activity, spending, and concentration.

## Repository status

This repository now contains the extracted deterministic engine, supporting ledger/strategy modules, provenance documentation, and 13 portable domain regression tests. GitHub Actions on Node 22 passes all 13 tests. The original Cloudflare Worker, D1 API, and Mini App are intentionally not deployed or copied into the new runtime. They remain in the source repository's PR #50 for provenance.

The independent runtime layer will use Telegram Bot API + PostgreSQL and is tracked in [docs/EXTRACTION.md](docs/EXTRACTION.md).

## Development

Node.js 22 or newer.

```sh
npm test
```

No production deployment is configured by this extraction commit.
