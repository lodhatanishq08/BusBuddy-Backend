import { createHash } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';

export type Database = Pool | PoolClient;

export async function transaction<T>(db: Database, work: (client: PoolClient) => Promise<T>, lockKey?: string): Promise<T> {
  // Scoped repositories already own the transaction; never commit it here.
  if ('release' in db) return work(db);
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    if (lockKey) {
      const stripe = createHash('sha256').update(lockKey).digest()[0];
      const locked = await client.query('SELECT lock_id FROM backend_operation_locks WHERE lock_id = $1 FOR UPDATE', [stripe]);
      if (locked.rows.length !== 1) throw new Error('Backend locking migration is missing.');
    }
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}
