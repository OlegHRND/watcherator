import { combine, withDominantModel, seriesKey, dayOf } from './aggregate.js';

const DAY = 86400000;

export function detectAlerts(rows, now, { threshold = 0.15, minInstalls = 5, recentDays = 3, baseDays = 14 } = {}) {
  const recentStart = now - recentDays * DAY;
  const baseStart = recentStart - baseDays * DAY;
  const series = new Map();
  for (const r of withDominantModel(rows)) {
    if (r.ended_at < baseStart || r.ended_at > now) continue;
    const key = seriesKey(r, r._model);
    if (!series.has(key)) series.set(key, { recent: [], base: [] });
    series.get(key)[r.ended_at >= recentStart ? 'recent' : 'base'].push(r);
  }
  const alerts = [];
  for (const [key, s] of series) {
    const recent = combine(s.recent);
    const base = combine(s.base);
    if (recent.installs < minInstalls || base.installs < minInstalls || !base.weighted) continue;
    const change = recent.weighted / base.weighted - 1;
    if (Math.abs(change) < threshold) continue;
    const [tool, plan_key, win, model] = key.split('|');
    alerts.push({
      tool, plan_key, win, model,
      direction: change < 0 ? 'smaller' : 'bigger',
      change_pct: Math.round(change * 1000) / 10,
      reporters: Math.min(recent.installs, base.installs),
      since_day: dayOf(recentStart),
    });
  }
  return alerts;
}
