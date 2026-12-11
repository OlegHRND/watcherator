const WINDOWS = { 300: '5h', 10080: '7d' };
const KEYS = ['input_tokens', 'cached_input_tokens', 'cache_write_input_tokens', 'output_tokens'];

const pick = (u) => Object.fromEntries(KEYS.map((k) => [k, Number(u?.[k]) || 0]));

// Unix seconds of the window reset: resets_at, else the line's time plus resets_in_seconds, else null.
function resetsAtOf(r, ts) {
  if (typeof r.resets_at === 'number') return r.resets_at;
  if (typeof r.resets_in_seconds === 'number') return Math.round(ts / 1000) + r.resets_in_seconds;
  return null;
}

// ctx is per log file and persisted between runs: { model, total }
export function parseCodexLine(line, ctx) {
  let o;
  try {
    o = JSON.parse(line);
  } catch {
    return null;
  }
  const p = o?.payload;
  if (!p || typeof p !== 'object') return null;
  if (o.type === 'turn_context') {
    if (typeof p.model === 'string') ctx.model = p.model;
    return null;
  }
  if (o.type !== 'event_msg' || p.type !== 'token_count') return null;
  const ts = Date.parse(o.timestamp);
  if (!Number.isFinite(ts)) return null;

  const result = { event: null, readings: [] };
  const totalRaw = p.info?.total_token_usage;
  if (totalRaw) {
    const total = pick(totalRaw);
    const prev = ctx.total ?? pick({});
    let d = Object.fromEntries(KEYS.map((k) => [k, total[k] - prev[k]]));
    if (Object.values(d).some((v) => v < 0)) d = pick(p.info.last_token_usage);
    ctx.total = total;
    if (ctx.model) {
      const cached = d.cached_input_tokens;
      const event = {
        ts,
        model: ctx.model,
        input: Math.max(0, d.input_tokens - cached),
        output: d.output_tokens,
        cacheWrite: d.cache_write_input_tokens,
        cacheRead: cached,
      };
      if (event.input + event.output + event.cacheWrite + event.cacheRead > 0) result.event = event;
    }
  }

  const rl = p.rate_limits;
  if (rl && (rl.limit_id == null || rl.limit_id === 'codex')) {
    for (const key of ['primary', 'secondary']) {
      const r = rl[key];
      const window = r && WINDOWS[r.window_minutes];
      if (window && typeof r.used_percent === 'number') {
        result.readings.push({ ts, window, pct: r.used_percent, resetsAt: resetsAtOf(r, ts) });
      }
    }
  }
  return result;
}
