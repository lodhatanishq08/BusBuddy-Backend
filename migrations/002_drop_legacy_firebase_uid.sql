-- Remove the migration-only Firebase identity bridge from existing PostgreSQL databases.

ALTER TABLE users DROP CONSTRAINT IF EXISTS users_legacy_firebase_uid_key;
ALTER TABLE users DROP COLUMN IF EXISTS legacy_firebase_uid;
