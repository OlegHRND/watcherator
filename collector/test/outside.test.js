import { test } from 'node:test';
import assert from 'node:assert/strict';
import { longestIdle, idleTooLong, dominantModel, filterLow, weightOf } from '../src/outside.js';
import { buildSamples } from '../src/sampler.js';

const MIN = 60 * 1000;
const T = (output, cacheRead = 0) => ({ input: 0, output, cacheWrite: 0, cacheRead });

test('longestIdle counts the edges and the gaps between events', () => {
  assert.equal(longestIdle([5, 8], 0, 10), 5);
  assert.equal(longestIdle([1, 2], 0, 10), 8);
  assert.equal(longestIdle([], 0, 10), 10);
  assert.equal(longestIdle([-5, 3, 50], 0, 10), 7);
});

test('idleTooLong uses 15 minutes by default', () => {
  assert.equal(idleTooLong([10 * MIN], 0, 20 * MIN), false);
  assert.equal(idleTooLong([2 * MIN], 0, 20 * MIN), true);
});

test('dominantModel needs 90% of the weight', () => {
  assert.equal(dominantModel({ a: T(95), b: T(5) }), 'a');
  assert.equal(dominantModel({ a: T(80), b: T(20) }), null);
  assert.equal(dominantModel({}), null);
});

test('weightOf matches the server weights', () => {
  assert.equal(weightOf({ input: 10, output: 1, cacheWrite: 4, cacheRead: 100 }), 1 + 2 + 1 + 2);
});

test('filterLow drops a sample far below the own median once there is history', () => {
  const S = (output, model = 'm') => ({ tokens: { [model]: T(output) } });
  const history = {};
  const first = filterLow([S(100), S(100), S(100), S(100), S(30)], history, 'claude:5h');
  assert.equal(first.dropped.length, 0, 'fewer than 5 earlier samples: nothing is compared');
  const next = filterLow([S(100), S(40), S(60), S(10, 'other')], history, 'claude:5h');
  assert.deepEqual(next.dropped.map((s) => s.tokens.m.output), [40]);
  assert.equal(next.kept.length, 3);
  assert.equal(history['claude:5h:m'].length, 7);
  assert.deepEqual(history['claude:5h:other'], [10]);
});

test('buildSamples drops a step with a long pause in visible use', () => {
  const R = (ts, pct) => ({ ts, window: '5h', pct, resetsAt: 5000 });
  const E = (ts) => ({ ts, model: 'm', input: 0, output: 2000, cacheWrite: 0, cacheRead: 0 });
  const readings = [R(0, 1), R(10 * MIN, 2), R(40 * MIN, 3), R(50 * MIN, 4)];
  const events = [E(0), E(5 * MIN), E(10 * MIN), E(12 * MIN), E(40 * MIN), E(45 * MIN), E(50 * MIN)];
  const s = buildSamples({ readings, events });
  assert.deepEqual(s.map((x) => x.pctTo), [4]);
});
