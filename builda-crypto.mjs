// Per-record authenticated encryption. Store the key separately from the D1 database.
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });
const hex = (value) =>
  Uint8Array.prototype.toHex
    ? new Uint8Array(value).toHex()
    : Array.from(new Uint8Array(value), (b) => b.toString(16).padStart(2, '0')).join('');
const bytes = (value) =>
  Uint8Array.fromHex
    ? Uint8Array.fromHex(value)
    : Uint8Array.from(value.match(/../g) || [], (pair) => parseInt(pair, 16));
export async function ledgerKey(secret) {
  if (typeof secret !== 'string' || !/^[0-9a-f]{64}$/i.test(secret)) throw Error('Ledger key unavailable');
  return crypto.subtle.importKey('raw', bytes(secret), 'AES-GCM', false, ['encrypt', 'decrypt']);
}
const context = (row, iv) => ({
  name: 'AES-GCM',
  iv,
  additionalData: encoder.encode(JSON.stringify(['builda-event-v1', row.admin, row.id, row.created])),
});
export async function seal(key, row, event) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt(
    context(row, iv),
    key,
    encoder.encode(JSON.stringify(event)),
  );
  return ['v1', hex(iv), hex(ciphertext)].join('.');
}
export async function unseal(key, row) {
  if (row.event.startsWith('{')) return JSON.parse(row.event); // original v1 rows
  return unsealAuthenticated(key, row);
}
export async function unsealAuthenticated(key, row) {
  const [version, iv, data, ...extra] = row.event.split('.');
  if (
    version !== 'v1' ||
    extra.length ||
    !/^[a-f0-9]{24}$/.test(iv) ||
    typeof data !== 'string' ||
    data.length < 32 ||
    data.length % 2 !== 0 ||
    /[^a-f0-9]/.test(data)
  )
    throw Error('Invalid encrypted event');
  const plain = await crypto.subtle.decrypt(context(row, bytes(iv)), key, bytes(data));
  return JSON.parse(decoder.decode(plain));
}
