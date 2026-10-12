-- Preserve existing email accounts; new students choose a username instead.
ALTER TABLE users ADD COLUMN username text;
ALTER TABLE users ALTER COLUMN email DROP NOT NULL;

ALTER TABLE users ADD CONSTRAINT users_username_format
  CHECK (username IS NULL OR username ~ '^[a-z0-9][a-z0-9._-]{2,31}$');
ALTER TABLE users ADD CONSTRAINT users_login_identity
  CHECK (email IS NOT NULL OR (role = 'STUDENT' AND username IS NOT NULL));
CREATE UNIQUE INDEX users_username_lower_unique ON users (lower(username))
  WHERE username IS NOT NULL;
