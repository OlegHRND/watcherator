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

const M = (output) => ({ input: 1, output, cache_write: 0, cache_read: 0 });

test('drops model names that do not fit the tool, and counts only kept output', () => {
  const r = validateBatch({ samples: [sample({ tokens: { 'claude-opus-5-5': M(10), 'gpt-5': M(500) } })] }, NOW);
  assert.equal(r.ok, true);
  assert.deepEqual(Object.keys(r.value[0].tokens), ['claude-opus-5-5']);
  assert.equal(r.value[0].dropped_weight, 500.2);
  assert.equal(validateBatch({ samples: [sample({ tokens: { 'claude-x': M(0), 'gpt-5': M(500) } })] }, NOW).ok, false);
});

test('accepts codex model names and plans', () => {
  for (const model of ['gpt-5.1-codex', 'codex-mini-latest', 'o3', 'o4-mini']) {
    const r = validateBatch({ samples: [sample({ tool: 'codex', plan_key: 'codex/plus', tokens: { [model]: M(5) } })] }, NOW);
    assert.equal(r.ok, true, model);
  }
});

test('tokens are a null-prototype object; __proto__ keys never reach it', () => {
  const body = JSON.parse('{"samples":[' + JSON.stringify(sample()).replace('"tokens":{', '"tokens":{"__proto__":{"input":0,"output":999,"cache_write":0,"cache_read":0},') + ']}');
  const r = validateBatch(body, NOW);
  assert.equal(r.ok, true);
  assert.equal(Object.getPrototypeOf(r.value[0].tokens), null);
  assert.deepEqual(Object.keys(r.value[0].tokens), ['claude-opus-5-5']);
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
  ['unknown plan', { samples: [sample({ plan_key: 'claude/ultra' })] }],
  ['made-up plan suffix', { samples: [sample({ plan_key: 'claude/max_5x.x' })] }],
  ['tokens array', { samples: [sample({ tokens: [{ input: 1, output: 5, cache_write: 0, cache_read: 0 }] })] }],
  ['token counts array', { samples: [sample({ tokens: { 'claude-x': [1, 5, 0, 0] } })] }],
  ['only foreign models', { samples: [sample({ tokens: { 'gpt-5': { input: 1, output: 5, cache_write: 0, cache_read: 0 } } })] }],
  ['two installs', { samples: [sample(), sample({ install_id: '99999999-2222-4333-8444-555555555555' })] }],
];
for (const [name, body] of bad) {
  test(`rejects: ${name}`, () => assert.equal(validateBatch(body, NOW).ok, false));
}

test('a bad sample is rejected alone; the good ones are kept with their index', () => {
  const r = validateBatch({ samples: [sample(), sample({ plan_key: 'codex/go', ended_at: NOW - 120000 }), sample({ ended_at: NOW - 180000 })] }, NOW);
  assert.equal(r.ok, true);
  assert.equal(r.value.length, 2);
  assert.deepEqual(r.rejected, [{ index: 1, error: 'bad plan_key' }]);
});

test('a batch where every sample is bad fails and lists each rejection', () => {
  const r = validateBatch({ samples: [sample({ window: '1d' }), sample({ pct_to: 99 })] }, NOW);
  assert.equal(r.ok, false);
  assert.deepEqual(r.rejected.map((x) => x.index), [0, 1]);
});
