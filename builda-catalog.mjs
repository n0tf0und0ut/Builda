// Builda product catalog primitives. The ledger stores all stock in nanograms;
// retail package sizes are normalized to grams before they reach accounting.
export const RETAIL_UNITS = Object.freeze({
  g: 1,
  eighth: 3.5,
  quarter: 7,
  half: 14,
  oz: 28,
  qp: 112,
  hp: 224,
  p: 448,
});
export const RETAIL_UNIT_LABELS = Object.freeze({
  g: 'gram', eighth: 'eighth', quarter: 'quarter', half: 'half',
  oz: 'ounce', qp: 'quarter pound', hp: 'half pound', p: 'pound',
});
const normalized = (value) => String(value ?? '').normalize('NFKC').trim().replace(/\s+/g, ' ').toLocaleLowerCase('en-US');
const decimal = (value, maxPlaces = 6) => {
  const raw = String(value ?? '').trim();
  if (!new RegExp('^\\d{1,9}(?:\\.\\d{1,' + maxPlaces + '})?$').test(raw)) throw new Error('Enter a positive decimal quantity.');
  const [whole, fraction = ''] = raw.split('.');
  return { numerator: BigInt(whole + fraction), denominator: 10n ** BigInt(fraction.length) };
};
export function quantityInGrams(quantity, unit) {
  const factor = RETAIL_UNITS[String(unit ?? '').toLowerCase()];
  if (!factor) throw new Error('Choose g, eighth, quarter, half, oz, qp, hp or p.');
  const { numerator, denominator } = decimal(quantity);
  const scaledFactor = BigInt(Math.round(factor * 1_000_000));
  const nanograms = numerator * scaledFactor * 1_000n / denominator;
  if (nanograms <= 0n || nanograms > 9_000_000_000_000_000n) throw new Error('Quantity is outside the supported range.');
  return nanograms.toString();
}
export function gramsStringFromNanograms(nanograms) {
  const value = BigInt(nanograms);
  const whole = value / 1_000_000_000n;
  const fraction = (value % 1_000_000_000n).toString().padStart(9, '0').replace(/0+$/, '');
  return fraction ? whole + '.' + fraction : whole.toString();
}
export function parseCategoryFields(input) {
  const values = Array.isArray(input) ? input : String(input ?? '').split(',');
  const fields = values.map((value) => {
    const rawName = typeof value === 'string' ? value.trim() : String(value?.name ?? '');
    const optionalField = typeof value === 'string' && rawName.endsWith('?');
    const field = typeof value === 'string' ? { name: optionalField ? rawName.slice(0, -1) : rawName, required: !optionalField } : value;
    const name = String(field?.name ?? '').normalize('NFKC').trim().replace(/\s+/g, ' ');
    if (!name || name.length > 40) throw new Error('Category fields must have names between 1 and 40 characters.');
    return { name, required: field.required !== false };
  });
  const keys = fields.map((field) => normalized(field.name));
  if (fields.length > 12 || new Set(keys).size !== keys.length) throw new Error('Use up to 12 unique category fields.');
  return fields;
}
export function validateProductAttributes(fields, attributes = {}) {
  if (!attributes || typeof attributes !== 'object' || Array.isArray(attributes)) throw new Error('Product attributes must be an object.');
  const allowed = new Map((fields ?? []).map((field) => [normalized(field.name), field]));
  const result = {};
  for (const [key, value] of Object.entries(attributes)) {
    const field = allowed.get(normalized(key));
    if (!field) throw new Error('Unknown product field: ' + key + '. Configure it on the category first.');
    const text = String(value ?? '').trim();
    if (text.length > 120) throw new Error('Product field values must be 120 characters or fewer.');
    if (text) result[field.name] = text;
  }
  for (const field of fields ?? []) {
    if (field.required && !result[field.name]) throw new Error('Missing required product field: ' + field.name + '.');
  }
  return result;
}
const cents = (value) => {
  const raw = String(value ?? '').trim();
  if (!/^\d{1,7}(?:\.\d{1,2})?$/.test(raw)) throw new Error('Prices must be non-negative USD amounts with at most two decimal places.');
  const [whole, fraction = ''] = raw.split('.');
  return Number(whole) * 100 + Number((fraction + '00').slice(0, 2));
};
export function validatePricing(pricing = {}) {
  const unitPrices = {};
  for (const [unit, value] of Object.entries(pricing.unitPrices ?? {})) {
    if (!(unit in RETAIL_UNITS)) throw new Error('Unsupported selling unit: ' + unit);
    unitPrices[unit] = (cents(value) / 100).toFixed(2);
  }
  const quantityDiscounts = (pricing.quantityDiscounts ?? []).map((rule) => {
    if (!(rule.unit in RETAIL_UNITS) || rule.unit === 'g') throw new Error('Quantity discounts must use a package unit.');
    const minQuantity = Number(rule.minQuantity);
    const percent = Number(rule.percent);
    if (!Number.isFinite(minQuantity) || minQuantity < 2 || minQuantity > 10000 ||
        !Number.isFinite(percent) || percent <= 0 || percent >= 100) {
      throw new Error('Discounts need a minimum quantity of at least 2 and a percentage between 0 and 100.');
    }
    return { unit: rule.unit, minQuantity, percent: Number(percent.toFixed(4)) };
  });
  const keys = quantityDiscounts.map((rule) => rule.unit + ':' + rule.minQuantity);
  if (new Set(keys).size !== keys.length) throw new Error('Duplicate quantity discount threshold.');
  return { unitPrices, quantityDiscounts };
}
export function quotePrice(pricing, unit, quantity) {
  const config = validatePricing(pricing);
  if (!(unit in RETAIL_UNITS)) throw new Error('Unsupported selling unit.');
  const count = Number(quantity);
  if (!Number.isFinite(count) || count <= 0 || count > 10000) throw new Error('Enter a valid sale quantity.');
  const unitPrice = config.unitPrices[unit];
  if (unitPrice == null) throw new Error('No price is configured for ' + unit + '.');
  const grossCents = cents(unitPrice) * count;
  const applicable = config.quantityDiscounts
    .filter((rule) => rule.unit === unit && count >= rule.minQuantity)
    .sort((a, b) => b.percent - a.percent)[0];
  const discountCents = applicable ? Math.round(grossCents * applicable.percent / 100) : 0;
  return {
    unit, quantity: count, unitPrice, grossCents: Math.round(grossCents),
    discountCents, totalCents: Math.max(0, Math.round(grossCents) - discountCents),
    discountPercent: applicable?.percent ?? 0,
    total: (Math.max(0, Math.round(grossCents) - discountCents) / 100).toFixed(2),
  };
}
export function projectedRevenueByUnit(product) {
  const rows = [];
  for (const [unit, price] of Object.entries(product.pricing?.unitPrices ?? {})) {
    const gramsPerUnit = RETAIL_UNITS[unit];
    const availableGrams = Number(product.weight) / 1e9;
    const capacity = Math.floor((availableGrams + 1e-9) / gramsPerUnit);
    if (capacity < 1) continue;
    const quote = quotePrice(product.pricing, unit, capacity);
    rows.push({ unit, capacity, revenueCents: quote.totalCents, revenue: quote.total });
  }
  return rows;
}
