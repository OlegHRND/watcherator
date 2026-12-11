import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mergeEvents, prune, levelOf, levelChanged } from '../src/store.js';

test('mergeEvents de-duplicates by id keeping the largest numbers', () => {
  const a = [{ id: 'm1', ts: 1, model: 'x', input: 1, output: 5, cacheWrite: 0, cacheRead: 0 }];
  const merged = mergeEvents(a, [
    { id: 'm1', ts: 1, model: 'x', input: 1, output: 9, cacheWrite: 0, cacheRead: 0 },
    { id: 'm2', ts: 2, model: 'x', input: 0, output: 1, cacheWrite: 0, cacheRead: 0 },
    { ts: 3, model: 'y', input: 0, output: 1, cacheWrite: 0, cacheRead: 0 },
  ]);
  assert.equal(merged.length, 3);
  assert.equal(merged[0].output, 9);
});

test('prune drops items older than the keep window', () => {
  assert.deepEqual(prune([{ ts: 1 }, { ts: 100 }], 150, 60), [{ ts: 100 }]);
});

test('levelOf floors the percentage; levelChanged spots level or window changes', () => {
  assert.equal(levelOf(4.999999999999), 5);
  assert.equal(levelOf(4.4), 4);
  assert.equal(levelChanged(null, 4, 1000), true);
  assert.equal(levelChanged({ level: 4, resetsAt: 1000 }, 4, 1100), false);
  assert.equal(levelChanged({ level: 4, resetsAt: 1000 }, 5, 1000), true);
  assert.equal(levelChanged({ level: 4, resetsAt: 1000 }, 4, 9000), true);
});
