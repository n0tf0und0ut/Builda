# Local operation and release

## Required secrets

- `TELEGRAM_BOT_TOKEN`: token from BotFather.
- `BUILDA_OWNER_TELEGRAM_ID`: numeric Telegram user ID authorized to use the bot.
- `BUILDA_LEDGER_KEY`: 32 random bytes encoded as 64 hex characters.
- `DATABASE_URL`: managed PostgreSQL connection string from the host.

Generate an encryption key with:

```sh
openssl rand -hex 32
```

Never rotate `BUILDA_LEDGER_KEY` without a tested decrypt-and-re-encrypt migration. Losing it makes encrypted ledger records and backups unreadable.

## Local setup

```sh
cp .env.example .env
npm install
npm test
npm start
```

For local development and the legacy polling worker, `DATABASE_URL` is a PostgreSQL connection string. For the Cloudflare runtime, the Worker connects through the `HYPERDRIVE` binding configured in `wrangler.toml`; do not also set a second direct database URL in Worker variables. Leave PostgreSQL TLS verification enabled unless a trusted private host explicitly requires otherwise. The current preferred deployment is [Cloudflare Workers + Neon PostgreSQL](CLOUDFLARE.md); [EthioDeploy](ETHIODEPLOY.md) documents the legacy polling path.

## Telegram behavior

The legacy polling runtime uses long polling and removes any configured webhook on startup. The Cloudflare runtime uses Telegram webhooks. These transports are mutually exclusive for a bot token: never run polling while the webhook is configured. A PostgreSQL advisory lock prevents two polling workers from running simultaneously; the Cloudflare webhook handler uses request idempotency and PostgreSQL transaction locks.

Only a private chat whose sender and chat ID both match `BUILDA_OWNER_TELEGRAM_ID` is accepted. Do not add group support.

## Backup and restore

Use `/backup` to receive an encrypted JSON ledger export. Store it separately from the database. The export contains encrypted event bodies and cannot be decrypted without the ledger key.

To restore, start with an empty ledger, send `/restore`, then upload the JSON backup as a Telegram document. Restore verifies owner binding, authentication tags, contiguous sequence, and complete ledger replay before committing. It refuses to overwrite a non-empty ledger.

## Release gates

Do not deploy until:
1. All CI domain and PostgreSQL integration tests pass.
2. A real private Telegram bot is tested with the configured owner account.
3. Backup is downloaded and restored into an empty staging database.
4. PostgreSQL TLS, backups, retention and restore procedures are confirmed with the hosting provider.
5. The ledger key is stored as a protected secret and independently escrowed.
6. The single-worker lock and shutdown behavior are verified in the target host.
7. Product, customer, sale, purchase, correction, and report flows are accepted by the owner.

A green unit test suite is not a substitute for staging acceptance.

## Preferred production runtime

Use [Cloudflare Workers + Neon PostgreSQL](CLOUDFLARE.md) for the webhook deployment. The Cloudflare runtime uses the existing PostgreSQL event ledger through Hyperdrive and does not use D1. Configure the `HYPERDRIVE` binding and Worker secrets in Cloudflare; the repository cannot provision accounts or enter secrets. The [EthioDeploy Background Worker](ETHIODEPLOY.md) remains a legacy polling option and must not run concurrently with the webhook runtime.

## Recovery procedure

1. Export the encrypted application ledger with `/backup` and store the resulting JSON outside the production database. Keep the matching `BUILDA_LEDGER_KEY` in a separate encrypted recovery escrow. The export is not recoverable without that exact key.
2. Use the database provider's PostgreSQL backup or point-in-time recovery for infrastructure recovery. For a logical copy, use `pg_dump` against the Neon direct connection string and restore with `pg_restore` into a new, empty staging database; do not overwrite the production ledger.
3. Deploy the same application revision and the exact existing ledger key against the empty staging database. Use `/restore` to import the encrypted ledger export. The restore validates owner binding, authenticated event bodies, contiguous sequence and full ledger replay before committing.
4. Compare ledger revision, stock quantities, cash, receivables, inventory cost and key financial report totals against the source. Exercise a new append and a `/backup` export in staging.
5. Record the backup timestamp, source database branch, application commit, ledger revision and key-escrow location in the recovery record. Do not put the key itself in that record.
6. Only after staging recovery passes should an operator point the runtime at the recovered database. Confirm the webhook/polling transport, single-runtime rule and owner identity before accepting updates.

Provider backup retention and point-in-time recovery availability depend on the selected Neon plan and configuration; verify those settings in the Neon console. A provider snapshot does not replace the encrypted application export, and the encrypted export does not replace database-level recovery.