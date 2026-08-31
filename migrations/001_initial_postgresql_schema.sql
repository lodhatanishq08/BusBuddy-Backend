-- BusBuddy Phase 8 PostgreSQL schema.
-- Run with: npm run db:migrate

CREATE TABLE IF NOT EXISTS schema_migrations (
  version text PRIMARY KEY,
  applied_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS users (
  user_id text PRIMARY KEY,
  email text NOT NULL,
  role text NOT NULL CHECK (role IN ('STUDENT', 'DRIVER', 'SUPER_ADMIN', 'SUB_ADMIN', 'ADMIN')),
  active boolean NOT NULL DEFAULT true,
  status text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'SUSPENDED', 'BANNED', 'REVOKED')),
  must_change_password boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (email)
);

CREATE TABLE IF NOT EXISTS auth_credentials (
  user_id text PRIMARY KEY REFERENCES users(user_id) ON DELETE CASCADE,
  password_hash text NOT NULL,
  password_salt text NOT NULL,
  scrypt_n integer NOT NULL,
  scrypt_r integer NOT NULL,
  scrypt_p integer NOT NULL,
  key_length integer NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS auth_sessions (
  session_id text PRIMARY KEY,
  user_id text NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
  refresh_token_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS students (
  student_id text PRIMARY KEY,
  user_id text NOT NULL UNIQUE REFERENCES users(user_id) ON DELETE CASCADE,
  name text NOT NULL,
  student_code text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS drivers (
  driver_id text PRIMARY KEY,
  user_id text UNIQUE REFERENCES users(user_id) ON DELETE SET NULL,
  display_name text NOT NULL,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS routes (
  route_id text PRIMARY KEY,
  name text NOT NULL,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS buses (
  bus_id text PRIMARY KEY CHECK (bus_id ~ '^bus_[0-9]+$'),
  display_number text NOT NULL,
  display_name text NOT NULL,
  route_id text REFERENCES routes(route_id) ON DELETE SET NULL,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS driver_assignments (
  assignment_id text PRIMARY KEY,
  driver_id text NOT NULL REFERENCES drivers(driver_id) ON DELETE CASCADE,
  bus_id text NOT NULL REFERENCES buses(bus_id) ON DELETE CASCADE,
  assigned_at timestamptz NOT NULL DEFAULT now(),
  active boolean NOT NULL DEFAULT true,
  temporary_valid_until timestamptz,
  updated_by_user_id text REFERENCES users(user_id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS driver_assignments_one_active_driver
  ON driver_assignments(driver_id)
  WHERE active;

CREATE TABLE IF NOT EXISTS stops (
  stop_id text PRIMARY KEY,
  route_id text NOT NULL REFERENCES routes(route_id) ON DELETE CASCADE,
  name text NOT NULL,
  latitude double precision NOT NULL CHECK (latitude >= -90 AND latitude <= 90),
  longitude double precision NOT NULL CHECK (longitude >= -180 AND longitude <= 180),
  sequence integer NOT NULL CHECK (sequence > 0),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(route_id, sequence)
);

CREATE TABLE IF NOT EXISTS trips (
  trip_id text PRIMARY KEY CHECK (trip_id ~ '^trip_[A-Za-z0-9_-]+$'),
  bus_id text NOT NULL REFERENCES buses(bus_id) ON DELETE RESTRICT,
  driver_id text NOT NULL REFERENCES drivers(driver_id) ON DELETE RESTRICT,
  route_id text NOT NULL REFERENCES routes(route_id) ON DELETE RESTRICT,
  status text NOT NULL CHECK (status IN ('ACTIVE', 'COMPLETED')),
  started_at timestamptz NOT NULL,
  ended_at timestamptz,
  created_by_device_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS trips_one_active_bus
  ON trips(bus_id)
  WHERE status = 'ACTIVE';

CREATE TABLE IF NOT EXISTS current_bus_locations (
  bus_id text PRIMARY KEY REFERENCES buses(bus_id) ON DELETE CASCADE,
  trip_id text NOT NULL,
  latitude double precision NOT NULL CHECK (latitude >= -90 AND latitude <= 90),
  longitude double precision NOT NULL CHECK (longitude >= -180 AND longitude <= 180),
  accuracy_meters double precision,
  speed_meters_per_second double precision,
  heading_degrees double precision CHECK (heading_degrees IS NULL OR (heading_degrees >= 0 AND heading_degrees < 360)),
  recorded_at timestamptz NOT NULL,
  received_at timestamptz NOT NULL,
  status text NOT NULL CHECK (status IN ('LIVE', 'STALE', 'OFFLINE')),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS location_history (
  history_id text PRIMARY KEY,
  bus_id text NOT NULL REFERENCES buses(bus_id) ON DELETE CASCADE,
  trip_id text NOT NULL,
  latitude double precision NOT NULL CHECK (latitude >= -90 AND latitude <= 90),
  longitude double precision NOT NULL CHECK (longitude >= -180 AND longitude <= 180),
  accuracy_meters double precision,
  speed_meters_per_second double precision,
  heading_degrees double precision CHECK (heading_degrees IS NULL OR (heading_degrees >= 0 AND heading_degrees < 360)),
  recorded_at timestamptz NOT NULL,
  received_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS student_preferences (
  student_id text PRIMARY KEY REFERENCES students(student_id) ON DELETE CASCADE,
  bus_id text REFERENCES buses(bus_id) ON DELETE SET NULL,
  route_id text REFERENCES routes(route_id) ON DELETE SET NULL,
  pinned_stop_id text REFERENCES stops(stop_id) ON DELETE SET NULL,
  stop_alias text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS student_custom_pins (
  student_id text PRIMARY KEY REFERENCES students(student_id) ON DELETE CASCADE,
  latitude double precision NOT NULL CHECK (latitude >= -90 AND latitude <= 90),
  longitude double precision NOT NULL CHECK (longitude >= -180 AND longitude <= 180),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS auth_sessions_user_id_idx ON auth_sessions(user_id);
CREATE UNIQUE INDEX IF NOT EXISTS users_email_lower_unique ON users(lower(email));
CREATE INDEX IF NOT EXISTS drivers_user_id_idx ON drivers(user_id);
CREATE INDEX IF NOT EXISTS buses_route_id_idx ON buses(route_id);
CREATE INDEX IF NOT EXISTS stops_route_id_idx ON stops(route_id);
CREATE INDEX IF NOT EXISTS trips_bus_id_idx ON trips(bus_id);
CREATE INDEX IF NOT EXISTS trips_driver_id_idx ON trips(driver_id);
CREATE INDEX IF NOT EXISTS current_bus_locations_trip_id_idx ON current_bus_locations(trip_id);
CREATE INDEX IF NOT EXISTS location_history_bus_recorded_idx ON location_history(bus_id, recorded_at DESC);
CREATE INDEX IF NOT EXISTS location_history_trip_recorded_idx ON location_history(trip_id, recorded_at DESC);
