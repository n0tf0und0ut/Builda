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

Use `/backup` to receive an encrypted JSON **ledger-only** export. It contains encrypted event bodies and cannot be decrypted without the ledger key. It does not include PostgreSQL operational tables for carts, orders, order lines, reservations, or callback-idempotency records. It is therefore not a complete application backup.

For a complete application recovery, use a PostgreSQL provider snapshot/point-in-time recovery or a full `pg_dump`/`pg_restore` of the database, which includes both ledger and order tables. `/restore` is a separate ledger-only recovery path: start with an empty Builda ledger, send `/restore`, then upload the encrypted ledger JSON. It verifies owner binding, authentication tags, contiguous sequence and full ledger replay, and refuses to overwrite a non-empty ledger. Do not run `/restore` after restoring a full database dump because that dump already contains the ledger.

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

1. Keep `BUILDA_LEDGER_KEY` in a separate encrypted recovery escrow. Losing that exact key makes encrypted ledger events unreadable.
2. For a complete recovery, take a provider PostgreSQL snapshot/PITR backup or a full `pg_dump` of the Neon database. Restore that full database into a separate staging database with the provider's restore flow or `pg_restore`. This preserves ledger events, carts, orders, order lines, reservations and idempotency records together.
3. Deploy the same application revision and exact existing ledger key against the restored staging database. Do **not** run `/restore` on this database; the full database recovery already includes the ledger.
4. Separately test the `/backup` + `/restore` ledger-only path against a different empty staging database. Verify that the limitation is understood: ledger-only restore does not recreate carts, orders, reservations or callback-idempotency rows.
5. Compare ledger revision, stock quantities, active reservations, order counts/statuses, cash, receivables, inventory cost and key financial report totals against the full-database source. Exercise a new append, an order lifecycle transition and a fresh backup.
6. Record backup timestamp, source database branch, application commit, ledger revision and key-escrow location in the recovery record. Do not put the key itself in that record. Only point production at a recovered database after staging recovery passes and webhook/polling transport, single-runtime rule and owner identity are confirmed.

Provider backup retention and point-in-time recovery availability depend on the selected Neon plan and configuration; verify those settings in the Neon console. A provider snapshot does not replace the encrypted application export, and the encrypted export does not replace database-level recovery.