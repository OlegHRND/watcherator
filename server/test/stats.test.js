import { test } from 'node:test';
import assert from 'node:assert/strict';
import { median } from '../src/stats.js';
import { weighted } from '../src/weights.js';

test('median', () => {
  assert.equal(median([]), null);
  assert.equal(median([5]), 5);
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([4, 1, 2, 3]), 2.5);
});

test('weighted score', () => {
  assert.equal(weighted({ input: 100, output: 10, cache_write: 40, cache_read: 1000 }), 10 + 20 + 10 + 20);
});
