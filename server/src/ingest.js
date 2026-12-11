import { dayOf, dayStart, medians, sampleColumns, DAY } from './aggregate.js';
import { runBatch } from './db.js';

const HOUR = 3600000;
export const LIMITS = { perInstallPerDay: 300, perIpPerDay: 1000, installsPerIp: 20, installWindowDays: 7 };

// Returns an error message when this request would go over a limit, else null.
// Reads at most 48 usage rows and a handful of ip_installs rows.
export async function checkLimits(db, { installId, ipHash, count, now }) {
  const sinceHour = Math.floor(now / HOUR) - 24;
  const [usage, installs] = await db.batch([
    db.prepare('SELECT key, SUM(n) AS n FROM usage WHERE key IN (?, ?) AND hour > ? GROUP BY key').bind(`i:${installId}`, `ip:${ipHash}`, sinceHour),
    db.prepare('SELECT install_id FROM ip_installs WHERE ip_hash = ? AND last_seen > ?').bind(ipHash, now - LIMITS.installWindowDays * DAY),
  ]);
  const used = Object.fromEntries(usage.results.map((r) => [r.key, r.n]));
  if ((used[`i:${installId}`] ?? 0) + count > LIMITS.perInstallPerDay) return 'daily limit reached';
  if ((used[`ip:${ipHash}`] ?? 0) + count > LIMITS.perIpPerDay) return 'daily limit reached';
  const known = installs.results.map((r) => r.install_id);
  if (!known.includes(installId) && known.length >= LIMITS.installsPerIp) return 'too many installs from this network';
  return null;
}

// Insert samples (with their dominant-model columns), count usage, then refresh install_daily for every
// (series, day) the samples touched by re-reading that install's samples for the day.
export async function storeSamples(db, samples, ipHash, now) {
  const insert = db.prepare(
    `INSERT OR IGNORE INTO samples (install_id, ip_hash, received_at, collector_version, tool, plan_key, win, pct_from, started_at, ended_at, tokens,
       model, input, output, cache_write, cache_read, weighted)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const installId = samples[0].install_id;
  const hour = Math.floor(now / HOUR);
  const bumpUsage = db.prepare('INSERT INTO usage (key, hour, n) VALUES (?, ?, ?) ON CONFLICT (key, hour) DO UPDATE SET n = n + excluded.n');
  const touched = new Map();
  const writes = samples.map((s) => {
    const c = sampleColumns(s);
    if (c.model) {
      const t = { install_id: s.install_id, tool: s.tool, plan_key: s.plan_key, win: s.win, model: c.model, day: dayOf(s.ended_at) };
      touched.set(Object.values(t).join('|'), t);
    }
    return insert.bind(s.install_id, ipHash, now, s.collector_version, s.tool, s.plan_key, s.win, s.pct_from, s.started_at, s.ended_at,
      JSON.stringify(s.tokens), c.model, c.input, c.output, c.cache_write, c.cache_read, c.weighted);
  });
  writes.push(
    bumpUsage.bind(`i:${installId}`, hour, samples.length),
    bumpUsage.bind(`ip:${ipHash}`, hour, samples.length),
    db.prepare('INSERT INTO ip_installs (ip_hash, install_id, last_seen) VALUES (?, ?, ?) ON CONFLICT (ip_hash, install_id) DO UPDATE SET last_seen = excluded.last_seen')
      .bind(ipHash, installId, now),
  );
  await runBatch(db, writes);
  await refreshInstallDaily(db, [...touched.values()], ipHash);
}

export async function refreshInstallDaily(db, keys, ipHash) {
  if (!keys.length) return;
  const read = db.prepare(
    `SELECT input, output, cache_write, cache_read, weighted FROM samples
     WHERE install_id = ? AND tool = ? AND win = ? AND ended_at >= ? AND ended_at < ? AND plan_key = ? AND model = ?`,
  );
  const reads = await runBatch(db, keys.map((k) => read.bind(k.install_id, k.tool, k.win, dayStart(k.day), dayStart(k.day) + DAY, k.plan_key, k.model)));
  const upsert = db.prepare(
    `INSERT INTO install_daily (tool, plan_key, win, model, day, install_id, ip_hash, input, output, cache_write, cache_read, weighted, samples)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (tool, plan_key, win, model, day, install_id) DO UPDATE SET
       ip_hash = excluded.ip_hash, input = excluded.input, output = excluded.output, cache_write = excluded.cache_write, cache_read = excluded.cache_read,
       weighted = excluded.weighted, samples = excluded.samples`,
  );
  const markDirty = db.prepare('INSERT INTO dirty_days (day, marks) VALUES (?, 1) ON CONFLICT (day) DO UPDATE SET marks = marks + 1');
  const writes = [];
  const days = new Set();
  keys.forEach((k, i) => {
    const rows = reads[i].results;
    if (!rows.length) return;
    const m = medians(rows);
    days.add(k.day);
    writes.push(upsert.bind(k.tool, k.plan_key, k.win, k.model, k.day, k.install_id, ipHash, m.input, m.output, m.cache_write, m.cache_read, m.weighted, rows.length));
  });
  for (const day of days) writes.push(markDirty.bind(day));
  await runBatch(db, writes);
}
