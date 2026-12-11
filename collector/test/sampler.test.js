import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildSamples } from '../src/sampler.js';

const R = (ts, pct, resetsAt = 5000) => ({ ts, window: '5h', pct, resetsAt });
const E = (ts, output, model = 'm') => ({ ts, model, input: 10, output, cacheWrite: 1, cacheRead: 100 });

test('one sample per clean 1% step, tokens between the two crossings', () => {
  const readings = [R(0, 3), R(10, 4), R(20, 4.5), R(30, 5), R(40, 6)];
  const events = [E(5, 9999), E(15, 1000), E(30, 500), E(35, 2000), E(41, 7777)];
  const samples = buildSamples({ readings, events });
  assert.deepEqual(samples, [
    { pctFrom: 4, pctTo: 5, startedAt: 10, endedAt: 30, tokens: { m: { input: 20, output: 1500, cacheWrite: 2, cacheRead: 200 } } },
    { pctFrom: 5, pctTo: 6, startedAt: 30, endedAt: 40, tokens: { m: { input: 10, output: 2000, cacheWrite: 1, cacheRead: 100 } } },
  ]);
});

test('splits tokens by model', () => {
  const s = buildSamples({ readings: [R(0, 1), R(10, 2), R(20, 3)], events: [E(12, 800, 'a'), E(14, 700, 'b')] });
  assert.deepEqual(Object.keys(s[0].tokens).sort(), ['a', 'b']);
});

test('drops steps around a jump of 2 or more', () => {
  const s = buildSamples({ readings: [R(0, 1), R(10, 2), R(20, 4), R(30, 5)], events: [E(15, 5000), E(25, 5000)] });
  assert.deepEqual(s, []);
});

test('drops steps across a window reset', () => {
  const s = buildSamples({ readings: [R(0, 1), R(10, 2), R(20, 3, 99999)], events: [E(15, 5000)] });
  assert.deepEqual(s, []);
});

test('tolerates small resets_at jitter', () => {
  const s = buildSamples({ readings: [R(0, 1), R(10, 2, 5000), R(20, 3, 5100)], events: [E(15, 5000)] });
  assert.equal(s.length, 1);
});

test('drops steps with too few local output tokens', () => {
  const s = buildSamples({ readings: [R(0, 1), R(10, 2), R(20, 3)], events: [E(15, 999)] });
  assert.deepEqual(s, []);
});

test('works on unsorted input', () => {
  const s = buildSamples({ readings: [R(20, 3), R(0, 1), R(10, 2)], events: [E(15, 5000)] });
  assert.equal(s.length, 1);
});

test('a stale lower level in the same window is ignored completely', () => {
  const s = buildSamples({ readings: [R(0, 4), R(10, 5), R(15, 4), R(20, 5), R(30, 6)], events: [E(25, 5000)] });
  assert.deepEqual(s.map((x) => [x.pctFrom, x.pctTo, x.startedAt, x.endedAt]), [[5, 6, 10, 30]]);
});

test('with an unknown resetsAt a lower level is a break, not ignored', () => {
  const s = buildSamples({ readings: [R(0, 4, null), R(10, 5, null), R(15, 1, null), R(20, 2, null), R(30, 3, null)], events: [E(12, 5000), E(25, 5000)] });
  assert.deepEqual(s.map((x) => [x.pctFrom, x.pctTo, x.startedAt, x.endedAt]), [[2, 3, 20, 30]]);
  // one side unknown: also a break
  const t = buildSamples({ readings: [R(0, 4), R(10, 5), R(15, 4, null), R(20, 5), R(30, 6)], events: [E(25, 5000)] });
  assert.deepEqual(t, []);
});
