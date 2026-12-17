import { quantityInNanograms, inventoryUnitsAvailable, gramsStringFromNanograms, RETAIL_UNITS, RETAIL_UNIT_LABELS, parseCategoryFields, validateProductAttributes, validatePricing, quotePrice, projectedRevenueByUnit } from '../builda-catalog.mjs';
import { randomUUID } from 'node:crypto';
import { dayAt, BuildaError } from '../builda-engine.mjs';
import { businessRecommendations, replenishmentAssessment } from './recommendations.mjs';
import { rewardReview } from '../builda-loyalty.mjs';

const parse = (raw) => raw.split('|').map((x) => x.trim());
const amount = (value) => /^\d{1,9}(\.\d{1,2})?$/.test(value);
const moneyCents = (value) => {
  const [whole, fraction = ''] = String(value).split('.');
  return Number(whole) * 100 + Number((fraction + '00').slice(0, 2));
};
const formatCents = (value) => Math.floor(value / 100) + '.' + String(value % 100).padStart(2, '0');
const qty = (value) => /^\d{1,6}(\.\d{1,9})?$/.test(value);
const dollars = (cents) => '$' + (cents / 100).toFixed(2);
const grams = (nanograms) => gramsStringFromNanograms(nanograms) + ' g';
const safe = (x) => String(x ?? '').replace(/[\u0000-\u001F\u007F]/g, ' ');
const customerKey = (x) => String(x ?? '').normalize('NFKC').trim().replace(/\s+/g, ' ').toLocaleLowerCase('en-US');
const findCustomer = (state, value) => state.customers.find((x) => customerKey(x.name) === customerKey(value));
const catalogKey = (value) => String(value ?? '').normalize('NFKC').trim().replace(/\s+/g, ' ').toLocaleLowerCase('en-US');
const findProduct = (state, value) => state.products.find((x) => catalogKey(x.name) === catalogKey(value));
const findCategory = (state, value) => state.categories.find((x) => catalogKey(x.name) === catalogKey(value));
const catalogLabel = (value, kind) => {
  const label = String(value ?? '').trim();
  if (!label || label.length > 100 || /[|\u0000-\u001F\u007F]/.test(label))
    throw new BuildaError(kind + ' must be 1–100 characters and cannot contain pipes or line breaks.');
  return label;
};
const productSnapshotFor = (state, product) => {
  const category = state.categories.find((item) => item.id === product.categoryId);
  return {
    productId: product.id, name: product.name,
    categoryId: product.categoryId ?? null, categoryName: category?.name ?? null,
    attributes: { ...(product.attributes ?? {}) },
  };
};
const parseAttributes = (items) => {
  const attributes = {};
  for (const item of items) {
    const split = item.indexOf('=');
    if (split < 1) throw new BuildaError('Product attributes use Field=Value, for example Brand=Example.');
    const key = item.slice(0, split).trim();
    if (Object.keys(attributes).some((existing) => catalogKey(existing) === catalogKey(key)))
      throw new BuildaError('A product field was entered more than once: ' + key + '.');
    attributes[key] = item.slice(split + 1).trim();
  }
  return attributes;
};
const unitLabel = (unit) => RETAIL_UNIT_LABELS[unit] ?? unit;
const retailQuantity = (quantity, unit) => gramsStringFromNanograms(quantityInNanograms(quantity, unit));


const menu = [
  [{ text: 'Financial summary', callback_data: 'report' }, { text: 'Products & categories', callback_data: 'catalog' }],
  [{ text: 'Inventory', callback_data: 'stock' }],
  [{ text: 'Recommendations', callback_data: 'recommend' }, { text: 'Customers', callback_data: 'customers' }],
  [{ text: 'Replenishment', callback_data: 'replenish' }, { text: 'Credits', callback_data: 'creditbalance' }],
  [{ text: 'Loyalty', callback_data: 'loyalty' }, { text: 'Help', callback_data: 'help' }],
];

export const mainMenu = { inline_keyboard: menu };
export const commandHelp = `BUILDA — PRIVATE OWNER MENU

Quick views
/report — cash, inventory, debt, receivables, payables and equity
/stock — inventory and current carrying cost
/recommend — business-owner recommendations
/replenish — replenishment assessment and missing inputs
/customers — customer purchase history and repeat activity
/customer Name — one customer profile
/creditbalance [customer] — available customer-credit balances and IDs
/loyalty — stamps, permanent rewards and credit balances
/rewardreview — evidence-based fixed reward ceiling and missing inputs
/history — latest ledger entries
/backup — encrypted ledger backup
/restore — then upload a Builda JSON backup

Record activity (use | between fields)
/account Name | business or personal | opening balance
/categoryadd Category name | Field 1, Field 2 (add ? to make a field optional)
/catalog — Products & categories menu
/categories — manage flat, customizable product categories
/categoryrename Existing category | New name
/categoryfields Category | Field 1, Field 2 (use ? for optional fields; use none to clear)
/categoryarchive Category
/categoryrestore Category
/product Product name | Category name | Field=Value | Field=Value
/products — active and archived products
/productedit Product name | Category name | Field=Value | Field=Value
/productarchive Product name
/productrestore Product name
/price Product | unit | price (or off)
/discount Product | unit | minimum quantity | percent
/pricing Product — prices and revenue capacity by selling unit
/quote Product | quantity | unit — calculate the configured price
/newcustomer Name | contact (optional) | note (optional)
/opening Product | quantity | g, eighth, quarter, half, oz, qp, hp or p | total cost
/purchase Product | quantity | g, eighth, quarter, half, oz, qp, hp or p | total cost | amount paid | business account | supplier
/sale Product | quantity | unit | amount or auto | cash received or auto | pickup or delivery | business account | customer | credit ID | credit applied | order ID (optional) | close order yes/no
/orderclose Order-ID — close a multi-line order and award its stamp
/creditissue Customer | sale or goodwill | amount | reason | source sale ID (sale-related only)
/creditadjust Credit-ID | amount | reason — cancel unused customer credit with an audit record
/rewardvalue amount | reason — permanently approve the fixed reward value after /rewardreview
/rewardissue entitlement ID — issue the earned reward as customer credit
/loyaltyadjust entitlement ID | reason — acknowledge a correction-related loyalty exception
/expense Account | category | amount
/inflow Account | amount
/settings business reserve | personal reserve | monthly tax | working capital | personal expenses | business expenses
/void Event-ID | reason

All money is USD. Inventory is stored in nanograms; product quantities accept g, eighth, quarter, half, oz (28g retail), qp, hp and p. Quantity supports up to six decimal places. The bot only accepts private messages from the configured owner. Records are immutable; corrections append a void record and preserve the original.
Example:
/sale Flower | 3.5 | g | 35.00 | 35.00 | pickup | Business Cash | Sam`;

function parseCommand(text) {
  const match = text.trim().match(/^\/([a-z_]+)(?:\s+([\s\S]*))?$/i);
  return match ? { command: match[1].toLowerCase(), raw: match[2] ?? '' } : null;
}

export async function executeText(text, { store, ownerId, updateId, today = dayAt(Date.now()) }) {
  const parsed = parseCommand(text);
  if (!parsed) return { text: 'Use /menu to see the available commands.', keyboard: mainMenu };
  const { command, raw } = parsed;
  const stateResult = () => store.state(ownerId, today);
  const append = async (event) => {
    const result = await store.append(ownerId, event, { requestKey: String(updateId ?? randomUUID()) });
    const details = event.kind === 'sale' ? `\nOrder ID: ${event.orderId}` :
      event.kind === 'creditIssue' ? `\nCustomer credit ID: ${result.id}` :
        event.kind === 'rewardIssue' ? `\nCustomer credit ID: ${result.id}` : '';
    return { text: result.duplicate ? 'That Telegram update was already recorded.' : `Recorded as ledger entry #${result.seq}.${details}`, keyboard: mainMenu };
  };
  const values = parse(raw);
  const requireFields = (n, syntax) => {
    if (values.length < n || values.slice(0, n).some((v) => !v)) throw new BuildaError('Syntax: ' + syntax);
  };
  switch (command) {
    case 'start':
    case 'menu':
      return { text: 'Builda is ready. Select a view or send a command.', keyboard: mainMenu };
    case 'help':
      return { text: commandHelp, keyboard: mainMenu };
    case 'account':
      requireFields(3, '/account Name | business or personal | opening balance');
      if (!['business', 'personal'].includes(values[1]) || !amount(values[2])) throw new BuildaError('Enter a valid account domain and USD amount.');
      return append({ kind: 'account', date: today, name: values[0], domain: values[1], amount: values[2] });
    case 'categoryaddhelp':
      return { text: 'ADD A CATEGORY\nSend: /categoryadd Category name | Field 1, Field 2\nExample: /categoryadd Flower | Brand, Strain\nAdd ? after a field name to make it optional.',
        keyboard: { inline_keyboard: [[{ text: 'Back to catalog', callback_data: 'catalog' }]] } };
    case 'productaddhelp': {
      const { state } = await stateResult();
      const categories = state.categories.filter((category) => !category.archived).sort((a, b) => a.name.localeCompare(b.name));
      if (!categories.length) return { text: 'CREATE A CATEGORY FIRST\nUse /categoryadd Category | Field 1, Field 2. Add ? after a field to make it optional.',
        keyboard: { inline_keyboard: [[{ text: 'Add category', callback_data: 'categoryaddhelp' }, { text: 'Back to catalog', callback_data: 'catalog' }]] } };
      const totalPages = Math.max(1, Math.ceil(categories.length / 20));
      const page = values[0] ? Number(values[0]) : 1;
      if (!Number.isSafeInteger(page) || page < 1 || page > totalPages) throw new BuildaError('Category page does not exist.');
      const shown = categories.slice((page - 1) * 20, page * 20);
      return { text: 'ADD A PRODUCT\nChoose its category first. Builda will show the exact fields required for that category.' +
        (totalPages > 1 ? '\nPage ' + page + ' of ' + totalPages : ''),
        keyboard: { inline_keyboard: [
          ...shown.map((category) => [{ text: safe(category.name).slice(0, 45),
            callback_data: 'productcategory ' + category.id }]),
          ...(page > 1 || page < totalPages ? [[
            ...(page > 1 ? [{ text: 'Previous', callback_data: 'productaddhelp ' + (page - 1) }] : []),
            ...(page < totalPages ? [{ text: 'Next', callback_data: 'productaddhelp ' + (page + 1) }] : []),
          ]] : []),
          [{ text: 'Back to catalog', callback_data: 'catalog' }],
        ] } };
    }
    case 'productcategory': {
      requireFields(1, '/productcategory Category-ID');
      const { state } = await stateResult();
      const category = state.categories.find((item) => item.id === values[0] && !item.archived);
      if (!category) throw new BuildaError('Active category not found.');
      const required = category.fields.filter((field) => field.required);
      const optional = category.fields.filter((field) => !field.required);
      const example = '/product Product name | ' + category.name +
        required.map((field) => ' | ' + field.name + '=value').join('') +
        optional.map((field) => ' | ' + field.name + '=value').join('');
      return { text: 'NEW PRODUCT — ' + safe(category.name) + '\nRequired fields: ' +
        (required.map((field) => field.name).join(', ') || 'None') +
        '\nOptional fields: ' + (optional.map((field) => field.name).join(', ') || 'None') +
        '\nSend a command in this format:\n' + example,
        keyboard: { inline_keyboard: [[{ text: 'Back to categories', callback_data: 'categories' }, { text: 'Back to catalog', callback_data: 'catalog' }]] } };
    }
    case 'categoryadd': {
      requireFields(1, '/categoryadd Category name | Field 1, Field 2 (add ? after a field name to make it optional)');
      const { state } = await stateResult();
      if (findCategory(state, values[0])) throw new BuildaError('That category already exists.');
      const fields = parseCategoryFields(values[1] ? values[1].split(',') : []);
      return append({ kind: 'categoryCreate', date: today, categoryId: randomUUID(), name: categoryName, fields });
    }
    case 'categories': {
      const { state } = await stateResult();
      const rows = state.categories.slice().sort((a, b) => a.name.localeCompare(b.name));
      const totalPages = Math.max(1, Math.ceil(rows.length / 20));
      const page = values[0] ? Number(values[0]) : 1;
      if (!Number.isSafeInteger(page) || page < 1 || page > totalPages) throw new BuildaError('Category page does not exist.');
      const shown = rows.slice((page - 1) * 20, page * 20);
      const keyboard = [
        ...shown.map((category) => [{ text: (category.archived ? 'Archived · ' : '') + safe(category.name).slice(0, 45),
          callback_data: 'categoryview ' + category.id }]),
        ...(page > 1 || page < totalPages ? [[
          ...(page > 1 ? [{ text: 'Previous', callback_data: 'categories ' + (page - 1) }] : []),
          ...(page < totalPages ? [{ text: 'Next', callback_data: 'categories ' + (page + 1) }] : []),
        ]] : []),
        [{ text: 'Add category', callback_data: 'categoryaddhelp' }, { text: 'Back to catalog', callback_data: 'catalog' }],
      ];
      return { text: rows.length ? 'PRODUCT CATEGORIES\n' + shown.map((c) => {
        const count = state.products.filter((p) => p.categoryId === c.id).length;
        return (c.archived ? 'ARCHIVED · ' : '') + safe(c.name) + ' — ' + count + ' product(s)\nFields: ' +
          (c.fields.length ? c.fields.map((field) => field.name + (field.required ? ' *' : '')).join(', ') : 'None');
      }).join('\n') + (totalPages > 1 ? '\nPage ' + page + ' of ' + totalPages : '') :
        'No product categories yet. Create one with /categoryadd Category | Brand, Strain.',
        keyboard: { inline_keyboard: keyboard } };
    }
    case 'categoryproducts': {
      requireFields(1, '/categoryproducts Category-ID page (optional)');
      const { state } = await stateResult();
      const categoryId = raw.trim().split(/\s+/)[0];
      const pageValue = raw.trim().split(/\s+/)[1];
      const category = state.categories.find((item) => item.id === categoryId);
      if (!category) throw new BuildaError('Category not found.');
      const rows = state.products.filter((product) => product.categoryId === category.id).sort((a, b) => a.name.localeCompare(b.name));
      const totalPages = Math.max(1, Math.ceil(rows.length / 20));
      const page = pageValue ? Number(pageValue) : 1;
      if (!Number.isSafeInteger(page) || page < 1 || page > totalPages) throw new BuildaError('Product page does not exist.');
      const shown = rows.slice((page - 1) * 20, page * 20);
      return { text: 'PRODUCTS IN ' + safe(category.name) + '\n' +
        (shown.length ? shown.map((product) => (product.active === false ? 'ARCHIVED · ' : '') + safe(product.name) +
          ' — ' + grams(product.weight)).join('\n') : 'No products assigned to this category.') +
        (totalPages > 1 ? '\nPage ' + page + ' of ' + totalPages : ''),
        keyboard: { inline_keyboard: [
          ...shown.map((product) => [{ text: safe(product.name).slice(0, 45), callback_data: 'productview ' + product.id }]),
          ...(page > 1 || page < totalPages ? [[
            ...(page > 1 ? [{ text: 'Previous', callback_data: 'categoryproducts ' + category.id + ' ' + (page - 1) }] : []),
            ...(page < totalPages ? [{ text: 'Next', callback_data: 'categoryproducts ' + category.id + ' ' + (page + 1) }] : []),
          ]] : []),
          [{ text: 'Back to category', callback_data: 'categoryview ' + category.id }],
        ] } };
    }
    case 'categoryview': {
      requireFields(1, '/categoryview Category-ID');
      const { state } = await stateResult();
      const category = state.categories.find((item) => item.id === values[0]);
      if (!category) throw new BuildaError('Category not found.');
      const products = state.products.filter((p) => p.categoryId === category.id);
      const fieldText = category.fields.map((field) => field.name + (field.required ? ' (required)' : ' (optional)')).join(', ') || 'None';
      return { text: 'CATEGORY: ' + safe(category.name) + '\nStatus: ' + (category.archived ? 'Archived' : 'Active') +
        '\nFields: ' + fieldText + '\nProducts: ' + products.length +
        (products.length ? '\n' + products.slice(0, 20).map((p) => safe(p.name) + (p.active === false ? ' (archived)' : '')).join('\n') : ''),
        keyboard: { inline_keyboard: [
          ...(products.length ? [[{ text: 'View all ' + products.length + ' products', callback_data: 'categoryproducts ' + category.id }]] : []),
          ...(!category.archived ? [[{ text: 'Add product to category', callback_data: 'productcategory ' + category.id }]] : []),
          [{ text: 'Edit fields', callback_data: 'categoryfieldshelp ' + category.id }],
          [{ text: category.archived ? 'Restore category' : 'Archive category',
            callback_data: (category.archived ? 'categoryrestoreid ' : 'categoryarchiveid ') + category.id }],
          [{ text: 'All categories', callback_data: 'categories' }, { text: 'Products', callback_data: 'products' }],
        ] } };
    }
    case 'categoryfieldshelp': {
      requireFields(1, '/categoryfieldshelp Category-ID');
      const { state } = await stateResult();
      const category = state.categories.find((item) => item.id === values[0]);
      if (!category) throw new BuildaError('Category not found.');
      const fields = category.fields.map((field) => field.name + (field.required ? '' : '?')).join(', ');
      return { text: 'EDIT CATEGORY FIELDS\nSend: /categoryfields ' + safe(category.name) +
        ' | Field 1, Field 2\nCurrent fields: ' + (fields || 'None') +
        '\nAdd ? to make a field optional. Existing products must satisfy the new field definition before it can be saved.',
        keyboard: { inline_keyboard: [[{ text: 'Back to category', callback_data: 'categoryview ' + category.id }]] } };
    }
    case 'categoryrename': {
      requireFields(2, '/categoryrename Existing category | New name');
      const { state } = await stateResult();
      const category = findCategory(state, values[0]);
      if (!category) throw new BuildaError('Category not found.');
      const newName = catalogLabel(values[1], 'Category name');
      if (findCategory(state, newName)) throw new BuildaError('A category with that name already exists.');
      return append({ kind: 'categoryRename', date: today, categoryId: category.id, name: newName });
    }
    case 'categoryfields': {
      requireFields(2, '/categoryfields Category | Field 1, Field 2');
      const { state } = await stateResult();
      const category = findCategory(state, values[0]);
      if (!category) throw new BuildaError('Category not found.');
      const fields = values[1].toLowerCase() === 'none' ? [] : parseCategoryFields(values[1].split(','));
      return append({ kind: 'categoryFields', date: today, categoryId: category.id, fields });
    }
    case 'categoryarchive':
    case 'categoryrestore':
    case 'categoryarchiveid':
    case 'categoryrestoreid': {
      requireFields(1, '/' + command + ' Category name or ID');
      const { state } = await stateResult();
      const byId = command.endsWith('id');
      const category = byId ? state.categories.find((item) => item.id === values[0]) : findCategory(state, values[0]);
      if (!category) throw new BuildaError('Category not found.');
      const archive = command.startsWith('categoryarchive');
      if (archive && category.archived) throw new BuildaError('Category is already archived.');
      if (!archive && !category.archived) throw new BuildaError('Category is already active.');
      return append({ kind: archive ? 'categoryArchive' : 'categoryRestore', date: today, categoryId: category.id });
    }
    case 'catalog': {
      const { state } = await stateResult();
      const count = state.categories.filter((c) => !c.archived).length;
      return { text: 'PRODUCT CATALOG\n' + count + ' active categor' + (count === 1 ? 'y' : 'ies') +
        '.\n\nCreate categories first, then assign every new product to one category. Use /categories and /products to manage the catalog.',
        keyboard: { inline_keyboard: [
          [{ text: 'Add category', callback_data: 'categoryaddhelp' }, { text: 'Add product', callback_data: 'productaddhelp' }],
          [{ text: 'Categories', callback_data: 'categories' }, { text: 'Products', callback_data: 'products' }],
          [{ text: 'Inventory', callback_data: 'stock' }, { text: 'Main menu', callback_data: 'menu' }],
        ] } };
    }
    case 'product':
    case 'productedit': {
      requireFields(2, '/' + command + ' Product name | Category | Field=Value | Field=Value');
      const { state } = await stateResult();
      const category = findCategory(state, values[1]);
      if (!category) throw new BuildaError('Category not found. Create or restore the category first.');
      if (category.archived) throw new BuildaError('Restore this category before assigning products to it.');
      const attributes = validateProductAttributes(category.fields, parseAttributes(values.slice(2)));
      const productName = command === 'product' ? catalogLabel(values[0], 'Product name') : values[0];
      const existing = findProduct(state, productName);
      if (command === 'product' && existing) throw new BuildaError('Product already exists. Use /productedit to change its classification.');
      if (command === 'productedit' && !existing) throw new BuildaError('Product not found.');
      return append(command === 'product'
        ? { kind: 'product', date: today, productId: randomUUID(), name: productName, categoryId: category.id, attributes }
        : { kind: 'productUpdate', date: today, product: existing.name, categoryId: category.id, attributes });
    }
    case 'products': {
      const { state } = await stateResult();
      const rows = state.products.slice().sort((a, b) => a.name.localeCompare(b.name));
      const totalPages = Math.max(1, Math.ceil(rows.length / 20));
      const page = values[0] ? Number(values[0]) : 1;
      if (!Number.isSafeInteger(page) || page < 1 || page > totalPages) throw new BuildaError('Product page does not exist.');
      const shown = rows.slice((page - 1) * 20, page * 20);
      const keyboard = [
        ...shown.map((product) => [{ text: (product.active === false ? 'Archived · ' : '') + safe(product.name).slice(0, 45),
          callback_data: 'productview ' + product.id }]),
        ...(page > 1 || page < totalPages ? [[
          ...(page > 1 ? [{ text: 'Previous', callback_data: 'products ' + (page - 1) }] : []),
          ...(page < totalPages ? [{ text: 'Next', callback_data: 'products ' + (page + 1) }] : []),
        ]] : []),
        [{ text: 'Add product', callback_data: 'productaddhelp' }, { text: 'Back to catalog', callback_data: 'catalog' }],
      ];
      return { text: rows.length ? 'PRODUCTS\n' + shown.map((p) => {
        const category = state.categories.find((c) => c.id === p.categoryId);
        const fields = Object.entries(p.attributes ?? {}).map(([k, v]) => k + ': ' + safe(v)).join(' · ');
        return (p.active === false ? 'ARCHIVED · ' : '') + safe(p.name) + ' — ' + safe(category?.name ?? 'Legacy / uncategorized') +
          (fields ? ' — ' + fields : '') + ' — ' + grams(p.weight);
      }).join('\n') + (totalPages > 1 ? '\nPage ' + page + ' of ' + totalPages : '') :
        'No products yet. Use /product Name | Category | Field=Value.',
        keyboard: { inline_keyboard: keyboard } };
    }
    case 'productview': {
      requireFields(1, '/productview Product-ID');
      const { state } = await stateResult();
      const product = state.products.find((item) => item.id === values[0]);
      if (!product) throw new BuildaError('Product not found.');
      const category = state.categories.find((item) => item.id === product.categoryId);
      const projections = projectedRevenueByUnit(product).map((row) => row.capacity + ' × ' + unitLabel(row.unit) + ': $' + row.revenue).join('\n');
      const fields = Object.entries(product.attributes ?? {}).map(([key, value]) => key + ': ' + safe(value)).join('\n') || 'None';
      const prices = Object.entries(product.pricing?.unitPrices ?? {}).map(([unit, price]) => unit + ': $' + price).join(' · ') || 'Not configured';
      const equivalents = inventoryUnitsAvailable(product.weight).map((row) => row.quantity + ' ' + unitLabel(row.unit)).join(', ') || 'None';
      return { text: 'PRODUCT: ' + safe(product.name) + '\nStatus: ' + (product.active === false ? 'Archived' : 'Active') +
        '\nCategory: ' + safe(category?.name ?? 'Legacy / uncategorized') + '\nAttributes:\n' + fields +
        '\nOn hand: ' + grams(product.weight) + '\nPackage equivalents (alternatives): ' + equivalents + '\nInventory cost: ' + dollars(product.cost) +
        '\nWeighted cost per gram: ' + (product.weight ? dollars(Number((BigInt(product.cost) * 1_000_000_000n + BigInt(product.weight) / 2n) / BigInt(product.weight))) : 'Not established') +
        '\nSold: ' + grams(product.sold) + '\nSales revenue: ' + dollars(product.revenue) +
        '\nCOGS: ' + dollars(product.cogs) + '\nPrices: ' + prices +
        '\nProjected sell-through (alternatives):\n' + (projections || 'Not established'),
        keyboard: { inline_keyboard: [
          [{ text: 'Pricing', callback_data: 'productpricing ' + product.id },
            ...(category ? [{ text: 'Category', callback_data: 'categoryview ' + category.id }] : [])],
          [{ text: 'History', callback_data: 'producthistory ' + product.id }, { text: 'Edit classification', callback_data: 'productedithelp ' + product.id }],
          [{ text: product.active === false ? 'Restore product' : 'Archive product',
            callback_data: (product.active === false ? 'productrestoreid ' : 'productarchiveid ') + product.id }],
          [{ text: 'All products', callback_data: 'products' }, { text: 'Inventory', callback_data: 'stock' }],
        ] } };
    }
    case 'producthistory': {
      requireFields(1, '/producthistory Product-ID');
      const { state } = await stateResult();
      const product = state.products.find((item) => item.id === values[0]);
      if (!product) throw new BuildaError('Product not found.');
      const entries = [
        ...(state.batches ?? []).filter((item) => item.productId === product.id).map((item) => ({
          ...item, type: item.source === 'purchase' ? 'PURCHASE' : 'OPENING STOCK', amount: item.cost, isSale: false,
        })),
        ...(state.sales ?? []).filter((item) => item.productId === product.id).map((item) => ({
          ...item, type: 'SALE', amount: item.revenue, isSale: true,
        })),
      ].sort((a, b) => a.date.localeCompare(b.date) || (a.seq ?? 0) - (b.seq ?? 0));
      const totalPages = Math.max(1, Math.ceil(entries.length / 20));
      const page = values[1] ? Number(values[1]) : 1;
      if (!Number.isSafeInteger(page) || page < 1 || page > totalPages) throw new BuildaError('History page does not exist.');
      const shown = entries.slice().reverse().slice((page - 1) * 20, page * 20);
      const lines = shown.map((item) => {
        const quantity = item.enteredQuantity
          ? item.enteredQuantity + ' ' + unitLabel(item.enteredUnit)
          : grams(item.quantity);
        const classification = item.productSnapshot
          ? [item.productSnapshot.categoryName, ...Object.entries(item.productSnapshot.attributes ?? {}).map(([key, value]) => key + '=' + value)]
            .filter(Boolean).join(' · ')
          : 'Legacy classification not captured';
        const detail = item.isSale
          ? [item.customer, item.method].filter(Boolean).join(' · ')
          : [item.supplier].filter(Boolean).join(' · ');
        const price = item.pricingSnapshot
          ? ' · ' + item.pricingSnapshot.unitPrice + '/' + unitLabel(item.pricingSnapshot.unit) +
            (item.pricingSnapshot.discountPercent ? ' · discount ' + item.pricingSnapshot.discountPercent + '%' : '')
          : '';
        return item.date + ' · ' + item.type + ' · ' + quantity + ' · ' + dollars(item.amount) +
          (detail ? ' · ' + safe(detail) : '') + price + '\n' + safe(classification);
      });
      const keyboard = [
        ...(page > 1 || page < totalPages ? [[
          ...(page > 1 ? [{ text: 'Previous', callback_data: 'producthistory ' + product.id + '|' + (page - 1) }] : []),
          ...(page < totalPages ? [{ text: 'Next', callback_data: 'producthistory ' + product.id + '|' + (page + 1) }] : []),
        ]] : []),
        [{ text: 'Back to product', callback_data: 'productview ' + product.id }],
      ];
      return { text: 'TRANSACTION HISTORY — ' + safe(product.name) + '\n' +
        (entries.length ? lines.join('\n') + (totalPages > 1 ? '\nPage ' + page + ' of ' + totalPages : '') : 'No inventory or sales history yet.'),
        keyboard: { inline_keyboard: keyboard } };
    }
    case 'productedithelp': {
      requireFields(1, '/productedithelp Product-ID');
      const { state } = await stateResult();
      const product = state.products.find((item) => item.id === values[0]);
      if (!product) throw new BuildaError('Product not found.');
      const category = state.categories.find((item) => item.id === product.categoryId);
      return { text: 'EDIT PRODUCT CLASSIFICATION\nSend: /productedit ' + safe(product.name) +
        ' | Category name | Field=Value\nCurrent category: ' + safe(category?.name ?? 'Legacy / uncategorized') +
        '\nConfigured fields: ' + (category?.fields.map((field) => field.name + (field.required ? ' *' : ' (optional)')).join(', ') || 'Choose an active category first.') +
        '\nRequired fields must be supplied as Field=Value; optional fields may be omitted.',
        keyboard: { inline_keyboard: [[{ text: 'Back to product', callback_data: 'productview ' + product.id }]] } };
    }
    case 'productarchive':
    case 'productrestore':
    case 'productarchiveid':
    case 'productrestoreid': {
      requireFields(1, '/' + command + ' Product name or ID');
      const { state } = await stateResult();
      const byId = command.endsWith('id');
      const product = byId ? state.products.find((item) => item.id === values[0]) : findProduct(state, values[0]);
      if (!product) throw new BuildaError('Product not found.');
      const archive = command.startsWith('productarchive');
      if (archive && product.active === false) throw new BuildaError('Product is already archived.');
      if (!archive && product.active !== false) throw new BuildaError('Product is already active.');
      return append({ kind: archive ? 'productArchive' : 'productRestore', date: today, product: product.name });
    }
    case 'pricehelp':
    case 'discounthelp': {
      requireFields(1, '/' + command + ' Product-ID');
      const { state } = await stateResult();
      const product = state.products.find((item) => item.id === values[0]);
      if (!product) throw new BuildaError('Product not found.');
      const isPrice = command === 'pricehelp';
      return { text: (isPrice ? 'SET A UNIT PRICE\n' : 'SET A QUANTITY DISCOUNT\n') +
        (isPrice ? '/price ' + product.name + ' | unit | amount\nUnits: g, eighth, quarter, half, oz, qp, hp, p. Use off to disable a unit.' :
          '/discount ' + product.name + ' | package unit | minimum quantity | percent\nDiscounts apply to one package unit and do not stack.'),
        keyboard: { inline_keyboard: [[{ text: 'Back to pricing', callback_data: 'productpricing ' + product.id }]] } };
    }
    case 'price': {
      requireFields(3, '/price Product | unit | price (or off)');
      const unit = values[1].toLowerCase();
      if (!Object.hasOwn(RETAIL_UNITS, unit)) throw new BuildaError('Choose g, eighth, quarter, half, oz, qp, hp or p.');
      const { state } = await stateResult();
      const product = findProduct(state, values[0]);
      if (!product) throw new BuildaError('Product not found.');
      const pricing = validatePricing(product.pricing ?? {});
      if (values[2].toLowerCase() === 'off') delete pricing.unitPrices[unit];
      else {
        if (!amount(values[2])) throw new BuildaError('Enter a valid USD price.');
        pricing.unitPrices[unit] = formatCents(moneyCents(values[2]));
      }
      return append({ kind: 'productPricing', date: today, product: product.name, pricing });
    }
    case 'discount': {
      requireFields(4, '/discount Product | unit | minimum quantity | percent');
      const unit = values[1].toLowerCase();
      if (!Object.hasOwn(RETAIL_UNITS, unit) || unit === 'g' || !/^\d+(?:\.\d{1,3})?$/.test(values[2]) ||
          !/^\d+(?:\.\d{1,3})?$/.test(values[3])) throw new BuildaError('Enter a package unit, minimum quantity and discount percentage.');
      const { state } = await stateResult();
      const product = findProduct(state, values[0]);
      if (!product) throw new BuildaError('Product not found.');
      const pricing = validatePricing(product.pricing ?? {});
      pricing.quantityDiscounts = pricing.quantityDiscounts.filter((r) => !(r.unit === unit && r.minQuantity === Number(values[2])));
      pricing.quantityDiscounts.push({ unit, minQuantity: Number(values[2]), percent: Number(values[3]) });
      return append({ kind: 'productPricing', date: today, product: product.name, pricing: validatePricing(pricing) });
    }
    case 'pricing':
    case 'productpricing':
    case 'quote': {
      requireFields(['pricing', 'productpricing'].includes(command) ? 1 : 3, command === 'quote' ? '/quote Product | quantity | unit' : '/pricing Product');
      const { state } = await stateResult();
      const product = command === 'productpricing' ? state.products.find((item) => item.id === values[0]) : findProduct(state, values[0]);
      if (!product) throw new BuildaError('Product not found.');
      if (command === 'quote') {
        const quote = quotePrice(product.pricing ?? {}, values[2].toLowerCase(), values[1]);
        return { text: 'PRICE QUOTE\n' + safe(product.name) + '\n' + quote.quantity + ' × ' + unitLabel(quote.unit) +
          ' at $' + quote.unitPrice + '\nDiscount: ' + quote.discountPercent + '%\nTotal: ' + dollars(quote.totalCents),
          keyboard: { inline_keyboard: [[{ text: 'Back to product', callback_data: 'productview ' + product.id }]] } };
      }
      const prices = Object.entries(product.pricing?.unitPrices ?? {}).map(([unit, price]) => unit + ': $' + price);
      const discounts = (product.pricing?.quantityDiscounts ?? []).map((r) => r.minQuantity + '+ ' + unitLabel(r.unit) + ': ' + r.percent + '% off');
      const projections = projectedRevenueByUnit(product).map((r) => r.capacity + ' × ' + unitLabel(r.unit) + ': $' + r.revenue);
      return { text: 'PRICING — ' + safe(product.name) + '\nPrices: ' + (prices.join(' · ') || 'Not configured') +
        '\nQuantity discounts: ' + (discounts.join(' · ') || 'None') +
        '\nProjected sell-through (one package size at a time):\n' + (projections.join('\n') || 'Not established — configure prices and record stock.') +
        '\nProjected figures are alternatives, not additive.',
        keyboard: { inline_keyboard: [
          [{ text: 'Set price', callback_data: 'pricehelp ' + product.id }, { text: 'Set discount', callback_data: 'discounthelp ' + product.id }],
          [{ text: 'Back to product', callback_data: 'productview ' + product.id }, { text: 'All products', callback_data: 'products' }],
        ] } };
    }

    case 'newcustomer':
      requireFields(1, '/newcustomer Name | contact (optional) | note (optional)');
      return append({ kind: 'customer', date: today, customerId: randomUUID(), name: values[0], contact: values[1] ?? '', note: values[2] ?? '' });
    case 'opening':
      requireFields(4, '/opening Product | quantity | g, eighth, quarter, half, oz, qp, hp or p | total cost');
      if (!qty(values[1]) || !Object.hasOwn(RETAIL_UNITS, values[2].toLowerCase()) || !amount(values[3])) throw new BuildaError('Enter a valid quantity, retail unit and USD cost.');
      {
        const { state } = await stateResult();
        const product = findProduct(state, values[0]);
        if (!product) throw new BuildaError('Product not found.');
        return append({ kind: 'openingStock', date: today, product: product.name, productId: product.id,
          productSnapshot: productSnapshotFor(state, product), quantity: retailQuantity(values[1], values[2].toLowerCase()),
          unit: 'g', enteredQuantity: values[1], enteredUnit: values[2].toLowerCase(), amount: values[3] });
      }
    case 'purchase':
      requireFields(7, '/purchase Product | quantity | g, eighth, quarter, half, oz, qp, hp or p | total cost | amount paid | business account | supplier');
      if (!qty(values[1]) || !Object.hasOwn(RETAIL_UNITS, values[2].toLowerCase()) || !amount(values[3]) || !amount(values[4])) throw new BuildaError('Enter valid purchase quantity, retail unit, cost and paid amount.');
      {
        const { state } = await stateResult();
        const product = findProduct(state, values[0]);
        if (!product) throw new BuildaError('Product not found.');
        return append({ kind: 'purchase', date: today, product: product.name, productId: product.id,
          productSnapshot: productSnapshotFor(state, product), quantity: retailQuantity(values[1], values[2].toLowerCase()),
          unit: 'g', enteredQuantity: values[1], enteredUnit: values[2].toLowerCase(), amount: values[3],
          paid: values[4], account: values[5], supplier: values[6] });
      }
    case 'sale': {
      requireFields(7, '/sale Product | quantity | unit | amount or auto | cash received or auto | pickup or delivery | business account | customer | credit ID | credit applied | order ID (optional) | close order yes/no');
      if (!qty(values[1]) || !Object.hasOwn(RETAIL_UNITS, values[2].toLowerCase()) || !(values[3].toLowerCase() === 'auto' || amount(values[3])) ||
          !(values[4].toLowerCase() === 'auto' || amount(values[4])) || !['pickup', 'delivery'].includes(values[5])) throw new BuildaError('Enter valid sale details.');
      const { state } = await stateResult();
      const product = findProduct(state, values[0]);
      if (!product) throw new BuildaError('Product not found.');
      const productSnapshot = productSnapshotFor(state, product);
      let saleAmount = values[3];
      let pricingSnapshot = null;
      if (saleAmount.toLowerCase() === 'auto') {
        const quote = quotePrice(product.pricing ?? {}, values[2].toLowerCase(), values[1]);
        saleAmount = quote.total;
        pricingSnapshot = { unit: quote.unit, quantity: quote.quantity, unitPrice: quote.unitPrice,
          discountCents: quote.discountCents, discountPercent: quote.discountPercent, totalCents: quote.totalCents };
      }
      const creditApplied = values[9] || '0';
      if (!amount(creditApplied)) throw new BuildaError('Enter a valid customer-credit amount.');
      const saleCents = moneyCents(saleAmount);
      const creditCents = moneyCents(creditApplied);
      const receivedCents = values[4].toLowerCase() === 'auto' ? saleCents - creditCents : moneyCents(values[4]);
      if (receivedCents < 0 || saleCents !== receivedCents + creditCents)
        throw new BuildaError('Every new customer sale must be fully settled by cash and/or one customer credit. Partial payments are not accepted.');
      if (values[8] && creditCents <= 0) throw new BuildaError('Enter a positive credit amount when supplying a credit ID.');
      if (!values[8] && creditCents > 0) throw new BuildaError('A customer credit ID is required.');
      const receivedAmount = formatCents(receivedCents);
      let customer = values[7] ?? '', customerId = '';
      if (customer) {
        const existing = findCustomer(state, customer);
        if (existing) { customer = existing.name; customerId = existing.id; }
        else customerId = randomUUID();
      }
      if (values[11] && !['yes', 'no'].includes(values[11].toLowerCase())) throw new BuildaError('Close order must be yes or no.');
      const orderId = values[10] || randomUUID();
      const closeOrder = !values[10] || values[11]?.toLowerCase() === 'yes';
      return append({ kind: 'sale', date: today, product: product.name, productId: product.id, productSnapshot,
        quantity: retailQuantity(values[1], values[2].toLowerCase()), unit: 'g',
        enteredQuantity: values[1], enteredUnit: values[2].toLowerCase(), amount: saleAmount, received: receivedAmount,
        pricingSnapshot, settled: true, method: values[5], account: values[6],
        customer, customerId, creditId: values[8] ?? '', creditApplied, orderId, closeOrder });
    }
    case 'orderclose':
      requireFields(1, '/orderclose Order-ID');
      return append({ kind: 'orderClose', date: today, orderId: values[0] });
    case 'creditissue': {
      requireFields(4, '/creditissue Customer | sale or goodwill | amount | reason | source sale ID (required for sale)');
      if (!['sale', 'goodwill'].includes(values[1]) || !amount(values[2])) throw new BuildaError('Choose sale or goodwill credit and enter a valid amount.');
      if (values[1] === 'sale' && !values[4]) throw new BuildaError('Sale-related credit requires the original sale ID.');
      const { state } = await stateResult();
      const cust = findCustomer(state, values[0]);
      if (!cust) throw new BuildaError('Customer not found. Create the customer before issuing credit.');
      return append({ kind: 'creditIssue', date: today, customer: cust.name, customerId: cust.id,
        creditType: values[1], amount: values[2], reason: values[3], sourceSale: values[4] ?? '' });
    }
    case 'creditadjust':
      requireFields(3, '/creditadjust Credit-ID | amount | reason');
      if (!amount(values[1])) throw new BuildaError('Enter a valid USD amount.');
      return append({ kind: 'creditAdjustment', date: today, creditId: values[0], amount: values[1], reason: values.slice(2).join(' | ') });
    case 'rewardvalue': {
      requireFields(2, '/rewardvalue amount | reason');
      if (!amount(values[0]) || Number(values[0]) <= 0) throw new BuildaError('Enter a positive fixed reward amount.');
      const { state } = await stateResult();
      if (state.rewardValue !== null) throw new BuildaError('The fixed reward value has already been approved and cannot be changed.');
      const review = rewardReview(state, today);
      const proposed = Math.round(Number(values[0]) * 100);
      if (review.recommendedMaximum === null) throw new BuildaError('Reward value cannot be approved yet: /rewardreview does not have sufficient business evidence.');
      if (proposed > review.recommendedMaximum) throw new BuildaError(`Reward value exceeds the evidence-based ceiling of ${dollars(review.recommendedMaximum)}.`);
      return append({ kind: 'rewardValueApproved', date: today, amount: values[0], note: values.slice(1).join(' | ') });
    }
    case 'rewardissue': {
      requireFields(1, '/rewardissue entitlement ID');
      const { state } = await stateResult();
      const entitlement = state.loyaltyEntitlements.find((x) => x.id === values[0] && x.status === 'unissued');
      if (!entitlement) throw new BuildaError('Unissued reward entitlement not found.');
      if (state.rewardValue === null) throw new BuildaError('Approve the fixed reward value before issuing spendable credit.');
      return append({ kind: 'rewardIssue', date: today, entitlement: entitlement.id,
        customer: entitlement.customer, customerId: entitlement.customerId,
        amount: (state.rewardValue / 100).toFixed(2), earnedDate: entitlement.earnedDate });
    }
    case 'loyaltyadjust':
      requireFields(2, '/loyaltyadjust entitlement ID | owner review reason');
      return append({ kind: 'loyaltyAdjustment', date: today, entitlement: values[0], reason: values.slice(1).join(' | ') });
    case 'expense':
      requireFields(3, '/expense Account | category | amount');
      if (!amount(values[2])) throw new BuildaError('Enter a valid USD amount.');
      return append({ kind: 'expense', date: today, account: values[0], category: values[1], amount: values[2] });
    case 'inflow':
      requireFields(2, '/inflow Account | amount');
      if (!amount(values[1])) throw new BuildaError('Enter a valid USD amount.');
      return append({ kind: 'inflow', date: today, account: values[0], amount: values[1] });
    case 'settings':
      requireFields(6, '/settings business reserve | personal reserve | monthly tax | working capital | personal expenses | business expenses');
      if (values.slice(0, 6).some((v) => !amount(v))) throw new BuildaError('Enter six valid USD amounts.');
      return append({ kind: 'settings', date: today, businessReserve: values[0], personalReserve: values[1], monthlyTax: values[2], monthlyWorkingCapital: values[3], monthlyPersonalExpenses: values[4], monthlyBusinessExpenses: values[5] });
    case 'void':
      requireFields(2, '/void Event-ID | reason');
      return append({ kind: 'correct', date: today, target: values[0], replacement: null, reason: values.slice(1).join(' | ') });
    case 'correct': {
      requireFields(3, '/correct Event-ID | reason | replacement-event-JSON');
      let replacement;
      try { replacement = JSON.parse(values.slice(2).join(' | ')); } catch { throw new BuildaError('Replacement must be valid JSON for one complete ledger event.'); }
      if (!replacement || typeof replacement !== 'object' || Array.isArray(replacement)) throw new BuildaError('Replacement must be one complete ledger event object.');
      if (['refund', 'returnStock'].includes(replacement.kind)) throw new BuildaError('Refund and physical-return corrections are disabled. Use /creditissue for customer credit and /creditadjust for unused credit.');
      if (replacement.kind === 'sale') {
        const applied = replacement.creditApplied || '0';
        if (!amount(replacement.amount) || !amount(replacement.received) || !amount(applied) ||
          Math.round(Number(replacement.amount) * 100) !== Math.round((Number(replacement.received) + Number(applied)) * 100))
          throw new BuildaError('Corrected customer sales must be fully settled by cash and/or one customer credit.');
        replacement.settled = true;
      }
      return append({ kind: 'correct', date: today, target: values[0], replacement, reason: values[1] });
    }
    case 'report': {
      const { state } = await stateResult();
      const s = state.summary;
      return { text: [
        'FINANCIAL SUMMARY',
        `Business cash: ${dollars(s.businessCash)}`,
        `Personal cash: ${dollars(s.personalCash)}`,
        `Inventory at cost: ${dollars(s.inventory)}`,
        `Business receivables: ${dollars(s.businessReceivables)}`,
        `Business payables: ${dollars(s.businessPayables)}`,
        `Customer credit liability: ${dollars(s.customerCreditLiability ?? 0)}`,
        `Pending loyalty reward payable: ${dollars(s.loyaltyRewardPayable ?? 0)}`,
        `Business debt: ${dollars(s.businessDebt)}`,
        `Business equity: ${dollars(s.businessEquity)}`,
        `Personal net worth: ${dollars(s.personalWorth)}`,
        `Deployable capital: ${s.deployable === null ? 'Not established' : dollars(s.deployable)}`,
        `Sustainable monthly amount: ${s.sustainable === null ? 'Not established' : dollars(s.sustainable)}`,
        'Unknown figures are not treated as zero.',
      ].join('\n'), keyboard: mainMenu };
    }
    case 'stock': {
      const { state } = await stateResult();
      const rows = state.products.filter((p) => p.weight > 0).sort((a, b) => a.name.localeCompare(b.name));
      const totalPages = Math.max(1, Math.ceil(rows.length / 20));
      const page = values[0] ? Number(values[0]) : 1;
      if (!Number.isSafeInteger(page) || page < 1 || page > totalPages) throw new BuildaError('Inventory page does not exist.');
      const shown = rows.slice((page - 1) * 20, page * 20);
      const keyboard = [
        ...shown.map((product) => [{ text: safe(product.name).slice(0, 45), callback_data: 'productview ' + product.id }]),
        ...(page > 1 || page < totalPages ? [[
          ...(page > 1 ? [{ text: 'Previous', callback_data: 'stock ' + (page - 1) }] : []),
          ...(page < totalPages ? [{ text: 'Next', callback_data: 'stock ' + (page + 1) }] : []),
        ]] : []),
        [{ text: 'All products', callback_data: 'products' }, { text: 'Product catalog', callback_data: 'catalog' }],
      ];
      return { text: rows.length ? 'INVENTORY\n' + shown.map((p) => {
        const category = state.categories.find((c) => c.id === p.categoryId);
        const fields = Object.entries(p.attributes ?? {}).map(([k, v]) => k + ': ' + safe(v)).join(' · ');
        const projections = projectedRevenueByUnit(p).map((r) => r.capacity + ' ' + r.unit + ' = $' + r.revenue).join(', ');
        return safe(p.name) + ' — ' + safe(category?.name ?? 'Legacy / uncategorized') + (fields ? ' — ' + fields : '') +
          ' — ' + grams(p.weight) + ' — cost ' + dollars(p.cost) + (projections ? ' — revenue options: ' + projections : '');
      }).join('\n') + (totalPages > 1 ? '\nPage ' + page + ' of ' + totalPages : '') :
        'No inventory has been recorded.', keyboard: { inline_keyboard: keyboard } };
    }
    case 'customers': {
      const { state } = await stateResult();
      return { text: state.customers.length ? 'CUSTOMER RECORDS\n' + state.customers.map((c) => `${safe(c.name)} — ${c.sales} sale(s) — ${dollars(c.revenue)} revenue — ${dollars(c.outstanding)} outstanding — ${dollars(c.creditBalance ?? 0)} credit — ${c.stamps ?? 0}/10 stamps`).join('\n') : 'No customer records yet.', keyboard: mainMenu };
    }
    case 'customer': {
      if (!raw.trim()) throw new BuildaError('Syntax: /customer Name');
      const { state } = await stateResult();
      const c = findCustomer(state, raw);
      if (!c) throw new BuildaError('Customer not found. Create one with /newcustomer Name.');
      const entitlements = state.loyaltyEntitlements.filter((e) => e.customerId === c.id && e.status === 'unissued');
      const credits = state.customerCredits.filter((x) => x.customerId === c.id);
      const applications = (state.creditApplications ?? []).filter((x) => x.customerId === c.id);
      const adjustments = (state.creditAdjustments ?? []).filter((x) => x.customerId === c.id);
      return { text: `CUSTOMER: ${safe(c.name)}\nCustomer ID: ${safe(c.id)}\nContact: ${safe(c.contact || 'Not recorded')}\nSales: ${c.sales}\nRevenue: ${dollars(c.revenue)}\nCOGS: ${dollars(c.cogs)}\nOutstanding: ${dollars(c.outstanding)}\nAvailable credit: ${dollars(c.creditBalance ?? 0)}\nLoyalty stamps: ${c.stamps ?? 0}/10\nUnissued rewards: ${entitlements.length ? entitlements.map((e) => e.id).join(', ') : 'None'}\nCredit history: ${credits.length ? credits.map((x) => `${x.id} — ${x.type}; issued ${dollars(x.original)}; remaining ${dollars(x.remaining)}; source ${x.sourceSale ?? 'none'}; ${safe(x.reason)}`).join(' | ') : 'None'}\nCredit applications: ${applications.length ? applications.map((x) => `${x.id}: ${dollars(x.amount)} from ${x.creditId}`).join(' | ') : 'None'}\nCredit adjustments: ${adjustments.length ? adjustments.map((x) => `${x.id}: ${dollars(x.amount)} — ${safe(x.reason)}`).join(' | ') : 'None'}\nLast purchase: ${c.last ?? 'None'}\nNote: ${safe(c.note || 'None')}`, keyboard: mainMenu };
    }
    case 'creditbalance': {
      const { state } = await stateResult();
      const rows = state.customerCredits.filter((c) => c.remaining > 0 && (!raw.trim() || customerKey(c.customer) === customerKey(raw)));
      const applications = state.creditApplications ?? [];
      const shown = rows.slice(0, 25);
      return { text: rows.length ? 'AVAILABLE CUSTOMER CREDITS\n' + shown.map((c) => {
        const used = applications.filter((a) => a.creditId === c.id).reduce((n, a) => n + a.amount, 0);
        return `${safe(c.customer)} — ID ${safe(c.id)} — ${dollars(c.remaining)} remaining of ${dollars(c.original)} — ${c.type}\nIssued: ${c.issuedDate}; applied: ${dollars(used)}; source sale: ${c.sourceSale ?? 'None'}; reason: ${safe(c.reason)}`;
      }).join('\n') + (rows.length > shown.length ? `\nShowing 25 of ${rows.length}; filter by customer to narrow the list.` : '') : 'No available customer credits match that request.', keyboard: mainMenu };
    }
    case 'loyalty': {
      const { state } = await stateResult();
      const pending = state.loyaltyEntitlements.filter((e) => e.status === 'unissued');
      const unacknowledged = state.loyaltyExceptions.filter((e) => !e.acknowledged);
      const recentStamps = (state.loyaltyStamps ?? []).slice(-15);
      const shownCustomers = state.customers.slice(0, 20);
      return { text: [
        'LOYALTY PROGRAM',
        'Rule: one stamp per closed, named-customer order of at least $100.00.',
        'Ten stamps earn one permanent reward; remaining stamps roll over.',
        `Fixed reward value: ${state.rewardValue === null ? 'Not approved' : dollars(state.rewardValue)}`,
        `Issued customer-credit liability: ${dollars(state.summary.customerCreditLiability ?? 0)}`,
        `Pending loyalty reward payable: ${dollars(state.summary.loyaltyRewardPayable ?? 0)}`,
        `Unissued reward entitlements: ${pending.length}`,
        ...shownCustomers.map((c) => `${safe(c.name)} — ${c.stamps ?? 0}/10 stamps; ${c.rewardsEarned ?? 0} earned; ${c.rewardsIssued ?? 0} issued; ${dollars(c.creditBalance ?? 0)} available credit`),
        state.customers.length > shownCustomers.length ? `Showing 20 of ${state.customers.length} customers.` : '',
        ...recentStamps.map((stamp) => `Stamp: ${safe(stamp.customer)} — ${stamp.date} — order ${safe(stamp.orderId)} — ${dollars(stamp.amount)}`),
        `Showing ${recentStamps.length} most recent stamps.`,
        pending.length ? 'Pending entitlement IDs: ' + pending.slice(0, 15).map((e) => e.id).join(', ') : 'No pending reward entitlements.',
        unacknowledged.length ? 'Correction exceptions requiring owner review: ' + unacknowledged.slice(0, 15).map((e) => e.entitlementId).join(', ') : 'No correction-related loyalty exceptions.',
      ].join('\n'), keyboard: mainMenu };
    }
    case 'rewardreview': {
      const { state } = await stateResult();
      const review = rewardReview(state, today);
      return { text: [
        'REWARD VALUE REVIEW',
        `Closed qualifying orders: ${review.qualifyingOrders}`,
        `Average qualifying orders/month (last 3 months): ${review.monthlyQualifyingOrders.toFixed(2)}`,
        `25th-percentile realized gross profit/order: ${review.observedGrossProfitP25 === null ? 'Not established' : dollars(review.observedGrossProfitP25)}`,
        `Average gross profit/order: ${review.averageGrossProfitPerQualifyingOrder === null ? 'Not established' : dollars(review.averageGrossProfitPerQualifyingOrder)}; average COGS: ${review.averageCogsPerQualifyingOrder === null ? 'Not established' : dollars(review.averageCogsPerQualifyingOrder)}; variable costs: ${review.averageVariableCostPerQualifyingOrder === null ? 'Not established' : dollars(review.averageVariableCostPerQualifyingOrder)}; sale credits: ${review.averageSaleCreditPerQualifyingOrder === null ? 'Not established' : dollars(review.averageSaleCreditPerQualifyingOrder)}`,
        `Gross profit/order after candidate reward at P25: ${review.estimatedGrossProfitAfterRewardAtP25 === null ? 'Not established' : dollars(review.estimatedGrossProfitAfterRewardAtP25)}; reward consumes ${review.rewardValueAsP25GrossProfitShare === null ? 'not established' : (review.rewardValueAsP25GrossProfitShare * 100).toFixed(1) + '%'} of P25 gross profit`,
        `Sustainable monthly amount: ${review.sustainableIncome === null ? 'Not established' : dollars(review.sustainableIncome)}`,
        ...review.milestoneCeilings.map((x) => `Ceiling preserving $${(x.target / 100).toFixed(0)}/month: ${x.maximum === null ? 'Not established' : dollars(x.maximum)}`),
        `Maximum preserving the $2,400 milestone: ${review.recommendedMaximum === null ? 'Not established' : dollars(review.recommendedMaximum)}`,
        `Cash headroom after reserves, open payables and credit liabilities: ${review.cashHeadroom === null ? 'Not established' : dollars(review.cashHeadroom)}`,
        `Open business payables: ${dollars(review.businessPayables)}; business debt balance: ${dollars(review.businessDebt)}`,
        `Monthly tax provision: ${dollars(review.monthlyTaxProvision)}; working-capital provision: ${dollars(review.workingCapitalProvision)}`,
        `Projected sustainable monthly amount after candidate reward accrual: ${review.sustainableAfterReward === null ? 'Not established' : dollars(review.sustainableAfterReward)}`,
        `Estimated monthly reward accrual at candidate value: ${dollars(review.candidateMonthlyAccrual)}`,
        `Unvalued earned entitlements: ${review.unvaluedEntitlements}`,
        `Existing reward monitoring: ${review.monitoringStatus}`,
        `Uniform reward-value check: ${review.fairness.uniformRewardValue ? 'Pass' : 'EXCEPTION'}`,
        `Uniform stamp-treatment check: ${review.fairness.uniformStampTreatment ? 'Pass' : 'EXCEPTION'}`,
        `Unacknowledged fairness/correction exceptions: ${review.fairness.exceptions}`,
        ...review.sensitivity.map((x) => `Order volume ${Math.round(x.qualifyingOrderVolume * 100)}%: expected monthly accrual ${dollars(x.expectedMonthlyRewardAccrual)}; 50/75/100% redemption ${x.redemption.map((r) => dollars(r.expectedMonthlyCreditUse)).join('/')}`),
        'IN-STOCK POSITIVE-CONTRIBUTION PRODUCTS (owner analysis; no customer restriction):',
        ...(review.redemptionProducts.length ? review.redemptionProducts.map((p) => `${safe(p.product)} — stock ${p.currentStockGrams.toFixed(2)} g; historical cost ${dollars(p.historicalCostPerGram)}/g; realized contribution ${dollars(p.contributionPerGram)}/g; margin ${p.grossMargin === null ? 'not established' : (p.grossMargin * 100).toFixed(1) + '%'}`) : ['No positive-contribution product with recorded stock is currently supported by the data.']),
        'CUSTOMER PURCHASE PATTERNS (owner-only):',
        ...(review.customerPatterns.length ? review.customerPatterns.slice(0, 5).map((c) => `${safe(c.customer)} — ${c.sales} sale line(s); most-purchased: ${c.products.map((p) => `${safe(p.product)} (${p.sales} sale(s), ${p.currentStockGrams.toFixed(2)} g available, ${dollars(p.contributionPerGram)}/g contribution)`).join('; ')}`) : ['No customer purchase patterns recorded.']),
        'Estimated months to milestones after candidate reward accrual (trend-based, not a forecast): ' + review.milestoneTiming.map((x) => '$' + (x.target / 100).toFixed(0) + ': ' + (x.estimatedMonthsAtObservedTrend === null ? 'not established' : x.estimatedMonthsAtObservedTrend + ' months')).join('; '),
        review.missing.length ? 'Missing evidence: ' + review.missing.join('; ') : 'Evidence threshold met; owner approval is still required.',
        review.note,
      ].join('\n'), keyboard: mainMenu };
    }
    case 'recommend': {
      const { state } = await stateResult();
      const rows = businessRecommendations(state, today);
      const lines = rows.map((r) => {
        if (r.type === 'customer_economics') {
          return [r.action, ...r.customers.map((c) => `${safe(c.name)} — ${c.sales} sale(s); revenue ${dollars(c.revenueCents)}; COGS ${dollars(c.cogsCents)}; gross profit ${dollars(c.grossProfitCents)}; outstanding ${dollars(c.outstandingCents)}; repeat interval ${c.averageDaysBetweenPurchases === null ? 'not established' : c.averageDaysBetweenPurchases + ' days'}; contribution ${c.contributionStatus}.`), r.rationale].join('\n');
        }
        const scenarios = r.priceScenarios?.length ? '\nPrice comparisons: ' + r.priceScenarios.map((p) => `${p.discountPercent}% off — ${dollars(p.pricePerGramCents)}/g; gross margin ${p.grossMargin === null ? 'not established' : (p.grossMargin * 100).toFixed(1) + '%'}; gross contribution on current stock ${dollars(p.grossContributionAtCurrentStockCents)}`).join(' | ') : '';
        const missing = r.missingInputs?.length ? '\nMissing inputs: ' + r.missingInputs.join(', ') : '';
        return [r.action, r.product ? safe(r.product) + ': ' : '', r.rationale, r.priceGuidance ?? '', scenarios, missing].filter(Boolean).join('\n');
      });
      const loyalty = rewardReview(state, today);
      if (state.rewardValue !== null)
        lines.push('LOYALTY MONITORING: ' + loyalty.monitoringStatus);
      else if (loyalty.unvaluedEntitlements > 0)
        lines.push(`LOYALTY: ${loyalty.unvaluedEntitlements} permanent reward entitlement(s) are earned but unvalued. Spendable reward credit remains disabled pending evidence and owner approval.`);
      return { text: lines.length ? 'BUSINESS RECOMMENDATIONS\n' + lines.join('\n\n') : 'No actionable recommendations from the recorded information. Missing data will not be guessed.', keyboard: mainMenu };
    }
    case 'replenish': {
      const { state } = await stateResult();
      const rows = replenishmentAssessment(state, today);
      return { text: rows.length ? 'REPLENISHMENT ASSESSMENT\n' + rows.map((r) => `${safe(r.product)} — ${r.currentStockGrams} g on hand\n60-day sales: ${r.recentSoldGrams} g total; ${r.recentDailySalesGrams === null ? 'daily pace not established' : r.recentDailySalesGrams + ' g/day'}\nEstimated stock coverage: ${r.estimatedDaysOfStock === null ? 'not established' : r.estimatedDaysOfStock + ' days'}\n${r.recommendation}\nWhy: ${r.reason}\nMissing: ${r.missingInputs.join(', ')}.`).join('\n\n') : 'No inventory records to assess.', keyboard: mainMenu };
    }
    case 'history': {
      const { rows } = await stateResult();
      return { text: rows.length ? 'RECENT LEDGER ACTIVITY\n' + rows.slice(-15).reverse().map((r) => `#${r.seq} ${r.id} — ${r.event.date} — ${r.event.kind}`).join('\n') : 'The ledger is empty.', keyboard: mainMenu };
    }
    case 'backup':
      return { action: 'backup', keyboard: mainMenu };
    case 'restore':
      return { text: 'Send the encrypted Builda JSON backup as a document in this private chat. Restore is accepted only into an empty ledger.', keyboard: mainMenu };
    default:
      return { text: 'Unknown command. Use /help.', keyboard: mainMenu };
  }
}

export async function executeCallback(data, context) {
  const command = data === 'menu' ? 'menu' : data;
  return executeText('/' + command, context);
}
 + item.pricingSnapshot.unitPrice + '/' + unitLabel(item.pricingSnapshot.unit) +
            (item.pricingSnapshot.discountPercent ? ' · discount ' + item.pricingSnapshot.discountPercent + '%' : '')
          : '';
        return item.date + ' · ' + item.type + ' · ' + quantity + ' · ' + dollars(item.amount) +
          (detail ? ' · ' + safe(detail) : '') + price + '\n' + safe(classification);
      });
      const keyboard = [
        ...(page > 1 || page < totalPages ? [[
          ...(page > 1 ? [{ text: 'Previous', callback_data: 'producthistory ' + product.id + '|' + (page - 1) }] : []),
          ...(page < totalPages ? [{ text: 'Next', callback_data: 'producthistory ' + product.id + '|' + (page + 1) }] : []),
        ]] : []),
        [{ text: 'Back to product', callback_data: 'productview ' + product.id }],
      ];
      return { text: 'TRANSACTION HISTORY — ' + safe(product.name) + '\n' +
        (entries.length ? lines.join('\n') + (totalPages > 1 ? '\nPage ' + page + ' of ' + totalPages : '') : 'No inventory or sales history yet.'),
        keyboard: { inline_keyboard: keyboard } };
    }
    case 'productedithelp': {
      requireFields(1, '/productedithelp Product-ID');
      const { state } = await stateResult();
      const product = state.products.find((item) => item.id === values[0]);
      if (!product) throw new BuildaError('Product not found.');
      const category = state.categories.find((item) => item.id === product.categoryId);
      return { text: 'EDIT PRODUCT CLASSIFICATION\nSend: /productedit ' + safe(product.name) +
        ' | Category name | Field=Value\nCurrent category: ' + safe(category?.name ?? 'Legacy / uncategorized') +
        '\nConfigured fields: ' + (category?.fields.map((field) => field.name + (field.required ? ' *' : ' (optional)')).join(', ') || 'Choose an active category first.') +
        '\nRequired fields must be supplied as Field=Value; optional fields may be omitted.',
        keyboard: { inline_keyboard: [[{ text: 'Back to product', callback_data: 'productview ' + product.id }]] } };
    }
    case 'productarchive':
    case 'productrestore':
    case 'productarchiveid':
    case 'productrestoreid': {
      requireFields(1, '/' + command + ' Product name or ID');
      const { state } = await stateResult();
      const byId = command.endsWith('id');
      const product = byId ? state.products.find((item) => item.id === values[0]) : findProduct(state, values[0]);
      if (!product) throw new BuildaError('Product not found.');
      const archive = command.startsWith('productarchive');
      if (archive && product.active === false) throw new BuildaError('Product is already archived.');
      if (!archive && product.active !== false) throw new BuildaError('Product is already active.');
      return append({ kind: archive ? 'productArchive' : 'productRestore', date: today, product: product.name });
    }
    case 'pricehelp':
    case 'discounthelp': {
      requireFields(1, '/' + command + ' Product-ID');
      const { state } = await stateResult();
      const product = state.products.find((item) => item.id === values[0]);
      if (!product) throw new BuildaError('Product not found.');
      const isPrice = command === 'pricehelp';
      return { text: (isPrice ? 'SET A UNIT PRICE\n' : 'SET A QUANTITY DISCOUNT\n') +
        (isPrice ? '/price ' + product.name + ' | unit | amount\nUnits: g, eighth, quarter, half, oz, qp, hp, p. Use off to disable a unit.' :
          '/discount ' + product.name + ' | package unit | minimum quantity | percent\nDiscounts apply to one package unit and do not stack.'),
        keyboard: { inline_keyboard: [[{ text: 'Back to pricing', callback_data: 'productpricing ' + product.id }]] } };
    }
    case 'price': {
      requireFields(3, '/price Product | unit | price (or off)');
      const unit = values[1].toLowerCase();
      if (!Object.hasOwn(RETAIL_UNITS, unit)) throw new BuildaError('Choose g, eighth, quarter, half, oz, qp, hp or p.');
      const { state } = await stateResult();
      const product = findProduct(state, values[0]);
      if (!product) throw new BuildaError('Product not found.');
      const pricing = validatePricing(product.pricing ?? {});
      if (values[2].toLowerCase() === 'off') delete pricing.unitPrices[unit];
      else {
        if (!amount(values[2])) throw new BuildaError('Enter a valid USD price.');
        pricing.unitPrices[unit] = formatCents(moneyCents(values[2]));
      }
      return append({ kind: 'productPricing', date: today, product: product.name, pricing });
    }
    case 'discount': {
      requireFields(4, '/discount Product | unit | minimum quantity | percent');
      const unit = values[1].toLowerCase();
      if (!Object.hasOwn(RETAIL_UNITS, unit) || unit === 'g' || !/^\d+(?:\.\d{1,3})?$/.test(values[2]) ||
          !/^\d+(?:\.\d{1,3})?$/.test(values[3])) throw new BuildaError('Enter a package unit, minimum quantity and discount percentage.');
      const { state } = await stateResult();
      const product = findProduct(state, values[0]);
      if (!product) throw new BuildaError('Product not found.');
      const pricing = validatePricing(product.pricing ?? {});
      pricing.quantityDiscounts = pricing.quantityDiscounts.filter((r) => !(r.unit === unit && r.minQuantity === Number(values[2])));
      pricing.quantityDiscounts.push({ unit, minQuantity: Number(values[2]), percent: Number(values[3]) });
      return append({ kind: 'productPricing', date: today, product: product.name, pricing: validatePricing(pricing) });
    }
    case 'pricing':
    case 'productpricing':
    case 'quote': {
      requireFields(['pricing', 'productpricing'].includes(command) ? 1 : 3, command === 'quote' ? '/quote Product | quantity | unit' : '/pricing Product');
      const { state } = await stateResult();
      const product = command === 'productpricing' ? state.products.find((item) => item.id === values[0]) : findProduct(state, values[0]);
      if (!product) throw new BuildaError('Product not found.');
      if (command === 'quote') {
        const quote = quotePrice(product.pricing ?? {}, values[2].toLowerCase(), values[1]);
        return { text: 'PRICE QUOTE\n' + safe(product.name) + '\n' + quote.quantity + ' × ' + unitLabel(quote.unit) +
          ' at $' + quote.unitPrice + '\nDiscount: ' + quote.discountPercent + '%\nTotal: ' + dollars(quote.totalCents),
          keyboard: { inline_keyboard: [[{ text: 'Back to product', callback_data: 'productview ' + product.id }]] } };
      }
      const prices = Object.entries(product.pricing?.unitPrices ?? {}).map(([unit, price]) => unit + ': $' + price);
      const discounts = (product.pricing?.quantityDiscounts ?? []).map((r) => r.minQuantity + '+ ' + unitLabel(r.unit) + ': ' + r.percent + '% off');
      const projections = projectedRevenueByUnit(product).map((r) => r.capacity + ' × ' + unitLabel(r.unit) + ': $' + r.revenue);
      return { text: 'PRICING — ' + safe(product.name) + '\nPrices: ' + (prices.join(' · ') || 'Not configured') +
        '\nQuantity discounts: ' + (discounts.join(' · ') || 'None') +
        '\nProjected sell-through (one package size at a time):\n' + (projections.join('\n') || 'Not established — configure prices and record stock.') +
        '\nProjected figures are alternatives, not additive.',
        keyboard: { inline_keyboard: [
          [{ text: 'Set price', callback_data: 'pricehelp ' + product.id }, { text: 'Set discount', callback_data: 'discounthelp ' + product.id }],
          [{ text: 'Back to product', callback_data: 'productview ' + product.id }, { text: 'All products', callback_data: 'products' }],
        ] } };
    }

    case 'newcustomer':
      requireFields(1, '/newcustomer Name | contact (optional) | note (optional)');
      return append({ kind: 'customer', date: today, customerId: randomUUID(), name: values[0], contact: values[1] ?? '', note: values[2] ?? '' });
    case 'opening':
      requireFields(4, '/opening Product | quantity | g, eighth, quarter, half, oz, qp, hp or p | total cost');
      if (!qty(values[1]) || !Object.hasOwn(RETAIL_UNITS, values[2].toLowerCase()) || !amount(values[3])) throw new BuildaError('Enter a valid quantity, retail unit and USD cost.');
      {
        const { state } = await stateResult();
        const product = findProduct(state, values[0]);
        if (!product) throw new BuildaError('Product not found.');
        return append({ kind: 'openingStock', date: today, product: product.name, productId: product.id,
          productSnapshot: productSnapshotFor(state, product), quantity: retailQuantity(values[1], values[2].toLowerCase()),
          unit: 'g', enteredQuantity: values[1], enteredUnit: values[2].toLowerCase(), amount: values[3] });
      }
    case 'purchase':
      requireFields(7, '/purchase Product | quantity | g, eighth, quarter, half, oz, qp, hp or p | total cost | amount paid | business account | supplier');
      if (!qty(values[1]) || !Object.hasOwn(RETAIL_UNITS, values[2].toLowerCase()) || !amount(values[3]) || !amount(values[4])) throw new BuildaError('Enter valid purchase quantity, retail unit, cost and paid amount.');
      {
        const { state } = await stateResult();
        const product = findProduct(state, values[0]);
        if (!product) throw new BuildaError('Product not found.');
        return append({ kind: 'purchase', date: today, product: product.name, productId: product.id,
          productSnapshot: productSnapshotFor(state, product), quantity: retailQuantity(values[1], values[2].toLowerCase()),
          unit: 'g', enteredQuantity: values[1], enteredUnit: values[2].toLowerCase(), amount: values[3],
          paid: values[4], account: values[5], supplier: values[6] });
      }
    case 'sale': {
      requireFields(7, '/sale Product | quantity | unit | amount or auto | cash received or auto | pickup or delivery | business account | customer | credit ID | credit applied | order ID (optional) | close order yes/no');
      if (!qty(values[1]) || !Object.hasOwn(RETAIL_UNITS, values[2].toLowerCase()) || !(values[3].toLowerCase() === 'auto' || amount(values[3])) ||
          !(values[4].toLowerCase() === 'auto' || amount(values[4])) || !['pickup', 'delivery'].includes(values[5])) throw new BuildaError('Enter valid sale details.');
      const { state } = await stateResult();
      const product = findProduct(state, values[0]);
      if (!product) throw new BuildaError('Product not found.');
      const productSnapshot = productSnapshotFor(state, product);
      let saleAmount = values[3];
      let pricingSnapshot = null;
      if (saleAmount.toLowerCase() === 'auto') {
        const quote = quotePrice(product.pricing ?? {}, values[2].toLowerCase(), values[1]);
        saleAmount = quote.total;
        pricingSnapshot = { unit: quote.unit, quantity: quote.quantity, unitPrice: quote.unitPrice,
          discountCents: quote.discountCents, discountPercent: quote.discountPercent, totalCents: quote.totalCents };
      }
      const creditApplied = values[9] || '0';
      if (!amount(creditApplied)) throw new BuildaError('Enter a valid customer-credit amount.');
      const saleCents = moneyCents(saleAmount);
      const creditCents = moneyCents(creditApplied);
      const receivedCents = values[4].toLowerCase() === 'auto' ? saleCents - creditCents : moneyCents(values[4]);
      if (receivedCents < 0 || saleCents !== receivedCents + creditCents)
        throw new BuildaError('Every new customer sale must be fully settled by cash and/or one customer credit. Partial payments are not accepted.');
      if (values[8] && creditCents <= 0) throw new BuildaError('Enter a positive credit amount when supplying a credit ID.');
      if (!values[8] && creditCents > 0) throw new BuildaError('A customer credit ID is required.');
      const receivedAmount = formatCents(receivedCents);
      let customer = values[7] ?? '', customerId = '';
      if (customer) {
        const existing = findCustomer(state, customer);
        if (existing) { customer = existing.name; customerId = existing.id; }
        else customerId = randomUUID();
      }
      if (values[11] && !['yes', 'no'].includes(values[11].toLowerCase())) throw new BuildaError('Close order must be yes or no.');
      const orderId = values[10] || randomUUID();
      const closeOrder = !values[10] || values[11]?.toLowerCase() === 'yes';
      return append({ kind: 'sale', date: today, product: product.name, productId: product.id, productSnapshot,
        quantity: retailQuantity(values[1], values[2].toLowerCase()), unit: 'g',
        enteredQuantity: values[1], enteredUnit: values[2].toLowerCase(), amount: saleAmount, received: receivedAmount,
        pricingSnapshot, settled: true, method: values[5], account: values[6],
        customer, customerId, creditId: values[8] ?? '', creditApplied, orderId, closeOrder });
    }
    case 'orderclose':
      requireFields(1, '/orderclose Order-ID');
      return append({ kind: 'orderClose', date: today, orderId: values[0] });
    case 'creditissue': {
      requireFields(4, '/creditissue Customer | sale or goodwill | amount | reason | source sale ID (required for sale)');
      if (!['sale', 'goodwill'].includes(values[1]) || !amount(values[2])) throw new BuildaError('Choose sale or goodwill credit and enter a valid amount.');
      if (values[1] === 'sale' && !values[4]) throw new BuildaError('Sale-related credit requires the original sale ID.');
      const { state } = await stateResult();
      const cust = findCustomer(state, values[0]);
      if (!cust) throw new BuildaError('Customer not found. Create the customer before issuing credit.');
      return append({ kind: 'creditIssue', date: today, customer: cust.name, customerId: cust.id,
        creditType: values[1], amount: values[2], reason: values[3], sourceSale: values[4] ?? '' });
    }
    case 'creditadjust':
      requireFields(3, '/creditadjust Credit-ID | amount | reason');
      if (!amount(values[1])) throw new BuildaError('Enter a valid USD amount.');
      return append({ kind: 'creditAdjustment', date: today, creditId: values[0], amount: values[1], reason: values.slice(2).join(' | ') });
    case 'rewardvalue': {
      requireFields(2, '/rewardvalue amount | reason');
      if (!amount(values[0]) || Number(values[0]) <= 0) throw new BuildaError('Enter a positive fixed reward amount.');
      const { state } = await stateResult();
      if (state.rewardValue !== null) throw new BuildaError('The fixed reward value has already been approved and cannot be changed.');
      const review = rewardReview(state, today);
      const proposed = Math.round(Number(values[0]) * 100);
      if (review.recommendedMaximum === null) throw new BuildaError('Reward value cannot be approved yet: /rewardreview does not have sufficient business evidence.');
      if (proposed > review.recommendedMaximum) throw new BuildaError(`Reward value exceeds the evidence-based ceiling of ${dollars(review.recommendedMaximum)}.`);
      return append({ kind: 'rewardValueApproved', date: today, amount: values[0], note: values.slice(1).join(' | ') });
    }
    case 'rewardissue': {
      requireFields(1, '/rewardissue entitlement ID');
      const { state } = await stateResult();
      const entitlement = state.loyaltyEntitlements.find((x) => x.id === values[0] && x.status === 'unissued');
      if (!entitlement) throw new BuildaError('Unissued reward entitlement not found.');
      if (state.rewardValue === null) throw new BuildaError('Approve the fixed reward value before issuing spendable credit.');
      return append({ kind: 'rewardIssue', date: today, entitlement: entitlement.id,
        customer: entitlement.customer, customerId: entitlement.customerId,
        amount: (state.rewardValue / 100).toFixed(2), earnedDate: entitlement.earnedDate });
    }
    case 'loyaltyadjust':
      requireFields(2, '/loyaltyadjust entitlement ID | owner review reason');
      return append({ kind: 'loyaltyAdjustment', date: today, entitlement: values[0], reason: values.slice(1).join(' | ') });
    case 'expense':
      requireFields(3, '/expense Account | category | amount');
      if (!amount(values[2])) throw new BuildaError('Enter a valid USD amount.');
      return append({ kind: 'expense', date: today, account: values[0], category: values[1], amount: values[2] });
    case 'inflow':
      requireFields(2, '/inflow Account | amount');
      if (!amount(values[1])) throw new BuildaError('Enter a valid USD amount.');
      return append({ kind: 'inflow', date: today, account: values[0], amount: values[1] });
    case 'settings':
      requireFields(6, '/settings business reserve | personal reserve | monthly tax | working capital | personal expenses | business expenses');
      if (values.slice(0, 6).some((v) => !amount(v))) throw new BuildaError('Enter six valid USD amounts.');
      return append({ kind: 'settings', date: today, businessReserve: values[0], personalReserve: values[1], monthlyTax: values[2], monthlyWorkingCapital: values[3], monthlyPersonalExpenses: values[4], monthlyBusinessExpenses: values[5] });
    case 'void':
      requireFields(2, '/void Event-ID | reason');
      return append({ kind: 'correct', date: today, target: values[0], replacement: null, reason: values.slice(1).join(' | ') });
    case 'correct': {
      requireFields(3, '/correct Event-ID | reason | replacement-event-JSON');
      let replacement;
      try { replacement = JSON.parse(values.slice(2).join(' | ')); } catch { throw new BuildaError('Replacement must be valid JSON for one complete ledger event.'); }
      if (!replacement || typeof replacement !== 'object' || Array.isArray(replacement)) throw new BuildaError('Replacement must be one complete ledger event object.');
      if (['refund', 'returnStock'].includes(replacement.kind)) throw new BuildaError('Refund and physical-return corrections are disabled. Use /creditissue for customer credit and /creditadjust for unused credit.');
      if (replacement.kind === 'sale') {
        const applied = replacement.creditApplied || '0';
        if (!amount(replacement.amount) || !amount(replacement.received) || !amount(applied) ||
          Math.round(Number(replacement.amount) * 100) !== Math.round((Number(replacement.received) + Number(applied)) * 100))
          throw new BuildaError('Corrected customer sales must be fully settled by cash and/or one customer credit.');
        replacement.settled = true;
      }
      return append({ kind: 'correct', date: today, target: values[0], replacement, reason: values[1] });
    }
    case 'report': {
      const { state } = await stateResult();
      const s = state.summary;
      return { text: [
        'FINANCIAL SUMMARY',
        `Business cash: ${dollars(s.businessCash)}`,
        `Personal cash: ${dollars(s.personalCash)}`,
        `Inventory at cost: ${dollars(s.inventory)}`,
        `Business receivables: ${dollars(s.businessReceivables)}`,
        `Business payables: ${dollars(s.businessPayables)}`,
        `Customer credit liability: ${dollars(s.customerCreditLiability ?? 0)}`,
        `Pending loyalty reward payable: ${dollars(s.loyaltyRewardPayable ?? 0)}`,
        `Business debt: ${dollars(s.businessDebt)}`,
        `Business equity: ${dollars(s.businessEquity)}`,
        `Personal net worth: ${dollars(s.personalWorth)}`,
        `Deployable capital: ${s.deployable === null ? 'Not established' : dollars(s.deployable)}`,
        `Sustainable monthly amount: ${s.sustainable === null ? 'Not established' : dollars(s.sustainable)}`,
        'Unknown figures are not treated as zero.',
      ].join('\n'), keyboard: mainMenu };
    }
    case 'stock': {
      const { state } = await stateResult();
      const rows = state.products.filter((p) => p.weight > 0).sort((a, b) => a.name.localeCompare(b.name));
      const totalPages = Math.max(1, Math.ceil(rows.length / 20));
      const page = values[0] ? Number(values[0]) : 1;
      if (!Number.isSafeInteger(page) || page < 1 || page > totalPages) throw new BuildaError('Inventory page does not exist.');
      const shown = rows.slice((page - 1) * 20, page * 20);
      const keyboard = [
        ...shown.map((product) => [{ text: safe(product.name).slice(0, 45), callback_data: 'productview ' + product.id }]),
        ...(page > 1 || page < totalPages ? [[
          ...(page > 1 ? [{ text: 'Previous', callback_data: 'stock ' + (page - 1) }] : []),
          ...(page < totalPages ? [{ text: 'Next', callback_data: 'stock ' + (page + 1) }] : []),
        ]] : []),
        [{ text: 'All products', callback_data: 'products' }, { text: 'Product catalog', callback_data: 'catalog' }],
      ];
      return { text: rows.length ? 'INVENTORY\n' + shown.map((p) => {
        const category = state.categories.find((c) => c.id === p.categoryId);
        const fields = Object.entries(p.attributes ?? {}).map(([k, v]) => k + ': ' + safe(v)).join(' · ');
        const projections = projectedRevenueByUnit(p).map((r) => r.capacity + ' ' + r.unit + ' = $' + r.revenue).join(', ');
        return safe(p.name) + ' — ' + safe(category?.name ?? 'Legacy / uncategorized') + (fields ? ' — ' + fields : '') +
          ' — ' + grams(p.weight) + ' — cost ' + dollars(p.cost) + (projections ? ' — revenue options: ' + projections : '');
      }).join('\n') + (totalPages > 1 ? '\nPage ' + page + ' of ' + totalPages : '') :
        'No inventory has been recorded.', keyboard: { inline_keyboard: keyboard } };
    }
    case 'customers': {
      const { state } = await stateResult();
      return { text: state.customers.length ? 'CUSTOMER RECORDS\n' + state.customers.map((c) => `${safe(c.name)} — ${c.sales} sale(s) — ${dollars(c.revenue)} revenue — ${dollars(c.outstanding)} outstanding — ${dollars(c.creditBalance ?? 0)} credit — ${c.stamps ?? 0}/10 stamps`).join('\n') : 'No customer records yet.', keyboard: mainMenu };
    }
    case 'customer': {
      if (!raw.trim()) throw new BuildaError('Syntax: /customer Name');
      const { state } = await stateResult();
      const c = findCustomer(state, raw);
      if (!c) throw new BuildaError('Customer not found. Create one with /newcustomer Name.');
      const entitlements = state.loyaltyEntitlements.filter((e) => e.customerId === c.id && e.status === 'unissued');
      const credits = state.customerCredits.filter((x) => x.customerId === c.id);
      const applications = (state.creditApplications ?? []).filter((x) => x.customerId === c.id);
      const adjustments = (state.creditAdjustments ?? []).filter((x) => x.customerId === c.id);
      return { text: `CUSTOMER: ${safe(c.name)}\nCustomer ID: ${safe(c.id)}\nContact: ${safe(c.contact || 'Not recorded')}\nSales: ${c.sales}\nRevenue: ${dollars(c.revenue)}\nCOGS: ${dollars(c.cogs)}\nOutstanding: ${dollars(c.outstanding)}\nAvailable credit: ${dollars(c.creditBalance ?? 0)}\nLoyalty stamps: ${c.stamps ?? 0}/10\nUnissued rewards: ${entitlements.length ? entitlements.map((e) => e.id).join(', ') : 'None'}\nCredit history: ${credits.length ? credits.map((x) => `${x.id} — ${x.type}; issued ${dollars(x.original)}; remaining ${dollars(x.remaining)}; source ${x.sourceSale ?? 'none'}; ${safe(x.reason)}`).join(' | ') : 'None'}\nCredit applications: ${applications.length ? applications.map((x) => `${x.id}: ${dollars(x.amount)} from ${x.creditId}`).join(' | ') : 'None'}\nCredit adjustments: ${adjustments.length ? adjustments.map((x) => `${x.id}: ${dollars(x.amount)} — ${safe(x.reason)}`).join(' | ') : 'None'}\nLast purchase: ${c.last ?? 'None'}\nNote: ${safe(c.note || 'None')}`, keyboard: mainMenu };
    }
    case 'creditbalance': {
      const { state } = await stateResult();
      const rows = state.customerCredits.filter((c) => c.remaining > 0 && (!raw.trim() || customerKey(c.customer) === customerKey(raw)));
      const applications = state.creditApplications ?? [];
      const shown = rows.slice(0, 25);
      return { text: rows.length ? 'AVAILABLE CUSTOMER CREDITS\n' + shown.map((c) => {
        const used = applications.filter((a) => a.creditId === c.id).reduce((n, a) => n + a.amount, 0);
        return `${safe(c.customer)} — ID ${safe(c.id)} — ${dollars(c.remaining)} remaining of ${dollars(c.original)} — ${c.type}\nIssued: ${c.issuedDate}; applied: ${dollars(used)}; source sale: ${c.sourceSale ?? 'None'}; reason: ${safe(c.reason)}`;
      }).join('\n') + (rows.length > shown.length ? `\nShowing 25 of ${rows.length}; filter by customer to narrow the list.` : '') : 'No available customer credits match that request.', keyboard: mainMenu };
    }
    case 'loyalty': {
      const { state } = await stateResult();
      const pending = state.loyaltyEntitlements.filter((e) => e.status === 'unissued');
      const unacknowledged = state.loyaltyExceptions.filter((e) => !e.acknowledged);
      const recentStamps = (state.loyaltyStamps ?? []).slice(-15);
      const shownCustomers = state.customers.slice(0, 20);
      return { text: [
        'LOYALTY PROGRAM',
        'Rule: one stamp per closed, named-customer order of at least $100.00.',
        'Ten stamps earn one permanent reward; remaining stamps roll over.',
        `Fixed reward value: ${state.rewardValue === null ? 'Not approved' : dollars(state.rewardValue)}`,
        `Issued customer-credit liability: ${dollars(state.summary.customerCreditLiability ?? 0)}`,
        `Pending loyalty reward payable: ${dollars(state.summary.loyaltyRewardPayable ?? 0)}`,
        `Unissued reward entitlements: ${pending.length}`,
        ...shownCustomers.map((c) => `${safe(c.name)} — ${c.stamps ?? 0}/10 stamps; ${c.rewardsEarned ?? 0} earned; ${c.rewardsIssued ?? 0} issued; ${dollars(c.creditBalance ?? 0)} available credit`),
        state.customers.length > shownCustomers.length ? `Showing 20 of ${state.customers.length} customers.` : '',
        ...recentStamps.map((stamp) => `Stamp: ${safe(stamp.customer)} — ${stamp.date} — order ${safe(stamp.orderId)} — ${dollars(stamp.amount)}`),
        `Showing ${recentStamps.length} most recent stamps.`,
        pending.length ? 'Pending entitlement IDs: ' + pending.slice(0, 15).map((e) => e.id).join(', ') : 'No pending reward entitlements.',
        unacknowledged.length ? 'Correction exceptions requiring owner review: ' + unacknowledged.slice(0, 15).map((e) => e.entitlementId).join(', ') : 'No correction-related loyalty exceptions.',
      ].join('\n'), keyboard: mainMenu };
    }
    case 'rewardreview': {
      const { state } = await stateResult();
      const review = rewardReview(state, today);
      return { text: [
        'REWARD VALUE REVIEW',
        `Closed qualifying orders: ${review.qualifyingOrders}`,
        `Average qualifying orders/month (last 3 months): ${review.monthlyQualifyingOrders.toFixed(2)}`,
        `25th-percentile realized gross profit/order: ${review.observedGrossProfitP25 === null ? 'Not established' : dollars(review.observedGrossProfitP25)}`,
        `Average gross profit/order: ${review.averageGrossProfitPerQualifyingOrder === null ? 'Not established' : dollars(review.averageGrossProfitPerQualifyingOrder)}; average COGS: ${review.averageCogsPerQualifyingOrder === null ? 'Not established' : dollars(review.averageCogsPerQualifyingOrder)}; variable costs: ${review.averageVariableCostPerQualifyingOrder === null ? 'Not established' : dollars(review.averageVariableCostPerQualifyingOrder)}; sale credits: ${review.averageSaleCreditPerQualifyingOrder === null ? 'Not established' : dollars(review.averageSaleCreditPerQualifyingOrder)}`,
        `Gross profit/order after candidate reward at P25: ${review.estimatedGrossProfitAfterRewardAtP25 === null ? 'Not established' : dollars(review.estimatedGrossProfitAfterRewardAtP25)}; reward consumes ${review.rewardValueAsP25GrossProfitShare === null ? 'not established' : (review.rewardValueAsP25GrossProfitShare * 100).toFixed(1) + '%'} of P25 gross profit`,
        `Sustainable monthly amount: ${review.sustainableIncome === null ? 'Not established' : dollars(review.sustainableIncome)}`,
        ...review.milestoneCeilings.map((x) => `Ceiling preserving $${(x.target / 100).toFixed(0)}/month: ${x.maximum === null ? 'Not established' : dollars(x.maximum)}`),
        `Maximum preserving the $2,400 milestone: ${review.recommendedMaximum === null ? 'Not established' : dollars(review.recommendedMaximum)}`,
        `Cash headroom after reserves, open payables and credit liabilities: ${review.cashHeadroom === null ? 'Not established' : dollars(review.cashHeadroom)}`,
        `Open business payables: ${dollars(review.businessPayables)}; business debt balance: ${dollars(review.businessDebt)}`,
        `Monthly tax provision: ${dollars(review.monthlyTaxProvision)}; working-capital provision: ${dollars(review.workingCapitalProvision)}`,
        `Projected sustainable monthly amount after candidate reward accrual: ${review.sustainableAfterReward === null ? 'Not established' : dollars(review.sustainableAfterReward)}`,
        `Estimated monthly reward accrual at candidate value: ${dollars(review.candidateMonthlyAccrual)}`,
        `Unvalued earned entitlements: ${review.unvaluedEntitlements}`,
        `Existing reward monitoring: ${review.monitoringStatus}`,
        `Uniform reward-value check: ${review.fairness.uniformRewardValue ? 'Pass' : 'EXCEPTION'}`,
        `Uniform stamp-treatment check: ${review.fairness.uniformStampTreatment ? 'Pass' : 'EXCEPTION'}`,
        `Unacknowledged fairness/correction exceptions: ${review.fairness.exceptions}`,
        ...review.sensitivity.map((x) => `Order volume ${Math.round(x.qualifyingOrderVolume * 100)}%: expected monthly accrual ${dollars(x.expectedMonthlyRewardAccrual)}; 50/75/100% redemption ${x.redemption.map((r) => dollars(r.expectedMonthlyCreditUse)).join('/')}`),
        'IN-STOCK POSITIVE-CONTRIBUTION PRODUCTS (owner analysis; no customer restriction):',
        ...(review.redemptionProducts.length ? review.redemptionProducts.map((p) => `${safe(p.product)} — stock ${p.currentStockGrams.toFixed(2)} g; historical cost ${dollars(p.historicalCostPerGram)}/g; realized contribution ${dollars(p.contributionPerGram)}/g; margin ${p.grossMargin === null ? 'not established' : (p.grossMargin * 100).toFixed(1) + '%'}`) : ['No positive-contribution product with recorded stock is currently supported by the data.']),
        'CUSTOMER PURCHASE PATTERNS (owner-only):',
        ...(review.customerPatterns.length ? review.customerPatterns.slice(0, 5).map((c) => `${safe(c.customer)} — ${c.sales} sale line(s); most-purchased: ${c.products.map((p) => `${safe(p.product)} (${p.sales} sale(s), ${p.currentStockGrams.toFixed(2)} g available, ${dollars(p.contributionPerGram)}/g contribution)`).join('; ')}`) : ['No customer purchase patterns recorded.']),
        'Estimated months to milestones after candidate reward accrual (trend-based, not a forecast): ' + review.milestoneTiming.map((x) => '$' + (x.target / 100).toFixed(0) + ': ' + (x.estimatedMonthsAtObservedTrend === null ? 'not established' : x.estimatedMonthsAtObservedTrend + ' months')).join('; '),
        review.missing.length ? 'Missing evidence: ' + review.missing.join('; ') : 'Evidence threshold met; owner approval is still required.',
        review.note,
      ].join('\n'), keyboard: mainMenu };
    }
    case 'recommend': {
      const { state } = await stateResult();
      const rows = businessRecommendations(state, today);
      const lines = rows.map((r) => {
        if (r.type === 'customer_economics') {
          return [r.action, ...r.customers.map((c) => `${safe(c.name)} — ${c.sales} sale(s); revenue ${dollars(c.revenueCents)}; COGS ${dollars(c.cogsCents)}; gross profit ${dollars(c.grossProfitCents)}; outstanding ${dollars(c.outstandingCents)}; repeat interval ${c.averageDaysBetweenPurchases === null ? 'not established' : c.averageDaysBetweenPurchases + ' days'}; contribution ${c.contributionStatus}.`), r.rationale].join('\n');
        }
        const scenarios = r.priceScenarios?.length ? '\nPrice comparisons: ' + r.priceScenarios.map((p) => `${p.discountPercent}% off — ${dollars(p.pricePerGramCents)}/g; gross margin ${p.grossMargin === null ? 'not established' : (p.grossMargin * 100).toFixed(1) + '%'}; gross contribution on current stock ${dollars(p.grossContributionAtCurrentStockCents)}`).join(' | ') : '';
        const missing = r.missingInputs?.length ? '\nMissing inputs: ' + r.missingInputs.join(', ') : '';
        return [r.action, r.product ? safe(r.product) + ': ' : '', r.rationale, r.priceGuidance ?? '', scenarios, missing].filter(Boolean).join('\n');
      });
      const loyalty = rewardReview(state, today);
      if (state.rewardValue !== null)
        lines.push('LOYALTY MONITORING: ' + loyalty.monitoringStatus);
      else if (loyalty.unvaluedEntitlements > 0)
        lines.push(`LOYALTY: ${loyalty.unvaluedEntitlements} permanent reward entitlement(s) are earned but unvalued. Spendable reward credit remains disabled pending evidence and owner approval.`);
      return { text: lines.length ? 'BUSINESS RECOMMENDATIONS\n' + lines.join('\n\n') : 'No actionable recommendations from the recorded information. Missing data will not be guessed.', keyboard: mainMenu };
    }
    case 'replenish': {
      const { state } = await stateResult();
      const rows = replenishmentAssessment(state, today);
      return { text: rows.length ? 'REPLENISHMENT ASSESSMENT\n' + rows.map((r) => `${safe(r.product)} — ${r.currentStockGrams} g on hand\n60-day sales: ${r.recentSoldGrams} g total; ${r.recentDailySalesGrams === null ? 'daily pace not established' : r.recentDailySalesGrams + ' g/day'}\nEstimated stock coverage: ${r.estimatedDaysOfStock === null ? 'not established' : r.estimatedDaysOfStock + ' days'}\n${r.recommendation}\nWhy: ${r.reason}\nMissing: ${r.missingInputs.join(', ')}.`).join('\n\n') : 'No inventory records to assess.', keyboard: mainMenu };
    }
    case 'history': {
      const { rows } = await stateResult();
      return { text: rows.length ? 'RECENT LEDGER ACTIVITY\n' + rows.slice(-15).reverse().map((r) => `#${r.seq} ${r.id} — ${r.event.date} — ${r.event.kind}`).join('\n') : 'The ledger is empty.', keyboard: mainMenu };
    }
    case 'backup':
      return { action: 'backup', keyboard: mainMenu };
    case 'restore':
      return { text: 'Send the encrypted Builda JSON backup as a document in this private chat. Restore is accepted only into an empty ledger.', keyboard: mainMenu };
    default:
      return { text: 'Unknown command. Use /help.', keyboard: mainMenu };
  }
}

export async function executeCallback(data, context) {
  const command = data === 'menu' ? 'menu' : data;
  return executeText('/' + command, context);
}
