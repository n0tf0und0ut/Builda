-- Additive identity administration for the PostgreSQL worker.
CREATE TABLE IF NOT EXISTS builda_customer_identity_requests (
  id UUID PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES builda_ledger_heads(owner_id),
  ledger_customer_id TEXT NOT NULL,
  invite_digest TEXT NOT NULL UNIQUE,
  request_key TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL DEFAULT (clock_timestamp()+INTERVAL '30 minutes'),
  telegram_actor TEXT,
  consented_at TIMESTAMPTZ,
  approved_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ,
  cancelled_at TIMESTAMPTZ,
  UNIQUE(owner_id,request_key),
  CHECK ((telegram_actor IS NULL)=(consented_at IS NULL)),
  CHECK (approved_at IS NULL OR (consented_at IS NOT NULL AND cancelled_at IS NULL)),
  CHECK (revoked_at IS NULL OR approved_at IS NOT NULL)
);
CREATE UNIQUE INDEX IF NOT EXISTS builda_identity_approved_customer
  ON builda_customer_identity_requests(owner_id,ledger_customer_id) WHERE approved_at IS NOT NULL AND revoked_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS builda_identity_approved_actor
  ON builda_customer_identity_requests(owner_id,telegram_actor) WHERE approved_at IS NOT NULL AND revoked_at IS NULL;
