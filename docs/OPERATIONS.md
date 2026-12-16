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

Set `PGSSLMODE=disable` only for a trusted private PostgreSQL connection that does not use TLS. Leave it unset for TLS-verified connections. EthioDeploy's managed PostgreSQL is private-network accessible; follow [the EthioDeploy deployment guide](ETHIODEPLOY.md) and only disable TLS when using its internal connection string.

## Telegram behavior

The application uses long polling and removes any configured webhook on startup. Do not run a second bot process. A PostgreSQL advisory lock prevents two Builda workers from polling simultaneously. The process handles SIGINT/SIGTERM and releases the lock on shutdown.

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

## EthioDeploy

Builda is a Telegram long-polling process and must run as a Background Worker, not an HTTP Web Service. The repository start command is `npm start`; the worker runs the idempotent PostgreSQL migration before acquiring its single-poller advisory lock. Follow [EthioDeploy production deployment](ETHIODEPLOY.md) for project setup, environment variables, isolated staging, backup/restore and acceptance tests. Production deployment is not complete until the owner has created the project, entered secrets and passed the live acceptance sequence.
