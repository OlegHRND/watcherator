import { buildSummary } from './summary.js';

export const BATCH_LIMIT = 50;

// db.batch in chunks of at most 50 statements. Returns all results in order.
export async function runBatch(db, statements) {
  const results = [];
  for (let i = 0; i < statements.length; i += BATCH_LIMIT) {
    results.push(...(await db.batch(statements.slice(i, i + BATCH_LIMIT))));
  }
  return results;
}

// The stored summary JSON string, or an empty summary when the cron has not run yet.
export async function readSnapshotJson(db, now) {
  const row = await db.prepare('SELECT json FROM snapshot WHERE id = 1').first();
  return row?.json ?? JSON.stringify(buildSummary([], [], now));
}

export async function writeSnapshot(db, summary, now) {
  await db
    .prepare('INSERT INTO snapshot (id, json, generated_at) VALUES (1, ?, ?) ON CONFLICT (id) DO UPDATE SET json = excluded.json, generated_at = excluded.generated_at')
    .bind(JSON.stringify(summary), now)
    .run();
}

export async function loadAlertEvents(db, limit = 50) {
  const { results } = await db.prepare('SELECT * FROM alert_events ORDER BY id DESC LIMIT ?').bind(limit).all();
  return results;
}
