# Product Catalog, Inventory Units and Pricing

Status: approved product requirements; implementation and runtime acceptance are separate release gates.

## Purpose

Builda needs one coherent product system. The primary capability is a customizable category hierarchy that lets the owner organize products in the way the business actually sells them. Inventory quantities, selling units, pricing and revenue potential belong to each product and must use the same product identity.

The interface remains the private Telegram bot. Do not introduce a Mini App, website dashboard, second database, or unrelated background service.

## 1. Product classification

### Hierarchy

Support a simple, owner-managed hierarchy with up to three levels:

1. Product category / type (for example, Flower, Concentrates, Edibles, Disposables, Accessories).
2. Brand (a child of the product type).
3. Strain or specific product (a child of the brand).

Example:

```text
Flower
└── Brand A
    ├── Blue Dream
    ├── Gelato
    └── Sour Diesel

Concentrates
└── Brand B
    ├── Live Rosin
    └── Wax
```

This is a maximum-three-level structure, not unlimited nesting. The owner can create, rename, reorder, archive and restore categories and child entries. Names are unique among siblings after normalization; the same brand name may exist under different product types.

Different product types may use different labels for the lower levels. For example, Flower → Brand → Strain; Disposables → Brand → Device/Product; Edibles → Brand → Product/Flavor. The data model should preserve the hierarchy without forcing every type to use the word “strain”.

### Classification rules

- Every active product must have a valid top-level category.
- A product may be assigned to a brand and a third-level entry where that structure is used.
- Category hierarchy is customizable by the owner; do not hard-code the sample category names.
- Category and node IDs are stable. Renaming or reordering never breaks product or transaction references.
- Products retain their full classification when archived.
- Archiving a category must not erase its descendants, products, inventory or history.
- A category with products or descendants cannot be destructively deleted. Archive it instead.
- An archived node cannot receive new products or children until restored.
- Moving a node between parents requires explicit confirmation and must preserve its identity.
- Existing products must be migrated or explicitly classified without inventing a category or rewriting historical transactions. Provide an owner-guided legacy classification flow before treating legacy products as fully categorized.

## 2. Product record

A product is a stable inventory identity, not just a display name. It should include:

- Stable product ID.
- Product type/category path.
- Brand and strain/product designation where applicable.
- Display name.
- Optional description and notes.
- Active or archived status.
- Base inventory unit and supported selling units.
- Configurable prices and discount rules.
- Created/updated metadata.

Existing ledger transactions currently identify products by name. Any introduction of stable product IDs must remain backward compatible with historical name-based events. Do not rewrite old ledger events or change the accounting meaning of past transactions. New events should use stable identity where practical while retaining a safe legacy resolution path.

Product edits affect future activity only. A rename, category move or price change must not rewrite historical sale descriptions, purchase costs, inventory movements or reports.

## 3. Inventory quantities and selling units

### Canonical quantity

Store physical inventory in the existing canonical integer-nanogram unit. Never maintain separate independent stock balances for grams, eighths, ounces, etc. Convert all entered quantities to the canonical unit before validating or recording a movement.

For the requested retail weight denominations, use these exact business conversion values:

| Selling unit | Canonical retail weight |
|---|---:|
| Gram (g) | 1 g |
| Eighth | 3.5 g |
| Quarter | 7 g |
| Half | 14 g |
| Ounce (oz) | 28 g |
| Quarter pound (QP) | 112 g |
| Half pound (HP) | 224 g |
| Pound (P) | 448 g |

These are explicit retail package conventions. Do not silently reinterpret the existing engine's physical avoirdupois ounce conversion (28.349523125 g). The implementation must distinguish a retail ounce package (28 g) from a physical ounce measurement. Existing historical gram/ounce transactions must retain their current interpretation.

### Selling-unit configuration

- Each product can enable only the selling units it actually offers.
- Each enabled unit has a configured package weight in canonical grams.
- Default denominations above are provided for weight-based products.
- The owner can disable a denomination or configure a different package size where appropriate.
- A sale entered as an enabled package unit deducts its exact configured canonical weight.
- The system must reject sales exceeding available stock.
- Inventory remains one canonical balance; package counts are derived from available weight.
- Quantity precision and conversions must use integer/decimal-safe arithmetic. No binary floating-point arithmetic for ledger quantities or money.

The weight denominations are not forced onto non-weight products. Other product types can use suitable units (for example, each, pack or unit) in a later compatible extension.

## 4. Configurable pricing

Each product has its own pricing configuration. Pricing must not be hard-coded globally or assumed to be a single price per gram.

Support:

- Independently configured prices for each enabled selling unit.
- A configurable base price and suggested prices derived from it.
- Manual per-unit price overrides.
- Enable/disable controls for selling units.
- Effective-price preview before a sale is recorded.
- Historical price snapshots on each sale.
- Optional default price templates at category level, applied only when creating a product or explicitly applying a template.

A change to a category default must never silently overwrite a product's existing manual price.

Money remains integer USD cents in the domain engine. User-entered decimal amounts must be validated and converted using existing money rules.

## 5. Quantity discounts and promotions

Support configurable quantity pricing without requiring a discount:

- Quantity thresholds and corresponding fixed prices or discount percentages.
- Product-specific discount rules.
- Optional category-level templates for new products.
- Explicit precedence between package price, quantity discount and manual override.
- A clear effective price shown before the transaction is committed.
- Optional promotional price with start and end dates.
- No automatic stacking of package pricing, quantity discounts and promotions unless the owner explicitly configures a stacking rule.

The final charged price is recorded on the sale event. Future pricing changes must not alter historical sales.

## 6. Amount on hand and stock views

Product details and inventory views should show:

- Amount on hand in grams and the product's configured display unit.
- Equivalent available package counts for enabled selling units.
- Inventory carrying cost using the existing weighted-average costing engine.
- Cost per canonical gram where supported by the existing cost data.
- Recent purchases and sales.
- Stock movement history.
- Current selling prices by enabled unit.
- Archived status where relevant.

All inventory movements continue through the existing ledger and accounting validation. Catalog metadata must not directly mutate stock or accounting balances.

## 7. Projected revenue

Projected revenue is an estimate, not recorded revenue and not inventory carrying value.

For a selected selling-unit mix:

`Projected revenue = sum(package quantity × configured package price)`

The system must not imply there is one objectively correct projected revenue figure when the owner has not specified how remaining inventory will be sold.

Show:
- Revenue potential by enabled package size.
- Maximum theoretical revenue under clearly stated assumptions.
- An optional owner-configured sales mix for a blended estimate.
- The assumed mix and price schedule alongside the estimate.
- A clear “not enough pricing data” state when prices are missing.

Do not double-count stock by calculating the full remaining balance independently at every package size and summing those scenarios. Package-size scenarios are alternatives, not additive revenue.

Projected revenue is not profit. Do not subtract cost and label the result revenue; if margin estimates are shown, identify the assumptions and use the existing weighted-average cost basis.

## 8. Telegram experience

Keep the existing inline-keyboard and private-chat interaction model.

Products section:
- Browse products
- Add product
- Categories
- Archived products

Category management:
- Add category / child
- Rename
- Reorder
- View products
- Archive / restore

Product creation should be a short guided flow:
1. Select or create the top-level category.
2. Select or create the brand/child category when applicable.
3. Select or create the specific product/strain when applicable.
4. Enter product details.
5. Configure enabled selling units and prices (allow saving a product with prices to configure later only if no sale can be made until valid pricing exists).
6. Review and confirm.

Product detail:
- Classification path.
- Amount on hand.
- Inventory cost.
- Selling units and prices.
- Projected revenue with assumptions.
- Edit, stock history, pricing, archive/restore.

UX requirements:
- One clear action per screen.
- Back and Cancel controls.
- Confirm category moves and archive operations.
- Edit existing Telegram messages rather than flooding the chat.
- Preserve unfinished input where practical.
- Clear validation messages; never silently discard an entered value.
- No Mini App.

## 9. Accounting and compatibility invariants

- Category operations never change stock, cost, revenue, cash or liabilities.
- Product metadata edits never change historical transactions.
- Price changes affect future sales only.
- Every sale continues to be validated against canonical available stock.
- Sale revenue remains the actual amount charged, not a recomputed current catalog price.
- Inventory costing remains the existing weighted-average method.
- Historical event replay must produce the same financial outputs as before the catalog feature.
- Archiving a product does not erase remaining inventory or transaction history. Define and test the policy for selling down archived stock; do not silently make existing stock inaccessible.
- All new state must be represented in the existing immutable event ledger and survive encrypted backup/restore.
- PostgreSQL remains the sole production persistence layer.

## 10. Migration and legacy products

The current ledger has name-based product events and may contain products without categories or catalog prices.

Migration must:
- Preserve every existing event and its original meaning.
- Build a deterministic mapping from legacy product names to stable catalog identities.
- Mark legacy products as needing classification rather than assigning an invented business category.
- Provide an owner workflow to classify them.
- Keep existing inventory and reports available during classification.
- Prevent new catalog product creation without required classification.
- Define whether an unclassified legacy product can continue to be sold during the transition; if allowed, label it clearly and require owner classification before it can use new catalog features.
- Never silently change historical gram/ounce conversion behavior.

## 11. Required tests

### Category/catalog domain
- Create, rename, reorder, archive and restore nodes.
- Enforce maximum hierarchy depth and valid parent relationships.
- Enforce sibling-name uniqueness while allowing same names under different parents.
- Stable IDs survive rename and move.
- Products require a top-level category.
- Archived categories cannot accept new children/products.
- Existing product classification survives archive/restore.
- Legacy products remain replayable and can be classified without changing accounting results.

### Inventory and units
- Verify every listed retail denomination converts to its exact configured gram weight.
- Verify retail ounce (28g) is not confused with physical ounce (28.349523125g).
- Test fractional grams and package quantities at precision boundaries.
- Test stock deductions, insufficient stock and repeated/idempotent Telegram updates.
- Verify category and metadata changes never alter stock or cost.

### Pricing
- Per-unit prices, base-price suggestions and manual overrides.
- Quantity thresholds and fixed/percentage discounts.
- Promotion windows and precedence.
- No unintended discount stacking.
- Historical sale price remains unchanged after future edits.
- Money remains exact to integer cents.

### Revenue estimates
- Package-size alternatives do not double-count inventory.
- Mixed package calculations never exceed available stock.
- Missing prices are reported as unknown.
- Sales-mix assumptions are visible and reproducible.
- Revenue and profit are not conflated.

### Runtime, persistence and recovery
- Telegram create/browse/edit/archive/restore flows.
- Back, cancel, invalid input and owner-only restrictions.
- Atomic append and idempotency.
- PostgreSQL replay parity.
- Encrypted backup and restore include catalog state.
- Existing test suite remains green.

## 12. Out of scope

- Unlimited-depth category trees.
- Multiple warehouses or locations.
- Supplier marketplace or automated purchasing.
- Barcode scanning, SKU/variant matrices or customer checkout.
- Automatic repricing based on external market data.
- Website dashboard or Telegram Mini App.
- Replacing the accounting engine or introducing a second database.

## Release gates

This document records the approved target behavior. It does not mean the feature is implemented. Release requires code, migrations if needed, domain/runtime/PostgreSQL tests, documentation, CI, review and staging acceptance. Do not merge based solely on a specification commit or compilation.
