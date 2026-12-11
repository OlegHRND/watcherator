import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dominantModel, aggregateDaily, dayOf } from '../src/aggregate.js';

const T = (output, cache_read = 0) => ({ input: 0, output, cache_write: 0, cache_read });
const row = (install_id, day, tokens, over = {}) => ({
  install_id, tool: 'claude', plan_key: 'claude/max_5x', win: '5h', ended_at: Date.parse(`${day}T12:00:00Z`), tokens, ...over,
});

test('dominantModel needs 90% of the weight', () => {
  assert.equal(dominantModel({ a: T(95), b: T(5) }), 'a');
  assert.equal(dominantModel({ a: T(60), b: T(40) }), null);
});

test('dayOf is the UTC date', () => {
  assert.equal(dayOf(Date.parse('2026-12-11T23:59:00Z')), '2026-12-11');
});

test('per-install median first, then median across installs', () => {
  const rows = [
    row('i1', '2026-12-10', { m: T(1000) }),
    row('i1', '2026-12-10', { m: T(1000) }),
    row('i1', '2026-12-10', { m: T(1000) }),
    row('i2', '2026-12-10', { m: T(3000) }),
    row('i3', '2026-12-10', { m: T(5000) }),
    row('i3', '2026-12-10', { a: T(50), b: T(50) }), // mixed: ignored
  ];
  const [d] = aggregateDaily(rows);
  assert.deepEqual(
    { model: d.model, day: d.day, output: d.output, weighted: d.weighted, installs: d.installs, samples: d.samples },
    { model: 'm', day: '2026-12-10', output: 3000, weighted: 3000, installs: 3, samples: 5 },
  );
});

test('separate series per plan, window, model and day', () => {
  const rows = [
    row('i1', '2026-12-10', { m: T(1) }),
    row('i1', '2026-12-11', { m: T(1) }),
    row('i1', '2026-12-11', { m: T(1) }, { win: '7d' }),
    row('i1', '2026-12-11', { m: T(1) }, { plan_key: 'claude/pro' }),
  ];
  assert.equal(aggregateDaily(rows).length, 4);
});
