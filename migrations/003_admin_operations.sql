-- Admin operations: shift schedules and assignment presets.

ALTER TABLE driver_assignments
  ADD COLUMN IF NOT EXISTS shift text NOT NULL DEFAULT 'MORNING' CHECK (shift IN ('MORNING', 'EVENING'));

DROP INDEX IF EXISTS driver_assignments_one_active_driver;

CREATE UNIQUE INDEX IF NOT EXISTS driver_assignments_one_active_driver_shift
  ON driver_assignments(driver_id, shift)
  WHERE active;

CREATE UNIQUE INDEX IF NOT EXISTS driver_assignments_one_active_bus_shift
  ON driver_assignments(bus_id, shift)
  WHERE active;

CREATE TABLE IF NOT EXISTS bus_schedules (
  bus_id text NOT NULL REFERENCES buses(bus_id) ON DELETE CASCADE,
  shift text NOT NULL CHECK (shift IN ('MORNING', 'EVENING')),
  start_time time,
  end_time time,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (bus_id, shift)
);

CREATE TABLE IF NOT EXISTS assignment_presets (
  preset_id text PRIMARY KEY,
  name text NOT NULL,
  shift text NOT NULL CHECK (shift IN ('MORNING', 'EVENING')),
  active boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS assignment_preset_matches (
  preset_id text NOT NULL REFERENCES assignment_presets(preset_id) ON DELETE CASCADE,
  bus_id text NOT NULL REFERENCES buses(bus_id) ON DELETE CASCADE,
  driver_id text NOT NULL REFERENCES drivers(driver_id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (preset_id, bus_id),
  UNIQUE (preset_id, driver_id)
);

CREATE INDEX IF NOT EXISTS assignment_presets_shift_idx ON assignment_presets(shift);
CREATE INDEX IF NOT EXISTS bus_schedules_shift_idx ON bus_schedules(shift);
