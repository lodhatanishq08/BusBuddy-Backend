import { Pool, type PoolClient } from 'pg';
import { env } from '../config/env';

let pool: Pool | null = null;

export function createPostgresPool(): Pool {
  if (!env.databaseUrl) {
    throw new Error('DATABASE_URL is required when using PostgreSQL repositories.');
  }

  return new Pool({
    connectionString: env.databaseUrl,
    max: env.dbPoolMax,
    connectionTimeoutMillis: env.dbConnectionTimeoutMs,
  });
}

export function getPostgresPool(): Pool {
  if (!pool) {
    pool = createPostgresPool();
  }

  return pool;
}

export async function verifyPostgresConnection(activePool = getPostgresPool()): Promise<void> {
  const result = await activePool.query<{ ok: number }>('SELECT 1 AS ok');
  if (result.rows[0]?.ok !== 1) {
    throw new Error('PostgreSQL health check returned an unexpected result.');
  }
}

export async function closePostgresPool(): Promise<void> {
  if (!pool) return;
  await pool.end();
  pool = null;
}

export async function withTransaction<T>(
  callback: (client: PoolClient) => Promise<T>,
  activePool = getPostgresPool(),
): Promise<T> {
  const client = await activePool.connect();
  try {
    await client.query('BEGIN');
    const value = await callback(client);
    await client.query('COMMIT');
    return value;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}
