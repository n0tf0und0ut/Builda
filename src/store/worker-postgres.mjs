import { PostgresStore } from './postgres.mjs';

// The Worker runtime cannot read migration files from a local filesystem.
// Keep this schema identical to migrations/001_initial.sql.
const INITIAL_SCHEMA = `
CREATE TABLE IF NOT EXISTS builda_ledger_heads (
  owner_id TEXT PRIMARY KEY,
  revision BIGINT NOT NULL DEFAULT 0 CHECK (revision >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS builda_events (
  owner_id TEXT NOT NULL,
  seq BIGINT NOT NULL CHECK (seq > 0),
  id UUID NOT NULL,
  created BIGINT NOT NULL,
  request_key TEXT,
  event TEXT NOT NULL,
  PRIMARY KEY (owner_id, seq),
  UNIQUE (owner_id, id),
  UNIQUE (owner_id, request_key),
  FOREIGN KEY (owner_id) REFERENCES builda_ledger_heads(owner_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS builda_events_owner_date ON builda_events(owner_id, seq DESC);
CREATE TABLE IF NOT EXISTS builda_schema_migrations (
  version INTEGER PRIMARY KEY,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
INSERT INTO builda_schema_migrations(version) VALUES (1) ON CONFLICT DO NOTHING;
`;

export class WorkerPostgresStore extends PostgresStore {
  async migrate() {
    await this.pool.query(INITIAL_SCHEMA);
  }
}

export async function createWorkerPool(connectionString) {
  const { Pool } = await import('pg');
  // Hyperdrive owns the cross-request connection pool. Keep this Worker-local
  // pool to one short-lived connection and close it after each webhook update.
  return new Pool({
    connectionString,
    max: 1,
    idleTimeoutMillis: 0,
    connectionTimeoutMillis: 10000,
  });
}
