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
  UNIQUE (install_id, tool, win, ended_at)
);
CREATE INDEX IF NOT EXISTS samples_install_received ON samples (install_id, received_at);
CREATE INDEX IF NOT EXISTS samples_ip_received ON samples (ip_hash, received_at);
CREATE INDEX IF NOT EXISTS samples_ended ON samples (ended_at);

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
