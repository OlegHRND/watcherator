import { median } from './stats.js';
import { weighted } from './weights.js';

export const FIELDS = ['input', 'output', 'cache_write', 'cache_read'];
export const VALUES = [...FIELDS, 'weighted'];
export const DAY = 86400000;

export const dayOf = (ms) => new Date(ms).toISOString().slice(0, 10);
export const dayStart = (day) => Date.parse(`${day}T00:00:00Z`);
export const addDays = (day, n) => dayOf(dayStart(day) + n * DAY);
export const seriesKey = (r) => [r.tool, r.plan_key, r.win, r.model].join('|');

// The model holding >= share of the sample's weight, or null. extraWeight is weight from dropped models.
export function dominantModel(tokens, share = 0.9, extraWeight = 0) {
  let total = extraWeight;
  let best = null;
  let bestWeight = -1;
  for (const [model, t] of Object.entries(tokens)) {
    const w = weighted(t);
    total += w;
    if (w > bestWeight) {
      best = model;
      bestWeight = w;
    }
  }
  return total > 0 && bestWeight / total >= share ? best : null;
}

// Columns stored with each sample: the dominant model's numbers, or all NULL when mixed.
export function sampleColumns(sample) {
  const model = dominantModel(sample.tokens, 0.9, sample.dropped_weight ?? 0);
  if (!model) return { model: null, input: null, output: null, cache_write: null, cache_read: null, weighted: null };
  const t = sample.tokens[model];
  return { model, ...Object.fromEntries(FIELDS.map((f) => [f, t[f]])), weighted: weighted(t) };
}

// Per-field medians of rows that carry input/output/cache_write/cache_read/weighted.
export function medians(rows) {
  return Object.fromEntries(VALUES.map((f) => [f, median(rows.map((r) => r[f]).filter((v) => v != null))]));
}

// install_daily rows -> daily rows: per series and day, the median across installs. Needs at least
// minInstalls installs from at least minBuckets distinct IP buckets.
export function combineInstalls(rows, minInstalls, minBuckets) {
  const groups = new Map();
  for (const r of rows) {
    const key = `${seriesKey(r)}|${r.day}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(r);
  }
  const out = [];
  for (const list of groups.values()) {
    if (list.length < minInstalls || new Set(list.map((r) => r.ip_hash)).size < minBuckets) continue;
    const { tool, plan_key, win, model, day } = list[0];
    out.push({ tool, plan_key, win, model, day, ...medians(list), installs: list.length, samples: list.reduce((n, r) => n + r.samples, 0) });
  }
  return out;
}
