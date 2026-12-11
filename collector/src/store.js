import { KEEP_MS, RESET_TOLERANCE_S } from './constants.js';

const FIELDS = ['input', 'output', 'cacheWrite', 'cacheRead'];

export function mergeEvents(existing, incoming) {
  const byId = new Map();
  const out = [];
  for (const e of existing) {
    if (e.id) byId.set(e.id, e);
    out.push(e);
  }
  for (const e of incoming) {
    const prev = e.id ? byId.get(e.id) : undefined;
    if (prev) {
      for (const f of FIELDS) prev[f] = Math.max(prev[f], e[f]);
    } else {
      if (e.id) byId.set(e.id, e);
      out.push(e);
    }
  }
  return out;
}

export function prune(list, now, keepMs = KEEP_MS) {
  return list.filter((x) => x.ts >= now - keepMs);
}

export const levelOf = (pct) => Math.floor(pct + 1e-9);

export function sameWindow(a, b) {
  return Math.abs((a ?? 0) - (b ?? 0)) <= RESET_TOLERANCE_S;
}

// A lower level in the same window is another session's stale value only when both resets are known.
// With an unknown reset it may be a real reset, so the caller treats it as a break instead.
export function isStaleDrop(prevLevel, prevResetsAt, level, resetsAt) {
  return prevResetsAt != null && resetsAt != null && sameWindow(prevResetsAt, resetsAt) && level < prevLevel;
}

export function levelChanged(prev, level, resetsAt) {
  return !prev || prev.level !== level || !sameWindow(prev.resetsAt, resetsAt);
}
