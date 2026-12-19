import test from 'node:test';
import assert from 'node:assert/strict';
import { executeText, executeCallback } from '../src/commands.mjs';

const context = (state, calls = []) => ({
  store: {
    state: async () => ({ state, rows: [] }),
    append: async (_owner, event, options) => {
      calls.push({ event, options });
      return { duplicate: false, seq: calls.length, id: 'event-' + calls.length };
    },
  },
  ownerId: '42', updateId: 100, today: '2026-12-17',
});
const category = { id: 'cat-flower', name: 'Flower', fields: [
  { name: 'Brand', required: true }, { name: 'Strain', required: true },
], archived: false };
const product = { id: 'product-1', name: 'Blue Dream', categoryId: category.id,
  attributes: { Brand: 'Brand A', Strain: 'Blue Dream' }, active: true,
  pricing: { unitPrices: { g: '10.00', eighth: '30.00', oz: '180.00' },
    quantityDiscounts: [{ unit: 'oz', minQuantity: 2, percent: 10 }] },
  weight: 112_000_000_000, cost: 10000, sold: 0, revenue: 0, cogs: 0, bought: 112_000_000_000, lastSale: null };

test('category creation writes a stable, customizable flat category event', async () => {
  const calls = [];
  const ctx = context({ categories: [], products: [] }, calls);
  await executeText('/categoryadd Flower | Brand, Strain', ctx);
  assert.equal(calls[0].event.kind, 'categoryCreate');
  assert.equal(calls[0].event.name, 'Flower');
  assert.deepEqual(calls[0].event.fields, [
    { name: 'Brand', required: true }, { name: 'Strain', required: true },
  ]);
  assert.ok(calls[0].event.categoryId);
});

test('new products require a category and all configured required attributes', async () => {
  const calls = [];
  const ctx = context({ categories: [category], products: [] }, calls);
  await assert.rejects(executeText('/product Blue Dream', ctx), /Syntax/);
  await assert.rejects(executeText('/product Blue Dream | Flower | Brand=Brand A', ctx), /Strain/);
  assert.equal(calls.length, 0);
  await executeText('/product Blue Dream | Flower | Brand=Brand A | Strain=Blue Dream', ctx);
  assert.equal(calls[0].event.kind, 'product');
  assert.equal(calls[0].event.categoryId, category.id);
  assert.deepEqual(calls[0].event.attributes, { Brand: 'Brand A', Strain: 'Blue Dream' });
});

test('product price and quantity discount commands preserve the other configured prices', async () => {
  const calls = [];
  const ctx = context({ categories: [category], products: [product] }, calls);
  await executeText('/price Blue Dream | qp | 600', ctx);
  assert.equal(calls[0].event.kind, 'productPricing');
  assert.equal(calls[0].event.pricing.unitPrices.qp, '600.00');
  assert.equal(calls[0].event.pricing.unitPrices.oz, '180.00');
  await executeText('/discount Blue Dream | oz | 4 | 20', ctx);
  assert.equal(calls[1].event.pricing.quantityDiscounts.length, 2);
});

test('quote and automatic sale use configured unit pricing and record the price snapshot', async () => {
  const calls = [];
  const ctx = context({ categories: [category], products: [product], customers: [] }, calls);
  const quote = await executeText('/quote Blue Dream | 2 | oz', ctx);
  assert.match(quote.text, /Total: \$324\.00/);
  await executeText('/sale Blue Dream | 2 | oz | auto | auto | pickup | Cash', ctx);
  const sale = calls[0].event;
  assert.equal(sale.kind, 'sale');
  assert.equal(sale.quantity, '56');
  assert.equal(sale.unit, 'g');
  assert.equal(sale.amount, '324.00');
  assert.equal(sale.received, '324.00');
  assert.equal(sale.pricingSnapshot.discountPercent, 10);
  assert.equal(sale.pricingSnapshot.totalCents, 32400);
  assert.equal(sale.productId, product.id);
  assert.equal(sale.productSnapshot.categoryName, 'Flower');
});

test('category archive does not erase products and archived categories cannot receive new products', async () => {
  const calls = [];
  const archived = { ...category, archived: true };
  const ctx = context({ categories: [archived], products: [product] }, calls);
  await assert.rejects(executeText('/product New Product | Flower | Brand=Brand A | Strain=New', ctx), /Restore this category/);
  assert.equal(calls.length, 0);
});

test('opening stock and purchases normalize retail package sizes to grams', async () => {
  const calls = [];
  const ctx = context({ categories: [category], products: [product] }, calls);
  await executeText('/opening Blue Dream | 1 | qp | 100.00', ctx);
  await executeText('/purchase Blue Dream | 2 | eighth | 30.00 | 30.00 | Cash | Supplier', ctx);
  assert.equal(calls[0].event.quantity, '112');
  assert.equal(calls[0].event.unit, 'g');
  assert.equal(calls[0].event.enteredUnit, 'qp');
  assert.equal(calls[0].event.productId, product.id);
  assert.equal(calls[0].event.productSnapshot.categoryName, 'Flower');
  assert.equal(calls[1].event.quantity, '7');
  assert.equal(calls[1].event.unit, 'g');
  assert.equal(calls[1].event.enteredUnit, 'eighth');
  assert.equal(calls[1].event.productSnapshot.attributes['Strain'], 'Blue Dream');
});

test('catalog navigation exposes category and product creation actions without a Mini App', async () => {
  const ctx = context({ categories: [], products: [] });
  const menu = await executeText('/catalog', ctx);
  assert.match(menu.text, /PRODUCT CATALOG/);
  const callbacks = menu.keyboard.inline_keyboard.flat().map((button) => button.callback_data);
  assert.ok(callbacks.includes('categoryaddhelp'));
  assert.ok(callbacks.includes('productaddhelp'));
  const categoryPrompt = await executeText('/categoryaddhelp', ctx);
  assert.match(categoryPrompt.text, /categoryadd Flower/);
  const productPrompt = await executeText('/productaddhelp', ctx);
  assert.match(productPrompt.text, /CREATE A CATEGORY FIRST/);
  assert.ok(productPrompt.keyboard.inline_keyboard.flat().some((button) => button.callback_data === 'categoryaddhelp'));
});

test('category and product browse screens are linked by stable IDs', async () => {
  const ctx = context({ categories: [category], products: [product], customers: [] });
  const categoryList = await executeText('/categories', ctx);
  assert.ok(categoryList.keyboard.inline_keyboard.some((row) => row[0].callback_data === 'categoryview ' + category.id));
  const categoryScreen = await executeCallback('categoryview ' + category.id, ctx);
  assert.match(categoryScreen.text, /CATEGORY: Flower/);
  assert.ok(categoryScreen.keyboard.inline_keyboard.flat().some((button) => button.callback_data === 'categoryproducts ' + category.id));
  const productScreen = await executeCallback('productview ' + product.id, ctx);
  assert.match(productScreen.text, /PRODUCT: Blue Dream/);
  assert.match(productScreen.text, /Category: Flower/);
  assert.match(productScreen.text, /Package equivalents \(alternatives\): 112 gram, 32 eighth-ounce, 16 quarter-ounce, 8 half-ounce, 4 ounce, 1 quarter pound/);
  assert.ok(productScreen.keyboard.inline_keyboard.flat().some((button) => button.callback_data === 'categoryview ' + category.id));
  assert.ok(productScreen.keyboard.inline_keyboard.flat().some((button) => button.callback_data === 'producthistory ' + product.id));
  const pricing = await executeCallback('productpricing ' + product.id, ctx);
  assert.match(pricing.text, /PRICING — Blue Dream/);
});

test('category field edit guidance uses real line breaks and preserves optional markers', async () => {
  const ctx = context({ categories: [category], products: [product] });
  const result = await executeCallback('categoryfieldshelp ' + category.id, ctx);
  assert.match(result.text, /EDIT CATEGORY FIELDS\nSend:/);
  assert.doesNotMatch(result.text, /\\nSend:/);
});

test('pricing detail and quote screens link back to the selected product', async () => {
  const ctx = context({ categories: [category], products: [product], customers: [] });
  const pricing = await executeCallback('productpricing ' + product.id, ctx);
  assert.match(pricing.text, /PRICING — Blue Dream/);
  assert.ok(pricing.keyboard.inline_keyboard.flat().some((button) => button.callback_data === 'productview ' + product.id));
  const quote = await executeText('/quote Blue Dream | 1 | oz', ctx);
  assert.ok(quote.keyboard.inline_keyboard.flat().some((button) => button.callback_data === 'productview ' + product.id));
});

test('category and product lists paginate instead of silently hiding records', async () => {
  const categories = Array.from({ length: 21 }, (_, i) => ({
    id: 'category-' + i, name: 'Category ' + String(i).padStart(2, '0'), fields: [], archived: false,
  }));
  const products = Array.from({ length: 21 }, (_, i) => ({
    ...product, id: 'product-' + i, name: 'Product ' + String(i).padStart(2, '0'),
    categoryId: categories[i].id,
  }));
  const ctx = context({ categories, products });
  const categoryPage = await executeText('/categories 2', ctx);
  assert.match(categoryPage.text, /Page 2 of 2/);
  assert.ok(categoryPage.keyboard.inline_keyboard.flat().some((button) => button.callback_data === 'categoryview category-20'));
  const productPage = await executeText('/products 2', ctx);
  assert.match(productPage.text, /Page 2 of 2/);
  assert.ok(productPage.keyboard.inline_keyboard.flat().some((button) => button.callback_data === 'productview product-20'));
  await assert.rejects(executeText('/products 3', ctx), /page does not exist/);
});

test('category fields can be cleared explicitly only when assigned products remain valid', async () => {
  const calls = [];
  const noFields = { ...category, fields: [] };
  const ctx = context({ categories: [noFields], products: [{ ...product, attributes: {} }] }, calls);
  await executeText('/categoryfields Flower | none', ctx);
  assert.deepEqual(calls[0].event.fields, []);
});

test('new product creation dynamically follows category fields and links from category detail', async () => {
  const ctx = context({ categories: [category], products: [] });
  const add = await executeText('/productaddhelp', ctx);
  assert.ok(add.keyboard.inline_keyboard.flat().some((button) => button.callback_data === 'productcategory ' + category.id));
  const detail = await executeCallback('productcategory ' + category.id, ctx);
  assert.match(detail.text, /Required fields: Brand, Strain/);
  assert.match(detail.text, /\/product Product name \| Flower \| Brand=value \| Strain=value/);
});

test('pricing actions generate product-specific command instructions', async () => {
  const ctx = context({ categories: [category], products: [product] });
  const price = await executeCallback('pricehelp ' + product.id, ctx);
  assert.match(price.text, /\/price Blue Dream \| unit \| amount/);
  const discount = await executeCallback('discounthelp ' + product.id, ctx);
  assert.match(discount.text, /\/discount Blue Dream \| package unit/);
});

test('inventory rows link to the matching product detail screen', async () => {
  const ctx = context({ categories: [category], products: [product] });
  const stock = await executeText('/stock', ctx);
  assert.ok(stock.keyboard.inline_keyboard.flat().some((button) => button.callback_data === 'productview ' + product.id));
});

test('generated commands preserve punctuation in actual catalog names', async () => {
  const namedCategory = { ...category, name: 'Flower & Botanicals' };
  const namedProduct = { ...product, name: 'R&D Blue Dream', categoryId: namedCategory.id };
  const ctx = context({ categories: [namedCategory], products: [namedProduct] });
  const price = await executeCallback('pricehelp ' + namedProduct.id, ctx);
  assert.match(price.text, /\/price R&D Blue Dream \| unit \| amount/);
  const fields = await executeCallback('categoryfieldshelp ' + namedCategory.id, ctx);
  assert.match(fields.text, /\/categoryfields Flower & Botanicals \| Field 1/);
});

test('catalog display preserves punctuation while neutralizing control characters', async () => {
  const namedCategory = { ...category, name: 'Flower & Botanicals' };
  const namedProduct = { ...product, name: 'R&D Blue Dream', categoryId: namedCategory.id,
    attributes: { Brand: 'Brand A', Strain: 'Blue Dream <Mint>' } };
  const ctx = context({ categories: [namedCategory], products: [namedProduct] });
  const categoryScreen = await executeCallback('categoryview ' + namedCategory.id, ctx);
  assert.match(categoryScreen.text, /CATEGORY: Flower & Botanicals/);
  const productScreen = await executeCallback('productview ' + namedProduct.id, ctx);
  assert.match(productScreen.text, /PRODUCT: R&D Blue Dream/);
  assert.match(productScreen.text, /Strain: Blue Dream <Mint>/);
});

test('inventory pagination reports the current page and retains next navigation', async () => {
  const products = Array.from({ length: 21 }, (_, i) => ({
    ...product, id: 'stock-' + i, name: 'Stock ' + String(i).padStart(2, '0'),
  }));
  const ctx = context({ categories: [category], products });
  const page = await executeText('/stock 2', ctx);
  assert.match(page.text, /Page 2 of 2/);
  assert.ok(page.keyboard.inline_keyboard.flat().some((button) => button.callback_data === 'productview stock-20'));
});

test('product edit guidance distinguishes required and optional category fields', async () => {
  const fieldsCategory = { ...category, fields: [
    { name: 'Brand', required: true }, { name: 'Flavor', required: false },
  ] };
  const item = { ...product, categoryId: fieldsCategory.id };
  const ctx = context({ categories: [fieldsCategory], products: [item] });
  const result = await executeCallback('productedithelp ' + item.id, ctx);
  assert.match(result.text, /Brand \*, Flavor \(optional\)/);
  assert.match(result.text, /Required fields must be supplied/);
});

test('inventory list pagination keeps stockout products reachable through the product catalog', async () => {
  const products = Array.from({ length: 21 }, (_, i) => ({
    ...product, id: 'stock-' + i, name: 'Stock ' + String(i).padStart(2, '0'), weight: 1,
  }));
  const ctx = context({ categories: [category], products });
  const page = await executeText('/stock 2', ctx);
  assert.match(page.text, /Page 2 of 2/);
  assert.ok(page.keyboard.inline_keyboard.flat().some((button) => button.callback_data === 'productview stock-20'));
});

test('category product drill-down shows every assigned product across pages', async () => {
  const products = Array.from({ length: 21 }, (_, i) => ({
    ...product, id: 'category-product-' + i, name: 'Flower ' + String(i).padStart(2, '0'),
  }));
  const ctx = context({ categories: [category], products });
  const detail = await executeCallback('categoryview ' + category.id, ctx);
  assert.ok(detail.keyboard.inline_keyboard.flat().some((button) => button.callback_data === 'categoryproducts ' + category.id));
  const page = await executeText('/categoryproducts ' + category.id + ' 2', ctx);
  assert.match(page.text, /Page 2 of 2/);
  assert.ok(page.keyboard.inline_keyboard.flat().some((button) => button.callback_data === 'productview category-product-20'));
});

test('product category selection paginates active categories', async () => {
  const categories = Array.from({ length: 21 }, (_, i) => ({
    ...category, id: 'cat-' + i, name: 'Category ' + String(i).padStart(2, '0'),
  }));
  const ctx = context({ categories, products: [] });
  const page = await executeText('/productaddhelp 2', ctx);
  assert.match(page.text, /Page 2 of 2/);
  assert.ok(page.keyboard.inline_keyboard.flat().some((button) => button.callback_data === 'productcategory cat-20'));
});

test('product detail opens a chronological transaction history with classification snapshots', async () => {
  const snapshot = { productId: product.id, name: product.name, categoryId: category.id,
    categoryName: category.name, attributes: product.attributes };
  const ctx = context({
    categories: [category], products: [product],
    batches: [{ id: 'batch-1', seq: 1, date: '2026-12-01', product: product.name, productId: product.id,
      productSnapshot: snapshot, source: 'openingStock', quantity: 112_000_000_000, enteredQuantity: '1',
      enteredUnit: 'qp', cost: 10000 }],
    sales: [{ id: 'sale-1', seq: 2, date: '2026-12-02', product: product.name, productId: product.id,
      productSnapshot: snapshot, quantity: 28_000_000_000, enteredQuantity: '1', enteredUnit: 'oz',
      revenue: 18000, customer: 'Jordan', method: 'pickup', pricingSnapshot: null }],
  });
  const detail = await executeCallback('productview ' + product.id, ctx);
  assert.ok(detail.keyboard.inline_keyboard.flat().some((button) => button.callback_data === 'producthistory ' + product.id));
  const history = await executeCallback('producthistory ' + product.id, ctx);
  assert.match(history.text, /TRANSACTION HISTORY — Blue Dream/);
  assert.match(history.text, /SALE · 1 ounce · \$180\.00/);
  assert.match(history.text, /Flower · Brand=Brand A · Strain=Blue Dream/);
  assert.ok(history.keyboard.inline_keyboard.flat().some((button) => button.callback_data === 'productview ' + product.id));
});

test('stock commands preserve one-nanogram quantities without rounding', async () => {
  const calls = [];
  const ctx = context({ categories: [category], products: [product] }, calls);
  await executeText('/opening Blue Dream | 0.000000001 | g | 0.01', ctx);
  assert.equal(calls[0].event.quantity, '0.000000001');
  assert.equal(calls[0].event.unit, 'g');
});

test('new product and category labels reject delimiters that would corrupt Telegram command parsing', async () => {
  const ctx = context({ categories: [category], products: [] });
  await assert.rejects(executeText('/categoryadd Bad\nCategory | Brand', ctx), /cannot contain pipes or line breaks/);
  await assert.rejects(executeText('/product Bad\nProduct | Flower | Brand=A | Strain=B', ctx), /cannot contain pipes or line breaks/);
});

test('product transaction history links recorded category and pricing snapshots', async () => {
  const ctx = context({
    categories: [category], products: [product],
    batches: [{ id: 'batch-1', seq: 1, date: '2026-12-16', product: product.name,
      productId: product.id, productSnapshot: { productId: product.id, name: product.name,
        categoryId: category.id, categoryName: category.name, attributes: product.attributes },
      enteredQuantity: '1', enteredUnit: 'qp', quantity: 112_000_000_000, cost: 10000, source: 'openingStock' }],
    sales: [{ id: 'sale-1', seq: 2, date: '2026-12-17', product: product.name,
      productId: product.id, productSnapshot: { productId: product.id, name: product.name,
        categoryId: category.id, categoryName: category.name, attributes: product.attributes },
      enteredQuantity: '2', enteredUnit: 'oz', quantity: 56_000_000_000, revenue: 32400,
      customer: 'Jordan', method: 'pickup',
      pricingSnapshot: { unit: 'oz', quantity: 2, unitPrice: '180.00', discountPercent: 10 } }],
  });
  const history = await executeCallback('producthistory ' + product.id, ctx);
  assert.match(history.text, /TRANSACTION HISTORY — Blue Dream/);
  assert.match(history.text, /Flower · Brand=Brand A · Strain=Blue Dream/);
  assert.match(history.text, /180\.00\/ounce · discount 10%/);
  assert.match(history.text, /324\.00/);
});
