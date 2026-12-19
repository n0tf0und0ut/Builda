# Verified customer identity linking (design, not implemented)

Builda currently creates an immutable ledger identity for Telegram-originated sales.
`src/order-service.mjs` selects usable credits for that identity;
`src/store/postgres.mjs` assigns it again at settlement. Replay validates credit,
sale and entitlement ownership against exact ledger customer IDs. A displayed
Telegram name, a handle, or possession of an order reference is not proof of
ownership. A display-name match must not establish a link.

## Safe initial scope

1. Add a private, owner-initiated, single-use link request, referencing an
   existing manual customer. Give it a cryptographically random, expiring,
   revocable, opaque nonce. Do not put a name, balance or database ID in the
   Telegram deep link. Store no plaintext token. Accept a request only in a
   private Telegram chat and require affirmative consent from the authenticated
   Telegram sender, followed by a separate owner approval. Token possession
   alone never activates a link; obtain an independent identity confirmation
   with the customer before owner approval.
2. Persist one active binding per Telegram actor and per manual customer, scoped
   to the business. Atomically consume the request, lock the ledger head or
   coordinate with the same owner-level lock used at fulfillment, verify both
   sides are still eligible, check historical conflicts, and audit the change.
   Cancelled, expired, replayed, or stale requests must have no effect. Do not
   activate while unresolved orders are in flight for that Telegram identity.
3. Initially block activation if a separate Telegram ledger customer already
   has financial history. Treat it as an explicit conflict requiring a
   separate consolidation design, not an instruction to rename, move,
   recalculate, or automatically combine entries. Historical Telegram order
   records must stay scoped to the Telegram actor and unchanged.
4. Centralize resolution of the effective ledger customer. Both eligible-credit
   selection and fulfillment must use it, and fulfillment must verify the
   binding is unchanged inside its transaction. Use the existing manual
   customer ID for new events only. Never edit a posted event. Require immutable
   link audit events and include pending and active bindings in complete
   operational backup, migration, and restore verification. Expire pending
   requests on restore or suspected compromise.

## Required evidence before activating

Proof includes wrong-account and forwarded-link handling, owner and actor
authorization, expiration, token replay, concurrent claims, conflict with
existing order or financial history, concurrent settlement, correct credit
ownership validation, one loyalty stamp per qualifying order, private order
isolation, audit and backup round-trip, and unchanged pre-link financial
statements.

Safe consolidation is a separate operation: it may associate profiles without
changing the original owners of ledger entries, but combining credit spending
and loyalty eligibility would require specific rules and replay/accounting
tests. No consolidation workflow is available today.
