import { PostgresStore } from './postgres.mjs';

// Hyperdrive owns the cross-request connection pool. Keep the Worker-local
// pool to one short-lived connection and close it after each webhook update.
export async function createWorkerPool(connectionString) {
  const { Pool } = await import('pg');
  return new Pool({
    connectionString,
    max: 1,
    idleTimeoutMillis: 0,
    connectionTimeoutMillis: 10000,
  });
}

export class WorkerPostgresStore extends PostgresStore {}
