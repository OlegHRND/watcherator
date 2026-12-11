import { weighted } from './weights.js';

const WINDOWS = new Set(['5h', '7d']);
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const PLANS = new Set([
  ...['free', 'pro', 'max_5x', 'max_20x', 'team', 'enterprise'].map((p) => `claude/${p}`),
  ...['free', 'plus', 'pro', 'team', 'business', 'enterprise', 'edu'].map((p) => `codex/${p}`),
]);
const MODEL = {
  claude: /^claude-[a-z0-9.-]{1,58}$/,
  codex: /^(gpt-|codex|o[0-9])[A-Za-z0-9._-]{0,58}$/,
};
const FORBIDDEN = new Set(['__proto__', 'constructor', 'prototype']);
const FIELDS = ['input', 'output', 'cache_write', 'cache_read'];
const DAY = 86400000;
const MAX_TOKENS = 1e10;

const fail = (error) => ({ ok: false, error });
const isInt = (n, min, max) => Number.isInteger(n) && n >= min && n <= max;
const isPlainObject = (o) => o !== null && typeof o === 'object' && !Array.isArray(o) && [Object.prototype, null].includes(Object.getPrototypeOf(o));

// Models whose name does not fit the tool are dropped (their weight is kept in dropped_weight so a
// sample they dominated is not counted as clean). tokens is a null-prototype object.
export function validateSample(s, now) {
  if (!isPlainObject(s)) return fail('sample must be an object');
  if (!ID.test(s.install_id ?? '')) return fail('bad install_id');
  if (typeof s.collector_version !== 'string' || !s.collector_version || s.collector_version.length > 20) return fail('bad collector_version');
  if (!Object.hasOwn(MODEL, s.tool)) return fail('unknown tool');
  if (!PLANS.has(s.plan_key) || !s.plan_key.startsWith(`${s.tool}/`)) return fail('bad plan_key');
  if (!WINDOWS.has(s.window)) return fail('bad window');
  if (!isInt(s.pct_from, 0, 99) || s.pct_to !== s.pct_from + 1) return fail('pct step must be exactly 1');
  if (!isInt(s.started_at, now - 9 * DAY, now + 5 * 60000)) return fail('bad started_at');
  if (!isInt(s.ended_at, s.started_at + 1, now + 5 * 60000)) return fail('bad ended_at');
  if (!isPlainObject(s.tokens)) return fail('tokens must be an object');
  const entries = Object.entries(s.tokens);
  if (entries.length < 1 || entries.length > 10) return fail('tokens must have 1-10 models');
  const tokens = Object.create(null);
  let output = 0;
  let dropped = 0;
  for (const [model, t] of entries) {
    if (!isPlainObject(t) || !FIELDS.every((f) => isInt(t[f], 0, MAX_TOKENS))) return fail('bad token counts');
    if (FORBIDDEN.has(model) || !MODEL[s.tool].test(model)) {
      dropped += weighted(t);
      continue;
    }
    const clean = Object.create(null);
    for (const f of FIELDS) clean[f] = t[f];
    tokens[model] = clean;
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
      dropped_weight: dropped,
    },
  };
}

// A malformed body (not an object, no samples array, more than 50, several install ids) fails as a whole.
// Otherwise each sample is judged alone: the good ones are kept and the bad ones listed in rejected.
// Fails only when no sample is good.
export function validateBatch(body, now) {
  if (!isPlainObject(body) || !Array.isArray(body.samples) || body.samples.length < 1 || body.samples.length > 50) {
    return fail('samples must be an array of 1-50 items');
  }
  if (new Set(body.samples.map((s) => (isPlainObject(s) ? s.install_id : undefined))).size !== 1) return fail('one install per request');
  const value = [];
  const rejected = [];
  body.samples.forEach((s, index) => {
    const r = validateSample(s, now);
    if (r.ok) value.push(r.value);
    else rejected.push({ index, error: r.error });
  });
  if (!value.length) return { ok: false, error: rejected[0].error, rejected };
  return { ok: true, value, rejected };
}
