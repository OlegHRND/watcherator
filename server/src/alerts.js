import { median } from './stats.js';
import { addDays, seriesKey } from './aggregate.js';

export const RECENT_DAYS = 3;
export const BASE_DAYS = 14;

// Day ranges (inclusive) for the alert comparison: recent = last 3 UTC days including today, base = 14 before.
export function alertPeriods(today) {
  const recentStart = addDays(today, -(RECENT_DAYS - 1));
  return { recentStart, baseStart: addDays(recentStart, -BASE_DAYS), today };
}

// rows: one per (series, install, period) with w = that install's average weighted value in the period and
// ip_hash = one IP bucket it reported from. A side counts only with minInstalls installs from minBuckets buckets.
export function detectAlerts(rows, today, { threshold = 0.15, minInstalls = 5, minBuckets = 5 } = {}) {
  const series = new Map();
  for (const r of rows) {
    if (r.w == null || (r.period !== 'recent' && r.period !== 'base')) continue;
    const key = seriesKey(r);
    if (!series.has(key)) series.set(key, { r, recent: [], base: [], buckets: { recent: new Set(), base: new Set() } });
    const s = series.get(key);
    s[r.period].push(r.w);
    if (r.ip_hash != null) s.buckets[r.period].add(r.ip_hash);
  }
  const alerts = [];
  const enough = (values, buckets) => values.length >= minInstalls && buckets.size >= minBuckets;
  for (const { r, recent, base, buckets } of series.values()) {
    if (!enough(recent, buckets.recent) || !enough(base, buckets.base)) continue;
    const b = median(base);
    if (!b) continue;
    const change = median(recent) / b - 1;
    if (Math.abs(change) < threshold) continue;
    alerts.push({
      tool: r.tool, plan_key: r.plan_key, win: r.win, model: r.model,
      direction: change < 0 ? 'smaller' : 'bigger',
      change_pct: Math.round(change * 1000) / 10,
      reporters: Math.min(recent.length, base.length),
      since_day: alertPeriods(today).recentStart,
    });
  }
  return alerts;
}
