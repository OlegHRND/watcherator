import { MIN_OUTPUT_TOKENS, MAX_IDLE_MS } from './constants.js';
import { idleTooLong } from './outside.js';
import { levelOf, sameWindow, isStaleDrop } from './store.js';

// readings: one tool, one window. Returns crossings in time order.
export function findCrossings(readings) {
  const sorted = [...readings].sort((a, b) => a.ts - b.ts);
  const out = [];
  let prev = sorted[0];
  for (let i = 1; i < sorted.length; i++) {
    const cur = sorted[i];
    const prevLevel = levelOf(prev.pct);
    const level = levelOf(cur.pct);
    // a stale lower level (another session's old value) is not a real drop: ignore it entirely.
    // With an unknown reset time a lower level falls through to a break below.
    if (isStaleDrop(prevLevel, prev.resetsAt, level, cur.resetsAt)) continue;
    if (!sameWindow(prev.resetsAt, cur.resetsAt)) out.push({ ts: cur.ts, level, clean: false });
    else if (level === prevLevel + 1) out.push({ ts: cur.ts, level, clean: true });
    else if (level !== prevLevel) out.push({ ts: cur.ts, level, clean: false });
    prev = cur;
  }
  return out;
}

// A step with a long pause in visible use is dropped: unseen use (claude.ai, the apps) may have moved the limit then.
export function buildSamples({ readings, events, minOutput = MIN_OUTPUT_TOKENS, maxIdleMs = MAX_IDLE_MS }) {
  const crossings = findCrossings(readings);
  const sortedEvents = [...events].sort((a, b) => a.ts - b.ts);
  const samples = [];
  for (let i = 1; i < crossings.length; i++) {
    const a = crossings[i - 1];
    const b = crossings[i];
    if (!a.clean || !b.clean || b.level !== a.level + 1) continue;
    const tokens = {};
    let output = 0;
    const times = [];
    for (const e of sortedEvents) {
      if (e.ts <= a.ts) continue;
      if (e.ts > b.ts) break;
      times.push(e.ts);
      const t = (tokens[e.model] ??= { input: 0, output: 0, cacheWrite: 0, cacheRead: 0 });
      t.input += e.input;
      t.output += e.output;
      t.cacheWrite += e.cacheWrite;
      t.cacheRead += e.cacheRead;
      output += e.output;
    }
    if (output < minOutput) continue;
    if (idleTooLong(times, a.ts, b.ts, maxIdleMs)) continue;
    samples.push({ pctFrom: a.level, pctTo: b.level, startedAt: a.ts, endedAt: b.ts, tokens });
  }
  return samples;
}
