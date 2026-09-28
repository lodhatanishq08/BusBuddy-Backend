CREATE TABLE IF NOT EXISTS push_subscriptions (
  subscription_id text PRIMARY KEY,
  user_id text NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
  session_id text NOT NULL REFERENCES auth_sessions(session_id) ON DELETE CASCADE,
  endpoint text NOT NULL UNIQUE,
  p256dh text NOT NULL,
  auth text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS push_subscriptions_user_idx ON push_subscriptions(user_id);

CREATE TABLE IF NOT EXISTS push_deliveries (
  notification_id text NOT NULL REFERENCES notifications(notification_id) ON DELETE CASCADE,
  subscription_id text NOT NULL REFERENCES push_subscriptions(subscription_id) ON DELETE CASCADE,
  attempts integer NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  delivered_at timestamptz,
  PRIMARY KEY (notification_id, subscription_id)
);
CREATE INDEX IF NOT EXISTS notifications_push_recent_idx ON notifications(created_at DESC);
