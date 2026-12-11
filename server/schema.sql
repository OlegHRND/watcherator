-- Raw samples. model/input/.../weighted hold the dominant model's numbers (NULL when no model has >= 90%
-- of the weight); they are computed once at insert time. tokens keeps the raw JSON for transparency.
CREATE TABLE IF NOT EXISTS samples (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  install_id TEXT NOT NULL,
  ip_hash TEXT NOT NULL,
  received_at INTEGER NOT NULL,
  collector_version TEXT NOT NULL,
  tool TEXT NOT NULL,
  plan_key TEXT NOT NULL,
  win TEXT NOT NULL,
  pct_from INTEGER NOT NULL,
  started_at INTEGER NOT NULL,
  ended_at INTEGER NOT NULL,
  tokens TEXT NOT NULL,
  model TEXT,
  input REAL, output REAL, cache_write REAL, cache_read REAL, weighted REAL,
  UNIQUE (install_id, tool, win, ended_at)
);

-- One install's own medians per series and UTC day. Upserted on every POST that touches it.
-- ip_hash is the IP bucket of the latest POST that touched the row (to require several networks).
CREATE TABLE IF NOT EXISTS install_daily (
  tool TEXT NOT NULL,
  plan_key TEXT NOT NULL,
  win TEXT NOT NULL,
  model TEXT NOT NULL,
  day TEXT NOT NULL,
  install_id TEXT NOT NULL,
  ip_hash TEXT NOT NULL,
  input REAL, output REAL, cache_write REAL, cache_read REAL, weighted REAL,
  samples INTEGER NOT NULL,
  PRIMARY KEY (tool, plan_key, win, model, day, install_id)
);
CREATE INDEX IF NOT EXISTS install_daily_day ON install_daily (day);

-- UTC days whose install_daily rows changed since the cron last rebuilt daily for them (late samples).
-- marks grows on every change, so the cron only clears a day that did not change while it ran.
CREATE TABLE IF NOT EXISTS dirty_days (
  day TEXT PRIMARY KEY,
  marks INTEGER NOT NULL
);

-- Median across installs per series and day (only with enough installs to publish).
CREATE TABLE IF NOT EXISTS daily (
  tool TEXT NOT NULL,
  plan_key TEXT NOT NULL,
  win TEXT NOT NULL,
  model TEXT NOT NULL,
  day TEXT NOT NULL,
  input REAL, output REAL, cache_write REAL, cache_read REAL, weighted REAL,
  installs INTEGER NOT NULL,
  samples INTEGER NOT NULL,
  PRIMARY KEY (tool, plan_key, win, model, day)
);

-- Current alert state per series.
CREATE TABLE IF NOT EXISTS alerts (
  tool TEXT NOT NULL,
  plan_key TEXT NOT NULL,
  win TEXT NOT NULL,
  model TEXT NOT NULL,
  direction TEXT NOT NULL,
  change_pct REAL NOT NULL,
  since_day TEXT NOT NULL,
  reporters INTEGER NOT NULL,
  last_seen_day TEXT NOT NULL,
  active INTEGER NOT NULL,
  PRIMARY KEY (tool, plan_key, win, model)
);

-- History for the RSS feed: one row each time an alert becomes active or flips direction.
CREATE TABLE IF NOT EXISTS alert_events (
  id INTEGER PRIMARY KEY,
  created_at INTEGER NOT NULL,
  tool TEXT NOT NULL,
  plan_key TEXT NOT NULL,
  win TEXT NOT NULL,
  model TEXT NOT NULL,
  direction TEXT NOT NULL,
  change_pct REAL NOT NULL,
  since_day TEXT NOT NULL,
  reporters INTEGER NOT NULL
);

-- The public summary, built hourly. Page views read only this row.
CREATE TABLE IF NOT EXISTS snapshot (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  json TEXT NOT NULL,
  generated_at INTEGER NOT NULL
);

-- Rate limiting without scanning samples: samples per key ('i:<install>' or 'ip:<hash>') per hour.
CREATE TABLE IF NOT EXISTS usage (
  key TEXT NOT NULL,
  hour INTEGER NOT NULL,
  n INTEGER NOT NULL,
  PRIMARY KEY (key, hour)
);

-- Install IDs seen per IP bucket, to cap new installs per bucket.
CREATE TABLE IF NOT EXISTS ip_installs (
  ip_hash TEXT NOT NULL,
  install_id TEXT NOT NULL,
  last_seen INTEGER NOT NULL,
  PRIMARY KEY (ip_hash, install_id)
);
