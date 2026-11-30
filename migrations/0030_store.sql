-- App Store records. A subscription (one per Apple originalTransactionId)
-- belongs to the host whose id the app set as appAccountToken when buying;
-- the first owner recorded stays the owner. Status and dates are a copy of
-- Apple's last answer, for support: the rules run on `plans`.
CREATE TABLE IF NOT EXISTS store_subscriptions (
  original_transaction_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  environment TEXT NOT NULL CHECK (environment IN ('Production', 'Sandbox')),
  product_id TEXT NOT NULL REFERENCES products(id),
  -- Apple's status: 1 active, 2 expired, 3 billing retry, 4 grace, 5 revoked.
  status INTEGER NOT NULL,
  expires_at TEXT NOT NULL,
  -- 1 on the one subscription that decides the host's plan. A second one
  -- (another Apple ID, a sandbox purchase) is recorded but changes nothing
  -- while the first is still paying.
  drives_plan INTEGER NOT NULL DEFAULT 0 CHECK (drives_plan IN (0, 1)),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_store_subscriptions_user_id ON store_subscriptions (user_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_store_subscriptions_one_driver ON store_subscriptions (user_id) WHERE drives_plan = 1;

-- Notifications already handled, so Apple's retries and duplicates do no
-- work twice. A row is written only after the sync it triggered succeeded.
CREATE TABLE IF NOT EXISTS store_notifications (
  notification_uuid TEXT PRIMARY KEY,
  notification_type TEXT,
  received_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_store_notifications_received_at ON store_notifications (received_at);
