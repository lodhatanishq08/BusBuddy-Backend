CREATE TABLE IF NOT EXISTS notifications (
  notification_id text PRIMARY KEY,
  type text NOT NULL CHECK (
    type IN (
      'BUS_STARTED',
      'BUS_ARRIVING_SOON',
      'BUS_NEAR_STOP',
      'BUS_LOCATION_UNAVAILABLE',
      'DRIVER_NOT_STARTED'
    )
  ),
  audience text NOT NULL CHECK (audience IN ('STUDENT', 'DRIVER', 'ADMIN')),
  user_id text NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
  bus_id text REFERENCES buses(bus_id) ON DELETE CASCADE,
  trip_id text REFERENCES trips(trip_id) ON DELETE SET NULL,
  title text NOT NULL,
  body text NOT NULL,
  priority text NOT NULL DEFAULT 'NORMAL' CHECK (priority IN ('LOW', 'NORMAL', 'HIGH')),
  action_url text,
  dedupe_key text NOT NULL UNIQUE,
  read_at timestamptz,
  sent_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS notifications_user_created_idx
  ON notifications(user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS notifications_bus_trip_idx
  ON notifications(bus_id, trip_id);
