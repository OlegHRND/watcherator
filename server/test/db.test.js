import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createD1 } from './d1-shim.js';
import { id, stored } from './helpers.js';
import { storeSamples } from '../src/ingest.js';
import { recompute } from '../src/recompute.js';
import { readSnapshotJson, loadAlertEvents } from '../src/db.js';

const NOW = Date.parse('2026-12-20T12:00:00Z');
const at = (daysAgo, hour = 6) => Date.parse(`2026-12-${String(20 - daysAgo).padStart(2, '0')}T0${hour}:00:00Z`);

// installs report output `base` for days 3..16 ago and `recent` for days 0..2 ago.
async function seedTrend(db, { baseInstalls, recentInstalls, base = 10000, recent = 7500, plan = 'claude/max_5x', bucket = (i) => `net${i}` }) {
  for (let i = 0; i < Math.max(baseInstalls, recentInstalls); i++) {
    const samples = [];
    for (let daysAgo = 16; daysAgo >= 0; daysAgo--) {
      const isRecent = daysAgo < 3;
      if (isRecent ? i >= recentInstalls : i >= baseInstalls) continue;
      samples.push(stored(i, at(daysAgo), isRecent ? recent : base, { plan_key: plan }));
    }
    await storeSamples(db, samples, bucket(i), NOW);
  }
}

test('insert computes dominant-model columns and install_daily medians', async () => {
  const db = createD1();
  const day = at(0);
  await storeSamples(db, [stored(1, day, 1000), stored(1, day + 1, 3000), stored(1, day + 2, 2000),
    stored(1, day + 3, 0, { tokens: { 'claude-a': { input: 0, output: 50, cache_write: 0, cache_read: 0 }, 'claude-b': { input: 0, output: 50, cache_write: 0, cache_read: 0 } } })], 'h', NOW);
  const s = db.rows('SELECT model, output, weighted FROM samples ORDER BY ended_at');
  assert.deepEqual(s.at(-1), { model: null, output: null, weighted: null });
  assert.deepEqual(s[0], { model: 'claude-opus-5-5', output: 1000, weighted: 1002 });
  let [row] = db.rows('SELECT * FROM install_daily');
  assert.deepEqual({ day: row.day, install_id: row.install_id, output: row.output, input: row.input, weighted: row.weighted, samples: row.samples },
    { day: '2026-12-20', install_id: id(1), output: 2000, input: 10, weighted: 2002, samples: 3 });
  await storeSamples(db, [stored(1, day + 4, 5000), stored(1, day + 2, 9999)], 'h', NOW); // second one is a duplicate
  [row] = db.rows('SELECT * FROM install_daily');
  assert.equal(row.samples, 4);
  assert.equal(row.output, 2500);
});

test('cron writes daily rows for every series with data, for yesterday, today and late (dirty) days', async () => {
  const db = createD1();
  for (let i = 0; i < 3; i++) await storeSamples(db, [stored(i, at(0), 1000 * (i + 1)), stored(i, at(1), 500), stored(i, at(5), 500)], i ? 'net1' : 'net0', NOW);
  for (let i = 0; i < 2; i++) await storeSamples(db, [stored(i, at(0), 1000, { plan_key: 'claude/pro' })], `net${i}`, NOW);
  for (let i = 0; i < 4; i++) await storeSamples(db, [stored(i, at(0), 1000, { plan_key: 'claude/team' })], 'office', NOW);
  await recompute(db, NOW);
  const rows = db.rows('SELECT plan_key, day, output, installs, samples FROM daily ORDER BY day');
  assert.deepEqual(rows.filter((r) => r.plan_key === 'claude/max_5x'), [
    { plan_key: 'claude/max_5x', day: '2026-12-15', output: 500, installs: 3, samples: 3 },
    { plan_key: 'claude/max_5x', day: '2026-12-19', output: 500, installs: 3, samples: 3 },
    { plan_key: 'claude/max_5x', day: '2026-12-20', output: 2000, installs: 3, samples: 3 },
  ]);
  // fewer installs or one network: still shown
  assert.ok(rows.some((r) => r.plan_key === 'claude/team' && r.installs === 1), 'a single reporter on one network is shown');
});

test('alert raised with 5+5 installs, not with 4, and logged once in alert_events', async () => {
  const db = createD1();
  await seedTrend(db, { baseInstalls: 5, recentInstalls: 5 });
  await seedTrend(db, { baseInstalls: 4, recentInstalls: 5, plan: 'claude/pro' });
  await recompute(db, NOW);
  const alerts = db.rows('SELECT plan_key, direction, change_pct, since_day, reporters, active FROM alerts');
  assert.deepEqual(alerts, [{ plan_key: 'claude/max_5x', direction: 'smaller', change_pct: -25, since_day: '2026-12-18', reporters: 5, active: 1 }]);
  await recompute(db, NOW + 3600000);
  const events = await loadAlertEvents(db);
  assert.equal(events.length, 1);
  assert.equal(events[0].direction, 'smaller');
  assert.equal(events[0].created_at, NOW);
});

test('cleanup deactivates alerts not seen for more than 3 days', async () => {
  const db = createD1();
  db.sqlite.exec(`INSERT INTO alerts VALUES ('claude','claude/pro','5h','m','smaller',-30,'2026-12-10',6,'2026-12-16',1),
                                            ('claude','claude/pro','7d','m','smaller',-30,'2026-12-10',6,'2026-12-17',1)`);
  await recompute(db, NOW);
  assert.deepEqual(db.rows('SELECT win, active FROM alerts ORDER BY win'), [{ win: '5h', active: 0 }, { win: '7d', active: 1 }]);
});

test('since_day is kept while the direction holds, reset on a flip or after going inactive', async () => {
  const db = createD1();
  await seedTrend(db, { baseInstalls: 5, recentInstalls: 5 });
  const insert = (direction, since, lastSeen, active) =>
    db.sqlite.exec(`DELETE FROM alerts; INSERT INTO alerts VALUES ('claude','claude/max_5x','5h','claude-opus-5-5','${direction}',20,'${since}',5,'${lastSeen}',${active})`);
  const since = () => db.rows('SELECT since_day, direction FROM alerts')[0];

  insert('smaller', '2026-12-12', '2026-12-19', 1);
  await recompute(db, NOW);
  assert.deepEqual(since(), { since_day: '2026-12-12', direction: 'smaller' });
  assert.equal((await loadAlertEvents(db)).length, 0);

  insert('bigger', '2026-12-12', '2026-12-19', 1);
  await recompute(db, NOW);
  assert.deepEqual(since(), { since_day: '2026-12-18', direction: 'smaller' });
  assert.equal((await loadAlertEvents(db)).length, 1);

  insert('smaller', '2026-12-01', '2026-12-05', 0);
  await recompute(db, NOW);
  assert.deepEqual(since(), { since_day: '2026-12-18', direction: 'smaller' });
  assert.equal((await loadAlertEvents(db)).length, 2);
});

test('snapshot: empty summary before the first cron, then the stored one', async () => {
  const db = createD1();
  const empty = JSON.parse(await readSnapshotJson(db, NOW));
  assert.deepEqual(empty.cards, []);
  assert.deepEqual(empty.alerts, []);
  await seedTrend(db, { baseInstalls: 6, recentInstalls: 6 });
  await recompute(db, NOW);
  const snap = JSON.parse(await readSnapshotJson(db, NOW + 1));
  assert.equal(snap.generated_at, new Date(NOW).toISOString());
  assert.equal(snap.cards.length, 1);
  assert.equal(snap.cards[0].models[0].latest.installs, 6);
  assert.equal(snap.alerts.length, 1);
  assert.equal(db.rows('SELECT COUNT(*) AS n FROM snapshot')[0].n, 1);
});

test('5+5 installs all from one IP bucket raise no alert; from 5 buckets they do', async () => {
  const one = createD1();
  await seedTrend(one, { baseInstalls: 5, recentInstalls: 5, bucket: () => 'office' });
  await recompute(one, NOW);
  assert.deepEqual(one.rows('SELECT * FROM alerts'), []);
  const five = createD1();
  await seedTrend(five, { baseInstalls: 5, recentInstalls: 5, bucket: (i) => `net${i}` });
  await recompute(five, NOW);
  assert.deepEqual(five.rows('SELECT direction, reporters FROM alerts'), [{ direction: 'smaller', reporters: 5 }]);
});

test('cron deletes samples that ended more than 90 days ago', async () => {
  const db = createD1();
  const DAY = 86400000;
  await storeSamples(db, [stored(1, NOW - 91 * DAY, 100), stored(1, NOW - 89 * DAY, 100), stored(1, NOW - DAY, 100)], 'net1', NOW);
  await recompute(db, NOW);
  assert.deepEqual(db.rows('SELECT ended_at FROM samples ORDER BY ended_at').map((r) => r.ended_at), [NOW - 89 * DAY, NOW - DAY]);
});

test('a late sample for 6 days ago reaches daily after the cron, and its dirty day is cleared', async () => {
  const db = createD1();
  for (let i = 0; i < 3; i++) await storeSamples(db, [stored(i, at(0), 1000)], `net${i}`, NOW);
  await recompute(db, NOW);
  assert.deepEqual(db.rows('SELECT day FROM daily'), [{ day: '2026-12-20' }]);
  for (let i = 0; i < 3; i++) await storeSamples(db, [stored(i, at(6), 700)], `net${i}`, NOW + 1000);
  assert.ok(db.rows('SELECT day FROM dirty_days').some((r) => r.day === '2026-12-14'));
  await recompute(db, NOW + 3600000);
  assert.deepEqual(db.rows("SELECT output, installs FROM daily WHERE day = '2026-12-14'"), [{ output: 700, installs: 3 }]);
  assert.deepEqual(db.rows('SELECT day FROM dirty_days'), []);
});

test('a day marked dirty while the cron runs is kept for the next run', async () => {
  const db = createD1();
  await storeSamples(db, [stored(1, at(6), 700)], 'net1', NOW);
  const realBatch = db.batch.bind(db);
  let marked = false;
  db.batch = async (statements) => {
    if (!marked && statements.some((s) => /^\s*DELETE FROM daily/.test(s.sql))) {
      marked = true;
      await storeSamples(db, [stored(2, at(6), 800)], 'net2', NOW + 5000);
    }
    return realBatch(statements);
  };
  await recompute(db, NOW + 3600000);
  assert.deepEqual(db.rows('SELECT day FROM dirty_days'), [{ day: '2026-12-14' }]);
});
