export function parseClaudeLine(line) {
  let o;
  try {
    o = JSON.parse(line);
  } catch {
    return null;
  }
  if (o?.type !== 'assistant') return null;
  const m = o.message;
  const u = m?.usage;
  const ts = Date.parse(o.timestamp);
  if (!u || !m.id || typeof m.model !== 'string' || m.model.startsWith('<') || !Number.isFinite(ts)) return null;
  return {
    id: m.id,
    ts,
    model: m.model,
    input: u.input_tokens || 0,
    output: u.output_tokens || 0,
    cacheWrite: u.cache_creation_input_tokens || 0,
    cacheRead: u.cache_read_input_tokens || 0,
  };
}

export function parseReadingLine(line) {
  try {
    const r = JSON.parse(line);
    if ((r.window === '5h' || r.window === '7d') && Number.isFinite(r.ts) && typeof r.pct === 'number') {
      return { ts: r.ts, window: r.window, pct: r.pct, resetsAt: r.resetsAt ?? null };
    }
  } catch {
    // skip
  }
  return null;
}

const EVENT_WINDOWS = [
  ['five_hour', '5h'],
  ['seven_day', '7d'],
];

// A line of claude-events.jsonl ({ts, event}) written by the VS Code launcher: readings of both windows.
export function parseClaudeEventLine(line) {
  let o;
  try {
    o = JSON.parse(line);
  } catch {
    return [];
  }
  const windows = o?.event?.type === 'rate_limit_event' ? o.event.rate_limit_info?.unifiedWindows : null;
  if (!windows || !Number.isFinite(o.ts)) return [];
  const out = [];
  for (const [key, window] of EVENT_WINDOWS) {
    const u = windows[key]?.utilization;
    if (typeof u !== 'number' || !Number.isFinite(u)) continue;
    // utilization is a fraction; rounding drops float noise (0.29 * 100 = 28.999999999999996)
    out.push({ ts: o.ts, window, pct: Math.round(u * 10000) / 100, resetsAt: windows[key].resetsAt ?? null });
  }
  return out;
}

// A {ts, modelUsage} line of claude-events.jsonl: the token totals of one headless run that keeps no
// transcript (written by the launcher). One event per model; the id keeps a re-read line from counting twice.
export function parseClaudeUsageLine(line) {
  let o;
  try {
    o = JSON.parse(line);
  } catch {
    return [];
  }
  const mu = o?.modelUsage;
  if (!mu || typeof mu !== 'object' || !Number.isFinite(o.ts)) return [];
  const n = (v) => (Number.isFinite(v) && v > 0 ? v : 0);
  const out = [];
  for (const [model, u] of Object.entries(mu)) {
    if (!u || typeof u !== 'object' || model.startsWith('<')) continue;
    out.push({
      id: `run:${o.ts}:${model}`,
      ts: o.ts,
      model,
      input: n(u.inputTokens),
      output: n(u.outputTokens),
      cacheWrite: n(u.cacheCreationInputTokens),
      cacheRead: n(u.cacheReadInputTokens),
    });
  }
  return out;
}
