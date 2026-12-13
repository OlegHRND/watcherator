// Checks against use the collector cannot see. Such use moves the limit too, so a 1% step would look as
// if it bought fewer tokens than it really does.
import { MAX_IDLE_MS, LOW_SAMPLE_RATIO, HISTORY_SIZE, MIN_HISTORY } from './constants.js';

// Same weights as the server (API price ratios against one output token).
export function weightOf(t) {
  return t.output + 0.2 * t.input + 0.25 * t.cacheWrite + 0.02 * t.cacheRead;
}

// The longest stretch inside [from, to] with no visible token event (eventTimes sorted).
export function longestIdle(eventTimes, from, to) {
  let last = from;
  let longest = 0;
  for (const ts of eventTimes) {
    if (ts <= from) continue;
    if (ts > to) break;
    longest = Math.max(longest, ts - last);
    last = ts;
  }
  return Math.max(longest, to - last);
}

export const idleTooLong = (eventTimes, from, to, maxIdleMs = MAX_IDLE_MS) => longestIdle(eventTimes, from, to) > maxIdleMs;

// The model with at least 90% of the sample's weight, or null for a mix.
export function dominantModel(tokens) {
  let total = 0;
  let best = null;
  let bestW = -1;
  for (const [model, t] of Object.entries(tokens)) {
    const w = weightOf(t);
    total += w;
    if (w > bestW) [best, bestW] = [model, w];
  }
  return total > 0 && bestW >= 0.9 * total ? best : null;
}

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

// Keeps samples whose weight is not far below this install's own recent median for the same model.
// history: { [key]: number[] } (kept in state), updated with every sample that passes. Mixed samples
// (no dominant model) are not compared. Returns { kept, dropped }.
export function filterLow(samples, history, keyPrefix, { ratio = LOW_SAMPLE_RATIO, size = HISTORY_SIZE, min = MIN_HISTORY } = {}) {
  const kept = [];
  const dropped = [];
  for (const s of samples) {
    const model = dominantModel(s.tokens);
    if (!model) {
      kept.push(s);
      continue;
    }
    const key = `${keyPrefix}:${model}`;
    const past = history[key] ?? [];
    const w = Object.values(s.tokens).reduce((sum, t) => sum + weightOf(t), 0);
    if (past.length >= min && w < ratio * median(past)) {
      dropped.push(s);
      continue;
    }
    history[key] = [...past, w].slice(-size);
    kept.push(s);
  }
  return { kept, dropped };
}
