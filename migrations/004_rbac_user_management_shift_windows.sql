-- RBAC, user management, student whitelist, and shift tracking windows.

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'ACTIVE',
  ADD COLUMN IF NOT EXISTS must_change_password boolean NOT NULL DEFAULT false;

ALTER TABLE users
  DROP CONSTRAINT IF EXISTS users_role_check,
  DROP CONSTRAINT IF EXISTS users_status_check;

UPDATE users
SET role = 'SUPER_ADMIN',
    updated_at = now()
WHERE role = 'ADMIN';

UPDATE users
SET status = CASE WHEN active THEN 'ACTIVE' ELSE 'SUSPENDED' END,
    updated_at = now()
WHERE status IS NULL;

ALTER TABLE users
  ADD CONSTRAINT users_role_check CHECK (role IN ('STUDENT', 'DRIVER', 'SUPER_ADMIN', 'SUB_ADMIN', 'ADMIN')),
  ADD CONSTRAINT users_status_check CHECK (status IN ('ACTIVE', 'SUSPENDED', 'BANNED', 'REVOKED'));

ALTER TABLE bus_schedules
  ADD COLUMN IF NOT EXISTS end_time time;

UPDATE bus_schedules
SET active = false,
    updated_at = now()
WHERE start_time IS NULL OR end_time IS NULL;

CREATE TABLE IF NOT EXISTS student_email_whitelist (
  email text PRIMARY KEY,
  created_by_user_id text REFERENCES users(user_id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS student_email_whitelist_email_lower_unique
  ON student_email_whitelist(lower(email));
