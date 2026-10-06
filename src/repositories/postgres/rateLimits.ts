import { createHash } from 'node:crypto';
import type { Pool } from 'pg';
import type { RateLimitRepository } from '../interfaces';

export class PostgresRateLimitRepository implements RateLimitRepository {
  private cleanupAfter = 0;
  constructor(private readonly db: Pick<Pool, 'query'>) {}
  private key(value: string) { return createHash('sha256').update(value).digest('hex'); }

  async increment(key: string, windowMs: number) {
    if (Date.now() >= this.cleanupAfter) {
      this.cleanupAfter = Date.now() + 60_000;
      await this.db.query('DELETE FROM api_rate_limits WHERE reset_at < now()');
    }
    const result = await this.db.query(`
      INSERT INTO api_rate_limits(key_hash, hits, reset_at)
      VALUES ($1, 1, now() + $2 * interval '1 millisecond')
      ON CONFLICT (key_hash) DO UPDATE SET
        hits = CASE WHEN api_rate_limits.reset_at <= now() THEN 1 ELSE api_rate_limits.hits + 1 END,
        reset_at = CASE WHEN api_rate_limits.reset_at <= now() THEN now() + $2 * interval '1 millisecond' ELSE api_rate_limits.reset_at END
      RETURNING hits, reset_at`, [this.key(key), windowMs]);
    return { totalHits: Number(result.rows[0].hits), resetTime: new Date(result.rows[0].reset_at) };
  }
  async decrement(key: string) {
    await this.db.query('UPDATE api_rate_limits SET hits = GREATEST(0, hits - 1) WHERE key_hash = $1', [this.key(key)]);
  }
  async reset(key: string) {
    await this.db.query('DELETE FROM api_rate_limits WHERE key_hash = $1', [this.key(key)]);
  }
}
