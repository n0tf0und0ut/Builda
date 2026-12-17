# Product catalog, inventory units and pricing

## Design boundary

The catalog is category-first. Product categories are flat and owner-customizable; they are not a nested folder tree. Each category defines its own product fields. This preserves the approved flat-category decision while allowing a category such as **Flower** to define **Brand** and **Strain**, while another category can define **Brand**, **Device**, or **Flavor**.

Classification, inventory and pricing are separate concerns connected by the same immutable product identity:

- **Category** says what kind of product it is.
- **Category fields** describe the product (for example Brand and Strain).
- **Inventory** records the amount on hand and carrying cost.
- **Pricing** defines sellable package prices and quantity discounts.
- **Sales** record the actual amount charged and the pricing snapshot used.

There are no subcategories in this design. If a different category needs different descriptors, configure its fields rather than adding another hierarchy level.

## Categories

- Category names are owner-customizable and unique after Unicode/case/whitespace normalization.
- Every newly created product must belong to one active category.
- Each category can define up to 12 unique fields; configured required fields must be supplied when creating or reclassifying a product. Add a trailing `?` to a field name to make it optional (for example `Brand, Strain, Flavor?`).
- Category fields are customizable. Existing product values are retained when the field list changes; new products must satisfy the current required fields.
- Category IDs are stable. Renaming a category does not detach products.
- Archiving a category does not delete it or alter product assignments. Archived categories cannot receive new products until restored.
- Category archive/restore, rename and field changes are immutable ledger events.

## Products and legacy records

Product names remain the ledger-facing product identity because existing purchase and sale events reference products by name. The product's catalog ID is stable metadata; product names are not renamed in this feature. Reclassifying a product changes its category and attributes, not its historical transactions.

Legacy products created before categories existed remain visible as **Legacy / uncategorized**. Their old events are not rewritten. Assign a category with:

`/productedit Existing product | Category | Field=Value`

New products require a category:

`/product Product name | Category | Field=Value | Field=Value`

Products can be archived and restored. Archiving does not delete stock, carrying cost, purchases, sales or reports. Existing stock can still be sold down; new stock should be added only after restoring the product.

## Retail units and inventory precision

The accounting engine continues to store stock as integer nanograms and money as integer USD cents. Retail package units are converted to grams before an inventory event enters the accounting engine.

| Unit | Grams |
|---|---:|
| g | 1 |
| eighth | 3.5 |
| quarter | 7 |
| half | 14 |
| oz (retail) | 28 |
| qp | 112 |
| hp | 224 |
| p | 448 |

These are retail package conventions, not avoirdupois-ounce conversions. New Telegram catalog commands normalize these units to grams. Historical ledger events containing `unit: "oz"` remain replayed under their original engine conversion; no historical event is rewritten.

## Pricing

Pricing is product-specific and configurable per enabled selling unit. A unit without a configured price is unavailable for automatic quoting.

- `/price Product | unit | amount` sets or changes one unit price.
- `/price Product | unit | off` disables that unit price.
- `/discount Product | unit | minimum quantity | percent` adds or replaces a quantity threshold.
- `/quote Product | quantity | unit` returns a quote.
- `/sale ... | auto | auto ...` uses the configured quote as the sale amount and cash received (after any customer credit).

Discounts are evaluated by package unit and quantity. The strongest single applicable discount is used; discounts do not stack. Manual sale amounts remain supported. Every sale keeps its actual amount and a pricing snapshot when automatic pricing is used. Later price changes do not rewrite previous sales.

Pricing configuration is not an automatic markdown or an instruction to sell. The owner controls prices and confirms each transaction.

## Inventory and projected revenue

Opening stock, purchases and sales accept all retail units above. Each quantity is normalized to grams before it reaches the existing weighted-average costing engine. Cost of goods sold, inventory value, journal entries and financial reports continue to use the existing engine.

The pricing view calculates sell-through capacity and potential revenue separately for each configured package size. These are **alternative scenarios**, not additive figures: the same stock cannot be sold once as grams and again as ounces. A single blended revenue projection is not reported unless a defensible sales mix exists.

Projected revenue is gross sales potential, not profit. It does not deduct carrying cost, expenses, taxes, discounts not configured in the quote, or unsold residual quantities.

## Telegram commands

```text
/categoryadd Flower | Brand, Strain
/categories
/categoryrename Flower | Flower & Botanicals
/categoryfields Flower | Brand, Strain, Cultivar
/categoryarchive Flower
/categoryrestore Flower

/product Blue Dream | Flower | Brand=Brand A | Strain=Blue Dream
/products
/productedit Blue Dream | Flower | Brand=Brand B | Strain=Blue Dream
/productarchive Blue Dream
/productrestore Blue Dream

/price Blue Dream | g | 10.00
/price Blue Dream | eighth | 30.00
/price Blue Dream | oz | 180.00
/discount Blue Dream | oz | 2 | 10
/quote Blue Dream | 2 | oz
/pricing Blue Dream

/opening Blue Dream | 1 | qp | 100.00
/purchase Blue Dream | 2 | oz | 200.00 | 200.00 | Business Cash | Supplier
/sale Blue Dream | 2 | oz | auto | auto | pickup | Business Cash
```

Existing account, customer, credit, loyalty, reporting, backup and correction flows remain in the same ledger. No second database, Mini App, web dashboard or separate accounting model is introduced.
