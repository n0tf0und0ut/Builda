# Builda architecture

## Runtime

- Node.js 22+ long-polling Telegram bot.
- PostgreSQL is the sole durable production ledger.
- Telegram private chat is the only user interface. There is no website, dashboard, webhook, or Mini App.
- One active polling process is enforced with a PostgreSQL advisory lock.
- The bot accepts only the configured Telegram user ID in a private chat.

## Financial integrity

The original deterministic domain engine remains the accounting authority. It is not rewritten by the Telegram layer. All events are replayed through the same engine before a write is committed.

Each owner has an independent sequence and revision row. A transaction locks that row, checks the Telegram update idempotency key, decrypts and replays the existing ledger plus the candidate event, then appends the encrypted event and advances the revision atomically. A failed replay does not commit.

Corrections are new immutable `correct` events that point to the original event ID and carry a reason. The original event remains in the ledger. The engine replays the corrected history, so impossible downstream balances reject the correction.

Money remains integer USD cents inside the engine. Weight remains integer nanograms. The Telegram interface accepts decimal USD and grams/ounces and passes original strings to the domain engine for its existing exact rounding rules.

## Encryption

The ledger key is a 32-byte hex secret held only in the deployment secret store. Each event is encrypted using AES-256-GCM. Authenticated additional data binds ciphertext to the owner ID, event ID and creation timestamp. A ciphertext copied to another owner or row cannot be decrypted as if it belonged there.

The PostgreSQL database stores encrypted event payloads. Derived reports are recomputed from the encrypted ledger and are not separately persisted. The backup file contains encrypted event payloads and metadata; it does not contain the encryption key.

## PostgreSQL

See `migrations/001_initial.sql`. `builda_ledger_heads` serializes writes per owner. `builda_events` has per-owner sequence, UUID and idempotency uniqueness. The migration is safe to rerun.

The application currently replays the full owner ledger on each append and report. This is intentionally simple and auditable for the initial single-owner deployment. It is not an infinite-scale architecture; checkpointing can be added later only if it preserves replay equivalence and is covered by tests.

## Known boundaries

- No bank feeds, payment processing, automatic purchasing, settlement, checkout, or customer-facing product recommendations.
- No external supplier lead-time or minimum-order feed. Replenishment quantities remain unavailable until those constraints are explicitly recorded.
- A 30-day stock age triggers a private disposition evaluation, not an alert or automatic markdown.
- A markdown price is never fabricated. The engine reports historic realized price and weighted cost per gram and calculates a break-even floor when the data supports it.
- The six-month sustainable income measure still requires six months of owner-recorded close and reconciliation evidence.
