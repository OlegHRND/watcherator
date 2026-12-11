import { aggregateDaily, dayOf } from './aggregate.js';
import { detectAlerts } from './alerts.js';
import { buildSummary } from './summary.js';

const DAY = 86400000;

export async function countSince(db, column, value, since) {
  const sql = {
    install_id: 'SELECT COUNT(*) AS n FROM samples WHERE install_id = ? AND received_at > ?',
    ip_hash: 'SELECT COUNT(*) AS n FROM samples WHERE ip_hash = ? AND received_at > ?',
  }[column];
  const row = await db.prepare(sql).bind(value, since).first();
  return row?.n ?? 0;
}

export async function insertSamples(db, samples, ipHash, now) {
  const stmt = db.prepare(
    `INSERT OR IGNORE INTO samples (install_id, ip_hash, received_at, collector_version, tool, plan_key, win, pct_from, started_at, ended_at, tokens)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  await db.batch(
    samples.map((s) => stmt.bind(s.install_id, ipHash, now, s.collector_version, s.tool, s.plan_key, s.win, s.pct_from, s.started_at, s.ended_at, JSON.stringify(s.tokens))),
  );
}

async function loadRows(db, since) {
  const { results } = await db.prepare('SELECT install_id, tool, plan_key, win, ended_at, tokens FROM samples WHERE ended_at >= ?').bind(since).all();
  return results.map((r) => ({ ...r, tokens: JSON.parse(r.tokens) }));
}

// Hourly: rebuild the last 17 days of daily medians and refresh alerts.
export async function recompute(db, now) {
  const cutoffDay = dayOf(now - 17 * DAY);
  const rows = await loadRows(db, Date.parse(`${cutoffDay}T00:00:00Z`));
  const today = dayOf(now);
  const insertDaily = db.prepare(
    `INSERT INTO daily (tool, plan_key, win, model, day, input, output, cache_write, cache_read, weighted, installs, samples)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const upsertAlert = db.prepare(
    `INSERT INTO alerts (tool, plan_key, win, model, direction, change_pct, since_day, reporters, last_seen_day, active)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
     ON CONFLICT (tool, plan_key, win, model) DO UPDATE SET
       direction = excluded.direction, change_pct = excluded.change_pct, reporters = excluded.reporters,
       last_seen_day = excluded.last_seen_day,
       since_day = CASE WHEN alerts.active = 1 THEN alerts.since_day ELSE excluded.since_day END,
       active = 1`,
  );
  const statements = [db.prepare('DELETE FROM daily WHERE day >= ?').bind(cutoffDay)];
  for (const d of aggregateDaily(rows)) {
    statements.push(insertDaily.bind(d.tool, d.plan_key, d.win, d.model, d.day, d.input, d.output, d.cache_write, d.cache_read, d.weighted, d.installs, d.samples));
  }
  for (const a of detectAlerts(rows, now)) {
    statements.push(upsertAlert.bind(a.tool, a.plan_key, a.win, a.model, a.direction, a.change_pct, a.since_day, a.reporters, today));
  }
  statements.push(db.prepare('UPDATE alerts SET active = 0 WHERE last_seen_day < ?').bind(dayOf(now - 3 * DAY)));
  await db.batch(statements);
}

export async function loadSummary(db, now) {
  const { results: daily } = await db.prepare('SELECT * FROM daily WHERE day >= ? ORDER BY day').bind(dayOf(now - 90 * DAY)).all();
  const { results: alerts } = await db.prepare('SELECT * FROM alerts WHERE active = 1 ORDER BY ABS(change_pct) DESC').all();
  return buildSummary(daily, alerts, now);
}

export async function loadAllAlerts(db) {
  const { results } = await db.prepare('SELECT * FROM alerts ORDER BY since_day DESC LIMIT 50').all();
  return results;
}
