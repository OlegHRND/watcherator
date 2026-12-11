// Writes server/seed.sql: 6 installs on 6 different networks, 17 days, the limit shrinks by 25% in the last 3 UTC days.
// Runs the real ingest code on an in-memory SQLite copy of the schema, then dumps the tables, so
// samples, install_daily and daily are all consistent. Alerts and the snapshot come from the cron.
import fs from 'node:fs';
import { createD1 } from '../test/d1-shim.js';
import { storeSamples } from '../src/ingest.js';
import { rebuildDaily } from '../src/recompute.js';
import { addDays, dayOf, dayStart } from '../src/aggregate.js';

const now = Date.now();
const today = dayOf(now);
const db = createD1();
const days = [];
for (let install = 0; install < 6; install++) {
  const id = `00000000-0000-4000-8000-00000000000${install}`;
  const samples = [];
  for (let daysAgo = 16; daysAgo >= 0; daysAgo--) {
    const day = addDays(today, -daysAgo);
    if (install === 0) days.push(day);
    for (let k = 0; k < 3; k++) {
      const ended = daysAgo === 0 ? now - (k * 6 + install + 1) * 60000 : dayStart(day) + (6 + 3 * k) * 3600000 + install * 60000;
      // a real limit cut shrinks every token type together
      const f = (daysAgo < 3 ? 0.75 : 1) * (0.95 + Math.random() * 0.1);
      const r = (n) => Math.round(n * f);
      samples.push({
        install_id: id, collector_version: 'seed', tool: 'claude', plan_key: 'claude/max_5x', win: '5h', pct_from: k + 10,
        started_at: ended - 1800000, ended_at: ended,
        tokens: { 'claude-opus-5-5': { input: r(40), output: r(10000), cache_write: r(20000), cache_read: r(900000) } },
      });
    }
  }
  await storeSamples(db, samples, `seed-net-${install}`, now);
}
await rebuildDaily(db, days);

const sqlValue = (v) => (v === null ? 'NULL' : typeof v === 'number' ? String(v) : `'${String(v).replaceAll("'", "''")}'`);
const tables = ['samples', 'install_daily', 'daily'];
const lines = ['DELETE FROM samples;', 'DELETE FROM install_daily;', 'DELETE FROM daily;', 'DELETE FROM alerts;', 'DELETE FROM alert_events;',
  'DELETE FROM snapshot;', 'DELETE FROM usage;', 'DELETE FROM ip_installs;', 'DELETE FROM dirty_days;'];
for (const table of tables) {
  for (const row of db.rows(`SELECT * FROM ${table}`)) {
    lines.push(`INSERT INTO ${table} (${Object.keys(row).join(', ')}) VALUES (${Object.values(row).map(sqlValue).join(', ')});`);
  }
}
fs.writeFileSync(new URL('../seed.sql', import.meta.url), lines.join('\n') + '\n');
const count = (t) => db.rows(`SELECT COUNT(*) AS n FROM ${t}`)[0].n;
console.log(`wrote server/seed.sql: ${tables.map((t) => `${count(t)} ${t}`).join(', ')}`);
