-- A bounded set of lock rows coordinates operations across backend processes.
-- Hash collisions only serialize unrelated operations; they cannot weaken safety.
CREATE TABLE IF NOT EXISTS backend_operation_locks (
  lock_id integer PRIMARY KEY CHECK (lock_id >= 0 AND lock_id < 256)
);
INSERT INTO backend_operation_locks(lock_id)
SELECT generate_series(0, 255) ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS api_rate_limits (
  key_hash text PRIMARY KEY,
  hits integer NOT NULL,
  reset_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS api_rate_limits_reset_at_idx ON api_rate_limits(reset_at);
