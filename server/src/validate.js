const TOOLS = new Set(['claude', 'codex']);
const WINDOWS = new Set(['5h', '7d']);
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const PLAN = /^[a-z0-9_]+\/[a-z0-9_.-]{1,40}$/;
const MODEL = /^[A-Za-z0-9._:\-[\]]{1,64}$/;
const FIELDS = ['input', 'output', 'cache_write', 'cache_read'];
const DAY = 86400000;
const MAX_TOKENS = 1e10;

const fail = (error) => ({ ok: false, error });
const isInt = (n, min, max) => Number.isInteger(n) && n >= min && n <= max;

export function validateSample(s, now) {
  if (!s || typeof s !== 'object') return fail('sample must be an object');
  if (!ID.test(s.install_id ?? '')) return fail('bad install_id');
  if (typeof s.collector_version !== 'string' || !s.collector_version || s.collector_version.length > 20) return fail('bad collector_version');
  if (!TOOLS.has(s.tool)) return fail('unknown tool');
  if (!PLAN.test(s.plan_key ?? '') || !s.plan_key.startsWith(`${s.tool}/`)) return fail('bad plan_key');
  if (!WINDOWS.has(s.window)) return fail('bad window');
  if (!isInt(s.pct_from, 0, 99) || s.pct_to !== s.pct_from + 1) return fail('pct step must be exactly 1');
  if (!isInt(s.started_at, now - 9 * DAY, now + 5 * 60000)) return fail('bad started_at');
  if (!isInt(s.ended_at, s.started_at + 1, now + 5 * 60000)) return fail('bad ended_at');
  const models = s.tokens && typeof s.tokens === 'object' ? Object.entries(s.tokens) : [];
  if (models.length < 1 || models.length > 10) return fail('tokens must have 1-10 models');
  const tokens = {};
  let output = 0;
  for (const [model, t] of models) {
    if (!MODEL.test(model)) return fail('bad model name');
    if (!t || !FIELDS.every((f) => isInt(t[f], 0, MAX_TOKENS))) return fail('bad token counts');
    tokens[model] = Object.fromEntries(FIELDS.map((f) => [f, t[f]]));
    output += t.output;
  }
  if (output < 1) return fail('no output tokens');
  return {
    ok: true,
    value: {
      install_id: s.install_id,
      collector_version: s.collector_version,
      tool: s.tool,
      plan_key: s.plan_key,
      win: s.window,
      pct_from: s.pct_from,
      started_at: s.started_at,
      ended_at: s.ended_at,
      tokens,
    },
  };
}

export function validateBatch(body, now) {
  if (!body || !Array.isArray(body.samples) || body.samples.length < 1 || body.samples.length > 50) {
    return fail('samples must be an array of 1-50 items');
  }
  const value = [];
  for (const s of body.samples) {
    const r = validateSample(s, now);
    if (!r.ok) return r;
    value.push(r.value);
  }
  if (new Set(value.map((v) => v.install_id)).size !== 1) return fail('one install per request');
  return { ok: true, value };
}
