export const DAY = 86400000;
export const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const T = (output) => ({ input: 10, output, cache_write: 0, cache_read: 0 });

// A validated-shape sample (what validateBatch returns).
export const stored = (install, endedAt, output, over = {}) => ({
  install_id: id(install), collector_version: 't', tool: 'claude', plan_key: 'claude/max_5x', win: '5h',
  pct_from: 10, started_at: endedAt - 1000, ended_at: endedAt, tokens: { 'claude-opus-5-5': T(output) }, ...over,
});

// A wire-shape sample (what the collector posts).
export const wire = (install, endedAt, over = {}) => ({
  install_id: id(install), collector_version: '0.1.0', tool: 'claude', plan_key: 'claude/max_5x', window: '5h',
  pct_from: 10, pct_to: 11, started_at: endedAt - 60000, ended_at: endedAt, tokens: { 'claude-opus-5-5': T(3500) }, ...over,
});
