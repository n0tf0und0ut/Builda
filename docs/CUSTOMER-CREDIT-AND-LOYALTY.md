# Customer Credit and Loyalty Program Requirements

**Status:** Runtime implementation merged to main; GitHub Actions passed 48/48 tests on the branch and merged main. Live staging acceptance remains required. The fixed reward amount remains owner-approved configuration, not a preselected value.  
**Scope:** Builda's owner-operated, Telegram-first business system.

This document consolidates the owner's customer-credit, loyalty, fairness, and profitability decisions. It is the source of truth for implementation and acceptance tests.

## 1. Business rules that remain in force

- No customer refunds. Value returned to a customer is issued as customer credit.
- No product returns and no return-to-stock workflow for new transactions.
- No partial customer payments. A sale must be fully settled at the time it is recorded.
- Supplier purchases may still be partially paid and create payables; the customer-payment rule does not silently change supplier accounting.
- Assets do not depreciate. Their recorded value remains unchanged unless explicitly adjusted or disposed of.
- Historical refund/return records must remain readable and auditable during migration; rejecting new operations must not corrupt historical replay.
- Customer records are business CRM/history records, not customer-facing accounts.

## 2. Customer credit

### 2.1 Credit sources

Builda must distinguish at least these credit types:

1. **Sale-related credit:** Issued instead of a refund. It is tied to the original sale and customer. It reduces the sale's recognized revenue through a contra-revenue account and creates a customer-credit liability. It does not send cash out and does not restore inventory or reverse COGS because physical returns are not accepted.
2. **Goodwill credit:** Issued independently of a sale. It records a goodwill/customer-service expense and creates a customer-credit liability.

### 2.2 Credit ledger and use

- Maintain an auditable per-customer ledger of issuance, source, reason, original amount, applications, reversals/corrections, and remaining balance.
- Cap cumulative sale-related credit against the source sale's original fully settled amount. Every issuance references the source sale; the sum of all sale-related credit issued against that sale must never exceed its original settled amount, regardless of whether earlier credit was spent. Corrections cannot erase issued credit silently; any resulting excess becomes an explicit owner-reviewed exception.
- Never allow credit to be over-applied or silently transferred between customers.
- Applying customer credit to a new sale reduces the customer-credit liability; it is not a cash receipt.
- A sale settled using customer credit must still record its full sale revenue and COGS.
- No partial customer settlement: at sale completion, the full amount due must be settled using permitted tender(s). A mix of customer credit and cash may settle the full amount, but no unpaid remainder or receivable is created for a new sale.
- Loyalty reward credit cannot be combined with other customer credit on the same order.
- Credit is not cash, cannot be cashed out, and is not transferable.

## 3. Loyalty program: universal entitlement

### 3.1 Earning stamps

- Every completed, fully settled order with a final eligible order total of **$100.00 or more** earns exactly **one stamp**.
- $100.00 qualifies; $99.99 does not.
- Order size above the threshold does not increase stamps: one qualifying order = one stamp.
- Ten stamps earn one reward-credit entitlement. Any remainder carries forward: 11 stamps = one reward plus one stamp; 20 stamps = two rewards.
- Only a named customer can earn stamps, and the ledger must bind the program to an immutable internal `customerId`, not a free-form display name. Display names are not unique identifiers.
- Customer identity matching must normalize whitespace and case for duplicate detection. Creating a second display-name variant must not create a second loyalty identity or reset a customer's stamps. Merging two real customer identities requires an explicit owner-approved, audited action; do not merge distinct people based only on similar names.
- A sale must be fully settled to qualify. Customer credit used as a permitted tender counts toward settlement; an unpaid or partially settled sale does not qualify.
- A single real-world order may contain multiple sale-line records, but all lines must share one stable `orderId` and collectively earn at most one stamp. A different event ID does not make the same order eligible for another stamp. The completed order's aggregate eligible total and settlement status determine qualification.
- **Eligible order total** means the merchandise subtotal after item-level discounts and valid sale adjustments, before applying any customer credit or loyalty reward. Exclude taxes and delivery charges. This definition applies identically to every customer and every order. A $100.00 eligible merchandise total qualifies; $99.99 does not.
- Use a globally unique, immutable `orderId` shared by every sale line belonging to the same real-world order, bound to exactly one `customerId`. Aggregate eligible merchandise totals across all lines, then award at most one stamp when that order is marked complete and fully settled. Multiple sale events with the same `orderId` cannot earn multiple stamps. Retries must reuse the same order identity.

### 3.2 Permanence, correction, and auditability

- Stamps and earned rewards do not expire.
- Stamps carry over after each ten-stamp conversion.
- Every stamp, conversion, reward issuance, redemption, reversal, and correction must be attributable to its source transaction and timestamp.
- Event replay must be deterministic and idempotent.
- Voiding/correcting a qualifying sale must reverse or recompute its associated stamp and any downstream unredeemed entitlement correctly.
- Do not silently revoke a reward that has already been redeemed. If a historical correction creates a deficit after redemption, record an explicit loyalty adjustment/exception for owner review; never rewrite history invisibly.
- Owner-facing history must show qualifying orders, stamps earned, stamps converted, remaining stamps, rewards earned, issued, redeemed, and adjustments.

## 4. Reward form and redemption

### 4.1 Reward is fixed-value customer credit

- The reward is a fixed dollar amount of customer credit, not a product selected by Builda.
- Every customer receives exactly the same fixed reward amount for each earned reward.
- The customer chooses what to buy; Builda does not personalize the dollar value based on that customer's profitability or purchasing history.
- The reward amount must be established for the whole program before rewards are issued. It is not yet specified in this requirements document. Stamp earning may operate under the published universal rules before the fixed dollar amount is approved. Reward-credit issuance and redemption remain disabled until the owner approves the fixed amount and accounting treatment. Ten stamps still create a permanent earned entitlement; if the amount is not yet approved, Builda records the entitlement count as an unvalued loyalty obligation, prominently reports that its monetary value is unknown, and does not invent a liability amount. When the owner approves the fixed amount, that same amount applies to every outstanding unissued entitlement and all future entitlements.
- Builda must not launch/activate reward issuance until the owner approves a financially supported fixed amount.
- Once approved, the amount is uniform. Changes apply prospectively only and cannot reduce or alter already-earned rewards.

### 4.2 Redemption rules

- Ten stamps create an immediately earned, permanent reward entitlement. Owner approval controls the fixed program-wide amount and administrative issuance of spendable customer credit, not whether the entitlement exists. If a fixed amount is already approved, accrue its face value as a separate loyalty-reward payable and loyalty expense when the tenth stamp is earned. If no amount is approved yet, track the earned entitlement as an unvalued obligation and clearly disclose that monetary liabilities/projections are incomplete. When the amount is approved, recognize all outstanding unissued entitlements at that same fixed amount. On owner-approved issuance, reclassify the payable to the customer's loyalty-credit liability; do not recognize the expense a second time.
- Reward credit never expires.
- Reward credit may be applied only to an order whose pre-credit eligible value is equal to or greater than the reward's face value.
- The remaining amount on that order must be paid in full at the time of sale; no receivable or partial payment is allowed.
- A loyalty reward cannot be combined with existing customer credit or another loyalty reward on the same order.
- No cash conversion, cash refund, transfer to another customer, or stacking multiple loyalty rewards.
- A reward is redeemed once only. Replays and duplicate requests must not double-redeem it.
- Since the reward is credit rather than a product, product-for-product exchange rules do not apply. Customer choice is exercised by choosing the purchase on which the fixed credit is used.

## 5. Fairness requirements

Fairness means equal rules and equal monetary entitlement, not identical product preferences.

- The same earning threshold, stamp count, reward threshold, fixed reward amount, expiration policy, and redemption restrictions apply to every customer.
- No customer-specific stamp multipliers, selective waivers, profitability tiers, or discretionary reward values.
- Personalization may inform owner-facing customer insights, but must not alter loyalty entitlement or fixed reward value.
- Manual adjustments require a reason, actor, timestamp, and immutable audit record.
- Builda should include fairness checks that compare program treatment across customers and flag deviations from the common rules.

## 6. Profitability and financial-goal protection

Profit is a core business objective. The loyalty program must not be designed as an isolated marketing feature that undermines the business's ability to reach its financial goals.

### 6.1 Set the fixed reward amount using business-wide economics

Before activation, Builda must calculate and present defensible reward-value scenarios using actual recorded business data, including:

- Revenue and completed qualifying order history.
- Product-level COGS and gross profit.
- Discounts and other recorded variable costs.
- Operating expenses actually recorded in Builda.
- Debt obligations and scheduled payments.
- Cash position and minimum operating reserve requirements, where configured.
- Existing customer-credit liabilities and already-earned loyalty obligations.
- Historical qualifying-order frequency and expected reward issuance/redemption rates.
- Financial milestone targets of **$2,400, $3,000, and $3,500 in monthly sustainable income**, matching Builda's existing `summary.sustainable` milestone metric. They are not revenue, cash-balance, or gross-profit targets.

Do not treat revenue, gross profit, cash, and distributable profit as interchangeable. Gross profit is not net profit; accounting profit is not necessarily available cash.

### 6.2 Scenario analysis and recommendation

Builda must model candidate fixed reward amounts and show:

- Estimated reward liability created per ten qualifying orders.
- Expected reward issuance/redemption cost under clearly stated assumptions.
- Effect on gross margin and recorded net operating results.
- Effect on cash availability and reserves.
- Effect on the projected time to reach each financial milestone.
- Sensitivity to different order volumes, margins, and redemption rates.
- Data coverage, missing inputs, and confidence/uncertainty.

Recommend a fixed amount only when the data supports it. If records are insufficient, say so and identify the missing data rather than inventing a number or assuming an arbitrary revenue percentage.

The selected amount must be uniform across customers. Profitability may determine the program-wide amount before launch, but may never determine an individual customer's entitlement.

### 6.3 Ongoing monitoring

- Track earned-but-unissued reward entitlements and issued-but-unredeemed credit as separate obligations.
- Track redeemed loyalty credit separately from ordinary goodwill and sale-related customer credit.
- Report loyalty program economics alongside progress toward the financial milestones.
- Alert the owner when observed costs, redemption rates, or margin changes make the program materially less sustainable than the approved scenario.
- Monitoring must not retroactively change stamps, fixed reward value, or earned entitlements.
- Any proposed program-wide change must be prospective and explicitly approved.

## 7. Owner-facing Telegram experience

Builda remains Telegram-native and owner-operated. No customer-facing portal, website, dashboard, or Mini App is introduced by this specification.

The owner must be able to:

- View a customer's profile, purchase history, credit balance, stamps, and reward status.
- See why an order qualified or did not qualify.
- Review pending reward entitlements and approve issuance.
- Review and approve the fixed program-wide reward amount before activation.
- Inspect reward issuance and redemption history.
- Issue sale-related or goodwill credit with required reason/reference.
- Review profitability scenarios, program performance, and milestone impact.
- Inspect and correct records through an auditable correction workflow.

The customer does not directly control the ledger or approve accounting entries.

## 8. Accounting treatment

- Customer credit is a liability until applied or otherwise validly extinguished.
- Sale-related credit: debit sales returns/allowances (contra-revenue); credit customer-credit liability. No cash outflow, inventory restoration, or COGS reversal.
- Goodwill credit: debit goodwill/customer-service expense; credit customer-credit liability.
- Applying customer credit: debit customer-credit liability; credit the relevant customer-credit tender/clearing account in the sale settlement. Record full sale revenue and COGS independently.
- On the tenth stamp, if the fixed reward amount is approved, debit a separately identifiable loyalty-rewards expense and credit a pending loyalty-reward payable for the fixed face value. If it is not approved, record an unvalued entitlement count and flag financial projections as incomplete rather than inventing a value. When the fixed amount is approved, accrue all outstanding unissued entitlements at that amount. When owner approval issues spendable credit, debit pending loyalty-reward payable and credit the customer's loyalty-credit liability. Applying that credit debits the loyalty-credit liability and credits the sale's settlement/clearing account. This prevents delayed issuance from hiding an earned obligation and prevents double-counting reward expense.
- Redemption: reduce the loyalty-credit liability exactly once when applied to an eligible sale.
- Keep subledger balances reconcilable to the general ledger. No credit may exist only as a display field without balanced journal treatment.

## 9. Required acceptance tests

At minimum, automated tests must cover:

### Stamps and entitlements
- $99.99 earns zero stamps.
- $100.00 earns exactly one stamp.
- $100.01 earns exactly one stamp.
- A much larger order still earns exactly one stamp.
- Ten qualifying orders earn one reward and zero residual stamps.
- Eleven qualifying orders earn one reward and one residual stamp.
- Twenty qualifying orders earn two rewards.
- Unnamed, unpaid, or partially settled orders do not earn stamps.
- Credit-only or mixed-tender orders qualify only when fully settled and otherwise meet the same order rules.
- Duplicate submissions, replay, and correction do not duplicate stamps.
- Two distinct sale-line events with the same `orderId` aggregate to one order and earn at most one stamp.
- Reusing an `orderId` for a different customer or attempting to create a second customer identity through name casing/spacing does not create additional stamps.
- Voids/corrections recompute unredeemed entitlements; redeemed history is never silently erased.

### Credit and redemption
- Sale-related credit creates liability and contra-revenue, with no cash outflow, inventory restoration, or COGS reversal.
- Goodwill credit creates liability and expense.
- Credit is customer-specific and cannot be over-applied or transferred.
- Repeated sale-related credit issuance against one source sale cannot exceed that sale's original settled amount, including after prior credit has been spent.
- Applying credit does not count as cash received.
- A new sale cannot leave an unpaid balance or create a receivable.
- Loyalty reward credit cannot be combined with other customer credit or another reward.
- Reward credit cannot be applied to an order below its face value.
- Remaining order amount must be fully settled.
- Reward issuance and redemption are idempotent.
- Pending earned rewards are accrued as liabilities immediately at the tenth stamp; approval reclassifies the liability without recognizing reward expense twice.

### Fairness and profitability
- All customers receive the same approved fixed reward amount and terms.
- Individual customer profitability never changes stamp earning or reward value.
- Reward amount scenarios use observed business economics and disclose missing data.
- Revenue, gross profit, net operating result, and cash are not conflated.
- The system models effects on all three financial milestones.
- Insufficient data prevents an unsupported reward-amount recommendation or program activation.
- Monitoring can recommend a prospective program change but cannot alter already-earned entitlements.

### Existing business rules
- Supplier partial payments and payables remain supported.
- Asset values remain unchanged unless explicitly adjusted or disposed of.
- Historical refund/return events remain replayable and auditable even if new refund/return commands are disallowed.

## 10. Implementation boundaries and open configuration

This document defines the governing rules. Runtime behavior is summarized in Section 11; production deployment and live Telegram acceptance remain separate release gates.

Before enabling spendable reward credit:
- The owner must review `/rewardreview` and explicitly approve a supported fixed amount using `/rewardvalue amount | reason`. No value is preselected by the software.
- The owner must review all unacknowledged correction exceptions using `/loyalty` and acknowledge each with `/loyaltyadjust entitlement ID | reason`.
- The live Telegram bot and PostgreSQL deployment must pass staging acceptance.

The application does not model taxes or delivery charges as separate sale fields. The amount supplied to `/sale` is therefore the eligible merchandise subtotal after discounts and before customer credit; the owner must exclude tax and delivery charges when entering it. Supplier debt schedules are not currently date-scheduled, so reward review shows outstanding business debt and flags that repayment timing is unknown.

No arbitrary reward amount, profitability percentage, expiration period, or customer-specific exception may be invented to fill these gaps.


## 11. Runtime implementation

The current branch implements the following replayable ledger behavior:

- New customer records receive immutable internal IDs. Name matching uses Unicode normalization, whitespace folding and case folding to prevent duplicate identities created by display-name variations. Sales bind to the resolved customer ID.
- New sales are rejected at the PostgreSQL ledger boundary unless cash received plus one customer-credit application equals the full sale amount. Legacy partial-sale events remain replayable for historical compatibility.
- Each sale line is attached to one order ID. A single-line order closes automatically when no order ID is supplied. Multi-line orders share one order ID and are completed with `/orderclose` or by marking the final sale line `close order yes`. An order must be fully settled and named before it can earn one stamp.
- Qualifying orders earn one stamp, regardless of order value above the threshold. Stamp records preserve order ID, customer ID, date and qualifying subtotal. Ten stamps convert to a permanent reward entitlement with rollover.
- Sale-related and goodwill credits are immutable issuance events with per-customer balances. Sale-related issuance is tied to a fully settled source sale and is cumulatively capped at its original value. A credit application is tied to one credit ID, customer ID and sale line; it reduces the liability and is not counted as cash.
- A credit adjustment is an explicit, reasoned event. Direct corrections to credit issuance, credit adjustment, reward issuance, reward-value approval and loyalty-exception events are rejected. Unused reward credit can be returned to pending payable only in full before redemption.
- Earned but unpriced rewards are recorded as unvalued entitlements. Once a fixed amount is approved, outstanding unissued entitlements are accrued to a separate loyalty-reward payable and loyalty expense. Issuance reclassifies that payable to issued customer-credit liability without a second expense.
- If a correction invalidates an order after its reward has already been issued, the reward credit is preserved, and an explicit unacknowledged loyalty exception is recorded. The owner must acknowledge it with `/loyaltyadjust`; replay does not silently claw back redeemed value.
- Journal entries separately track issued customer-credit liability and pending loyalty-reward payable. Both are included in business equity. Goodwill credits debit expense; sale-related credits debit contra-revenue; applying credit debits the issued liability while the sale records full revenue and COGS.
- `/rewardreview` uses the lower quartile of observed gross profit on qualifying orders, the last-three-month qualifying-order rate, sustainable-income headroom above the $2,400 milestone, configured reserve, available cash and recorded credit liabilities. It reports milestone ceilings, sensitivity to order volume and redemption rates, a trend-based time-to-milestone estimate, fairness checks and missing evidence. It is an evidence-based ceiling, not a forecast or automatic activation.
- Telegram commands: `/creditissue`, `/creditadjust`, `/creditbalance`, `/orderclose`, `/loyalty`, `/rewardreview`, `/rewardvalue`, `/rewardissue`, and `/loyaltyadjust`.

The engine remains deterministic and event-replayed. PostgreSQL stores the encrypted events; no additional mutable balance table is used. This keeps backup, restore and correction behavior on the same source of truth.
