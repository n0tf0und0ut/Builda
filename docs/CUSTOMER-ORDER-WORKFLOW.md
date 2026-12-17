# Customer Orders and Inventory Reservations

## Scope

Customer ordering is a Telegram experience backed by the existing Builda catalog, customer identities, nanogram inventory ledger, pricing rules and deterministic accounting engine. It must not introduce a second product, pricing, stock or accounting authority.

The customer interface is public-facing Telegram bot interaction. The owner order inbox remains private and owner-authorized. Neither experience uses a Mini App.

## Invariants

1. Physical inventory is the replayed ledger quantity, expressed in nanograms.
2. Active reservations are also expressed in nanograms. Available stock is physical on-hand nanograms minus active reserved nanograms.
3. All retail units (g, eighth, quarter, half, oz, qp, hp and p) are converted through the existing exact quantityInNanograms conversion before validation or persistence. Discrete products, if supported later, require a separate unit dimension and must never be converted to weight.
4. No operation may make available stock negative.
5. No order submission or reservation creates a sale, revenue, cash movement, COGS, journal entry, or loyalty stamp.
6. A sale is posted only through the existing sale event and existing replay validation. Do not change its full-settlement rule or accounting calculations.
7. An order snapshots immutable product ID/name/category, unit, entered quantity, canonical nanograms, unit price, discount calculation, total, and customer identity at submission.
8. Telegram update IDs and order IDs are idempotency keys. Duplicate callbacks, retries, and redelivery must not duplicate orders, reservations, releases, fulfillment, or sales.
9. Archived products, archived categories, unpublished products, and products without an active inventory record or valid configured price cannot be ordered.
10. Owner inventory adjustments, purchases, and sales must be serialized against reservations and must not reduce physical on-hand below active reservations.

## Required transaction model

The current PostgreSQL design stores encrypted ledger events and derives physical inventory by replay. A reservation table alone is insufficient: PostgreSQL cannot enforce a stock check against an encrypted event stream. The implementation therefore needs a transactional, per-owner inventory projection maintained in the same PostgreSQL transaction as ledger appends.

Recommended tables:

- builda_inventory_balances(owner_id, product_id, on_hand_ng, updated_at) with nonnegative check constraints and a composite owner/product primary key.
- builda_order_heads(owner_id, order_id, customer_id, status, expires_at, created_at, updated_at) with unique (owner_id, order_id).
- builda_order_lines(owner_id, order_id, line_no, product_id, product_snapshot, unit, entered_quantity, quantity_ng, price_snapshot, line_total_cents) with immutable submitted snapshots.
- builda_inventory_reservations(owner_id, order_id, product_id, quantity_ng, status, expires_at) with nonnegative quantity and one active reservation per order line.
- Unique idempotency key for customer submission and unique idempotency keys for owner lifecycle transitions.

All quantities use integer nanograms (BIGINT within the engine's supported range); all money uses integer cents. Enforce owner/product foreign keys and status constraints.

## Atomic submit algorithm

Within one PostgreSQL transaction:

1. Lock the owner's ledger head and relevant product inventory projection rows in deterministic product-ID order.
2. Check the Telegram update idempotency key; return the existing order if already processed.
3. Re-read active catalog state and price configuration. Reject archived, unpublished, or missing products.
4. Recompute every line's exact nanograms and price from current catalog rules. Never trust quantities, prices, totals, or availability supplied by Telegram callback data.
5. Calculate available = on_hand_ng - SUM(active reservation quantity_ng) for each product.
6. Reject the entire submission if any line exceeds available stock. Do not partially reserve an order.
7. Persist the order and immutable snapshots, create active reservations, and record the idempotency key.
8. Commit. Only after commit, send the customer the order reference and pending-approval status.

The cart is provisional and does not reserve stock. Every add/increase operation checks current availability for immediate feedback; submission repeats the full check under locks and is authoritative.

## Lifecycle

- pending: submitted, stock reserved, awaiting owner decision.
- accepted: owner approved; reservation remains active.
- processing: preparation started; reservation remains active.
- ready: fulfillment ready; reservation remains active.
- completed: fulfillment and sale reconciliation committed; reservation is consumed exactly once.
- declined / cancelled / expired: reservation released exactly once.

Order status and payment status are distinct. Submission is never payment. The owner records settlement at fulfillment using existing supported account/customer-credit inputs. Since the existing sale engine requires full settlement, the order cannot post its sale until the full settlement is provided. Do not add partial payment behavior by weakening the engine.

## Fulfillment and inventory projection

Fulfillment must atomically:

1. Lock the order, reservation rows, product balance rows, and ledger head.
2. Verify the order is in a fulfillable state and the reservation remains active and unexpired.
3. Append the existing sale event with the original product and pricing snapshots and the owner-entered settlement data.
4. Run normal replay validation.
5. Decrement the inventory projection by exactly the sold nanograms and mark the reservation consumed in the same transaction.
6. Commit.

Do not separately deduct stock both in the reservation layer and the sale engine. The projection is a transactionally maintained index of ledger-derived on-hand stock, not a second inventory authority. Reconciliation must compare the projection with a fresh ledger replay and fail closed on divergence.

## Owner stock changes

Every stock-increasing or stock-decreasing ledger append updates the projection in the same transaction. A stock decrease is rejected if resulting on-hand would be below active reservations. Product archive/unpublish is allowed but immediately prevents new cart additions/submissions; existing reservations remain visible to the owner and must be fulfilled, declined, cancelled, or expired explicitly.

## Expiration

A server-side expiry worker/maintenance pass selects expired pending orders using row locks (FOR UPDATE SKIP LOCKED), transitions each to expired, and releases its reservations in one transaction. Expiration must also be checked synchronously during submission, owner transitions, and fulfillment; correctness cannot depend on the worker running on time. Expiration duration must be configurable and documented.

## Required tests

- Available stock equals on-hand minus active reservations.
- Add-to-cart and cart-increase reject quantities above available.
- Submit revalidates against current inventory and current catalog state.
- Multi-line order reserves all lines or none.
- Simultaneous submissions for the last available stock: at most one succeeds.
- Repeated Telegram update returns the same order and reservation.
- Repeated accept/decline/cancel/expire/fulfill callbacks are idempotent.
- Decline, cancellation and expiry release exactly once.
- Fulfillment consumes the reservation and decrements on-hand exactly once.
- Owner stock reduction below reservations is rejected.
- Cross-unit equivalents compete for the same nanogram balance.
- Archived/unpublished product cannot be ordered.
- Catalog price changes do not rewrite submitted snapshots.
- Order submission and status changes do not create financial events.
- Fulfillment posts one existing fully settled sale; replay, COGS, weighted-average cost, cash, receivables and loyalty remain governed by the existing engine.
- Projection reconciliation detects any drift against ledger replay.