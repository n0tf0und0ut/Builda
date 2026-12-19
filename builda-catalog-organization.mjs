// Presentation only. Base category/product identity remains authoritative.
const kinds = new Set(['catalog', 'category', 'tier', 'collection', 'product']);
const parentKinds = {
  tier: ['category'],
  collection: ['category', 'tier'],
  product: ['category', 'tier', 'collection'],
};
const textLimits = { name: 100, description: 1000, emoji: 32, descriptor: 160, status: 80, separator: 32 };
const idValid = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/.test(value);
const fields = new Set(['id', 'kind', 'parentId', 'visible', 'position', ...Object.keys(textLimits)]);

// The reducer passes its own assert function to avoid a dependency cycle.
export function applyCatalogOrganization(books, event, check) {
  const { action, record } = event;
  check(action === 'upsert' || action === 'delete', 'Choose a supported catalog organization action.');
  check(record && typeof record === 'object' && !Array.isArray(record) &&
    idValid(record.id) && kinds.has(record.kind) &&
    (record.parentId === null || idValid(record.parentId)) &&
    Object.keys(record).every(key => fields.has(key)), 'Invalid catalog organization record.');
  const { id, kind, parentId } = record, entries = books.catalogOrganization;
  const existing = entries.get(id);
  const category = books.categories.get(id);
  const productIdExists = () => [...books.products.values()].some(product => product.id === id);
  check(!existing || existing.kind === kind, 'A catalog organization ID cannot change kind.');
  check(kind === 'catalog' ? id === 'catalog' : id !== 'catalog', 'The catalog root has a fixed ID.');
  if (kind === 'category') check(category, 'Choose an existing catalog category.');
  if (kind === 'product') check(productIdExists(), 'Choose an existing catalog product.');
  if (kind === 'tier' || kind === 'collection')
    check(!category && !productIdExists(), 'This catalog organization ID is already used by a base record.');

  if (action === 'delete') {
    check(kind === 'tier' || kind === 'collection', 'Hide this base record instead of deleting it.');
    check(existing && !existing.deleted && existing.parentId === parentId, 'Choose a current organization group.');
    check(![...entries.values()].some(child => !child.deleted && child.parentId === id),
      'Move all records out of this group before deleting it.');
    entries.set(id, { ...existing, deleted: true });
    return;
  }
  if (kind === 'catalog' || kind === 'category') {
    check(parentId === null, 'Catalog and category records belong at the root.');
  } else {
    const parent = entries.get(parentId);
    const parentKind = parent ? (!parent.deleted ? parent.kind : null)
      : books.categories.has(parentId) ? 'category' : null;
    check(parentKinds[kind].includes(parentKind), 'Choose an existing parent of the correct kind.');
  }
  const next = { id, kind, parentId };
  for (const [key, maximum] of Object.entries(textLimits)) {
    if (!Object.hasOwn(record, key)) continue;
    check(typeof record[key] === 'string' && record[key].length <= maximum &&
      !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(record[key]), 'Invalid catalog ' + key + '.');
    next[key] = record[key].trim();
  }
  if (kind === 'tier' || kind === 'collection') check(next.name, 'Enter a name for this organization group.');
  if (Object.hasOwn(record, 'visible')) {
    check(typeof record.visible === 'boolean', 'Catalog visibility must be true or false.');
    next.visible = record.visible;
  }
  if (Object.hasOwn(record, 'position')) {
    check(Number.isSafeInteger(record.position) && record.position >= 0, 'Invalid catalog position.');
    next.position = record.position;
  }
  entries.set(id, next);
}
