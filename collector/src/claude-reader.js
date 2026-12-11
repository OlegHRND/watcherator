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
