import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateBatch } from '../src/validate.js';

const NOW = Date.parse('2026-12-11T12:00:00Z');
const sample = (over = {}) => ({
  install_id: '11111111-2222-4333-8444-555555555555',
  collector_version: '0.1.0',
  tool: 'claude',
  plan_key: 'claude/max_5x',
  window: '5h',
  pct_from: 8,
  pct_to: 9,
  started_at: NOW - 3600000,
  ended_at: NOW - 60000,
  tokens: { 'claude-opus-5-5': { input: 10, output: 3500, cache_write: 0, cache_read: 2000 } },
  ...over,
});

test('accepts a good batch and normalises window -> win', () => {
  const r = validateBatch({ samples: [sample()] }, NOW);
  assert.equal(r.ok, true);
  assert.equal(r.value[0].win, '5h');
  assert.equal(r.value[0].window, undefined);
});

const bad = [
  ['no samples', {}],
  ['empty', { samples: [] }],
  ['too many', { samples: Array(51).fill(sample()) }],
  ['bad id', { samples: [sample({ install_id: 'x' })] }],
  ['bad tool', { samples: [sample({ tool: 'gemini', plan_key: 'gemini/pro' })] }],
  ['plan of other tool', { samples: [sample({ plan_key: 'codex/plus' })] }],
  ['bad window', { samples: [sample({ window: '1d' })] }],
  ['step not 1', { samples: [sample({ pct_to: 10 })] }],
  ['future', { samples: [sample({ ended_at: NOW + 3600000 })] }],
  ['too old', { samples: [sample({ started_at: NOW - 10 * 86400000 })] }],
  ['negative tokens', { samples: [sample({ tokens: { m: { input: -1, output: 5, cache_write: 0, cache_read: 0 } } })] }],
  ['zero output', { samples: [sample({ tokens: { m: { input: 1, output: 0, cache_write: 0, cache_read: 0 } } })] }],
  ['bad model name', { samples: [sample({ tokens: { 'a|b': { input: 1, output: 5, cache_write: 0, cache_read: 0 } } })] }],
  ['two installs', { samples: [sample(), sample({ install_id: '99999999-2222-4333-8444-555555555555' })] }],
];
for (const [name, body] of bad) {
  test(`rejects: ${name}`, () => assert.equal(validateBatch(body, NOW).ok, false));
}
