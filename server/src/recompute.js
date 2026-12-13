import { addDays, combineInstalls, dayOf, seriesKey, DAY } from './aggregate.js';
import { alertPeriods, detectAlerts } from './alerts.js';
import { buildSummary } from './summary.js';
import { runBatch, writeSnapshot } from './db.js';

// Every day with data is shown; a card with fewer than EARLY_BELOW reporters is labelled early data (page.js).
export const MIN_INSTALLS_FOR_CARD = 1;
export const MIN_BUCKETS_FOR_CARD = 1;
const SAMPLE_RETENTION_DAYS = 90;
const PRUNE_BATCH = 2000;
const HISTORY_DAYS = 90;
const ALERT_STALE_DAYS = 3;
const DIRTY_DAYS_PER_RUN = 30;

// Rebuild daily rows for the given days from install_daily (median across installs).
export async function rebuildDaily(db, days) {
  const marks = days.map(() => '?').join(', ');
  const { results } = await db
    .prepare(`SELECT tool, plan_key, win, model, day, install_id, ip_hash, input, output, cache_write, cache_read, weighted, samples FROM install_daily WHERE day IN (${marks})`)
    .bind(...days)
    .all();
  const insert = db.prepare(
    `INSERT INTO daily (tool, plan_key, win, model, day, input, output, cache_write, cache_read, weighted, installs, samples)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const statements = [db.prepare(`DELETE FROM daily WHERE day IN (${marks})`).bind(...days)];
  for (const d of combineInstalls(results, MIN_INSTALLS_FOR_CARD, MIN_BUCKETS_FOR_CARD)) {
    statements.push(insert.bind(d.tool, d.plan_key, d.win, d.model, d.day, d.input, d.output, d.cache_write, d.cache_read, d.weighted, d.installs, d.samples));
  }
  await runBatch(db, statements);
}

// Compare the last 3 days with the 14 before. SQL averages per (series, install, period), so the Worker
// gets one row per install and period instead of every sample.
export async function refreshAlerts(db, now) {
  const today = dayOf(now);
  const { recentStart, baseStart } = alertPeriods(today);
  const { results: rows } = await db
    .prepare(
      `SELECT tool, plan_key, win, model, install_id, CASE WHEN day >= ? THEN 'recent' ELSE 'base' END AS period, AVG(weighted) AS w, MAX(ip_hash) AS ip_hash
       FROM install_daily WHERE day >= ? AND day <= ? AND weighted IS NOT NULL
       GROUP BY tool, plan_key, win, model, install_id, period`,
    )
    .bind(recentStart, baseStart, today)
    .all();
  const { results: current } = await db.prepare('SELECT * FROM alerts').all();
  const staleBefore = addDays(today, -ALERT_STALE_DAYS);
  const previous = new Map(current.map((a) => [seriesKey(a), a]));

  const upsert = db.prepare(
    `INSERT INTO alerts (tool, plan_key, win, model, direction, change_pct, since_day, reporters, last_seen_day, active)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
     ON CONFLICT (tool, plan_key, win, model) DO UPDATE SET
       direction = excluded.direction, change_pct = excluded.change_pct, since_day = excluded.since_day,
       reporters = excluded.reporters, last_seen_day = excluded.last_seen_day, active = 1`,
  );
  const event = db.prepare(
    `INSERT INTO alert_events (created_at, tool, plan_key, win, model, direction, change_pct, since_day, reporters)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  // Cleanup first, so an alert seen again today is re-activated by the upserts below.
  const statements = [db.prepare('UPDATE alerts SET active = 0 WHERE active = 1 AND last_seen_day < ?').bind(staleBefore)];
  for (const a of detectAlerts(rows, today)) {
    const old = previous.get(seriesKey(a));
    const stillActive = old && old.active === 1 && old.last_seen_day >= staleBefore;
    const continues = stillActive && old.direction === a.direction;
    const since = continues ? old.since_day : a.since_day;
    statements.push(upsert.bind(a.tool, a.plan_key, a.win, a.model, a.direction, a.change_pct, since, a.reporters, today));
    if (!continues) statements.push(event.bind(now, a.tool, a.plan_key, a.win, a.model, a.direction, a.change_pct, since, a.reporters));
  }
  await runBatch(db, statements);
}

export async function buildSnapshot(db, now) {
  const { results: daily } = await db.prepare('SELECT * FROM daily WHERE day >= ? ORDER BY day').bind(dayOf(now - HISTORY_DAYS * DAY)).all();
  const { results: alerts } = await db.prepare('SELECT * FROM alerts WHERE active = 1 ORDER BY ABS(change_pct) DESC').all();
  const summary = buildSummary(daily, alerts, now);
  await writeSnapshot(db, summary, now);
  return summary;
}

// Drop rate-limit bookkeeping nobody reads any more.
export async function pruneLimits(db, now) {
  await db.batch([
    db.prepare('DELETE FROM usage WHERE hour < ?').bind(Math.floor(now / 3600000) - 25),
    db.prepare('DELETE FROM ip_installs WHERE last_seen < ?').bind(now - 8 * DAY),
  ]);
}

// Delete samples that ended more than 90 days ago. Rows are walked in id (= arrival) order and only the
// oldest PRUNE_BATCH are looked at, so this reads a bounded number of rows and needs no extra index on ended_at.
// Arrival order tracks ended_at closely (samples are at most 9 days old when accepted).
export async function pruneSamples(db, now) {
  await db
    .prepare('DELETE FROM samples WHERE id IN (SELECT id FROM samples ORDER BY id LIMIT ?) AND ended_at < ?')
    .bind(PRUNE_BATCH, now - SAMPLE_RETENTION_DAYS * DAY)
    .run();
}

// Rebuild daily for yesterday, today and the days late samples changed, then clear those dirty days.
// A day re-marked while this ran keeps its row (its marks changed) and is rebuilt on the next run.
export async function rebuildChangedDays(db, now) {
  const today = dayOf(now);
  const { results: dirty } = await db.prepare('SELECT day, marks FROM dirty_days ORDER BY day DESC LIMIT ?').bind(DIRTY_DAYS_PER_RUN).all();
  const days = [...new Set([addDays(today, -1), today, ...dirty.map((d) => d.day)])];
  await rebuildDaily(db, days);
  const clear = db.prepare('DELETE FROM dirty_days WHERE day = ? AND marks = ?');
  await runBatch(db, dirty.map((d) => clear.bind(d.day, d.marks)));
}

// Hourly cron.
export async function recompute(db, now) {
  await rebuildChangedDays(db, now);
  await refreshAlerts(db, now);
  await buildSnapshot(db, now);
  await pruneLimits(db, now);
  await pruneSamples(db, now);
}
