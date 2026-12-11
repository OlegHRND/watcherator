import { median } from './stats.js';
import { weighted } from './weights.js';

export const FIELDS = ['input', 'output', 'cache_write', 'cache_read'];

export const dayOf = (ms) => new Date(ms).toISOString().slice(0, 10);

export function dominantModel(tokens, share = 0.9) {
  let total = 0;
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

export const seriesKey = (r, model) => [r.tool, r.plan_key, r.win, model].join('|');

// rows carry _model (their dominant model). Each install counts once: its own median first.
export function combine(rows) {
  const byInstall = new Map();
  for (const r of rows) {
    if (!byInstall.has(r.install_id)) byInstall.set(r.install_id, []);
    byInstall.get(r.install_id).push(r.tokens[r._model]);
  }
  const perInstall = [...byInstall.values()].map((list) => {
    const o = { weighted: median(list.map(weighted)) };
    for (const f of FIELDS) o[f] = median(list.map((t) => t[f]));
    return o;
  });
  const out = { installs: perInstall.length, samples: rows.length };
  for (const f of [...FIELDS, 'weighted']) out[f] = median(perInstall.map((x) => x[f]));
  return out;
}

export function withDominantModel(rows) {
  return rows.flatMap((r) => {
    const model = dominantModel(r.tokens);
    return model ? [{ ...r, _model: model }] : [];
  });
}

export function aggregateDaily(rows) {
  const groups = new Map();
  for (const r of withDominantModel(rows)) {
    const key = `${seriesKey(r, r._model)}|${dayOf(r.ended_at)}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(r);
  }
  return [...groups.entries()].map(([key, list]) => {
    const [tool, plan_key, win, model, day] = key.split('|');
    return { tool, plan_key, win, model, day, ...combine(list) };
  });
}
