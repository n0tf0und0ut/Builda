export function loadConfig(env = process.env) {
  const required = (key) => {
    const value = env[key]?.trim();
    if (!value) throw new Error(`Missing required environment variable: ${key}`);
    return value;
  };
  const ownerId = required('BUILDA_OWNER_TELEGRAM_ID');
  if (!/^\d{1,20}$/.test(ownerId)) throw new Error('BUILDA_OWNER_TELEGRAM_ID must be a numeric Telegram user ID.');
  const token = required('TELEGRAM_BOT_TOKEN');
  if (!/^\d{6,}:[A-Za-z0-9_-]{20,}$/.test(token)) throw new Error('TELEGRAM_BOT_TOKEN has an invalid format.');
  const key = required('BUILDA_LEDGER_KEY');
  if (!/^[a-f0-9]{64}$/i.test(key)) throw new Error('BUILDA_LEDGER_KEY must be 32 bytes encoded as 64 hexadecimal characters.');
  const databaseUrl = required('DATABASE_URL');
  return { ownerId, token, key, databaseUrl, pollSeconds: 25, maxUpdateBatch: 50 };
}
