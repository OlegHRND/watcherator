import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dominantModel, sampleColumns, combineInstalls, dayOf, addDays } from '../src/aggregate.js';

const T = (output, cache_read = 0) => ({ input: 0, output, cache_write: 0, cache_read });

test('dominantModel needs 90% of the weight, dropped models count against it', () => {
  assert.equal(dominantModel({ a: T(95), b: T(5) }), 'a');
  assert.equal(dominantModel({ a: T(60), b: T(40) }), null);
  assert.equal(dominantModel({ a: T(85) }, 0.9, 15), null);
});

test('dayOf is the UTC date, addDays moves whole days', () => {
  assert.equal(dayOf(Date.parse('2026-12-11T23:59:00Z')), '2026-12-11');
  assert.equal(addDays('2026-12-01', -1), '2026-11-30');
});

test('sampleColumns holds the dominant model numbers or NULLs', () => {
  assert.deepEqual(sampleColumns({ tokens: { m: { input: 100, output: 10, cache_write: 40, cache_read: 1000 } } }),
    { model: 'm', input: 100, output: 10, cache_write: 40, cache_read: 1000, weighted: 60 });
  assert.equal(sampleColumns({ tokens: { a: T(50), b: T(50) } }).model, null);
});

test('combineInstalls takes the median across installs and needs enough installs and buckets', () => {
  const r = (install_id, w, over = {}) => ({ tool: 'claude', plan_key: 'claude/pro', win: '5h', model: 'm', day: '2026-12-10', install_id, ip_hash: install_id,
    input: 0, output: w, cache_write: 0, cache_read: 0, weighted: w, samples: 2, ...over });
  assert.deepEqual(combineInstalls([r('a', 1, { ip_hash: 'x' }), r('b', 3, { ip_hash: 'x' }), r('c', 50, { ip_hash: 'x' })], 3, 2), []);
  const out = combineInstalls([r('a', 1), r('b', 3, { ip_hash: 'a' }), r('c', 50), r('a', 9, { day: '2026-12-11' })], 3, 2);
  assert.equal(out.length, 1);
  assert.deepEqual({ ...out[0] }, { tool: 'claude', plan_key: 'claude/pro', win: '5h', model: 'm', day: '2026-12-10',
    input: 0, output: 3, cache_write: 0, cache_read: 0, weighted: 3, installs: 3, samples: 6 });
});
