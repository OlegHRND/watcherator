import { test } from 'node:test';
import assert from 'node:assert/strict';
import { detectAlerts } from '../src/alerts.js';

const NOW = Date.parse('2026-12-20T12:00:00Z');
const DAY = 86400000;
const rows = (installs, daysAgo, output) =>
  Array.from({ length: installs }, (_, i) => ({
    install_id: `i${i}`, tool: 'claude', plan_key: 'claude/max_5x', win: '5h',
    ended_at: NOW - daysAgo * DAY, tokens: { m: { input: 0, output, cache_write: 0, cache_read: 0 } },
  }));

test('raises an alert when the recent median drops more than 15%', () => {
  const data = [...rows(6, 10, 10000), ...rows(6, 1, 7800)];
  assert.deepEqual(detectAlerts(data, NOW), [
    { tool: 'claude', plan_key: 'claude/max_5x', win: '5h', model: 'm', direction: 'smaller', change_pct: -22, reporters: 6, since_day: '2026-12-17' },
  ]);
});

test('no alert for small moves', () => {
  assert.deepEqual(detectAlerts([...rows(6, 10, 10000), ...rows(6, 1, 9000)], NOW), []);
});

test('no alert with fewer than 5 installs on either side', () => {
  assert.deepEqual(detectAlerts([...rows(4, 10, 10000), ...rows(6, 1, 5000)], NOW), []);
});

test('bigger limits are reported too', () => {
  const [a] = detectAlerts([...rows(5, 10, 10000), ...rows(5, 1, 13000)], NOW);
  assert.equal(a.direction, 'bigger');
  assert.equal(a.change_pct, 30);
});

test('ignores data older than 17 days', () => {
  assert.deepEqual(detectAlerts([...rows(6, 30, 10000), ...rows(6, 1, 5000)], NOW), []);
});
