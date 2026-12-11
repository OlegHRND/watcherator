import { test } from 'node:test';
import assert from 'node:assert/strict';
import { detectAlerts, alertPeriods } from '../src/alerts.js';

const TODAY = '2026-12-20';
const rows = (installs, period, w, start = 0) =>
  Array.from({ length: installs }, (_, i) => ({
    tool: 'claude', plan_key: 'claude/max_5x', win: '5h', model: 'm', install_id: `i${start + i}`, period, w,
  }));

test('periods: recent = last 3 days including today, base = 14 days before', () => {
  assert.deepEqual(alertPeriods(TODAY), { recentStart: '2026-12-18', baseStart: '2026-12-04', today: TODAY });
});

test('raises an alert when the recent median drops more than 15%', () => {
  assert.deepEqual(detectAlerts([...rows(6, 'base', 10000), ...rows(6, 'recent', 7800)], TODAY), [
    { tool: 'claude', plan_key: 'claude/max_5x', win: '5h', model: 'm', direction: 'smaller', change_pct: -22, reporters: 6, since_day: '2026-12-18' },
  ]);
});

test('no alert for small moves', () => {
  assert.deepEqual(detectAlerts([...rows(6, 'base', 10000), ...rows(6, 'recent', 9000)], TODAY), []);
});

test('no alert with fewer than 5 installs on either side', () => {
  assert.deepEqual(detectAlerts([...rows(4, 'base', 10000), ...rows(6, 'recent', 5000)], TODAY), []);
  assert.deepEqual(detectAlerts([...rows(6, 'base', 10000), ...rows(4, 'recent', 5000)], TODAY), []);
});

test('bigger limits are reported too', () => {
  const [a] = detectAlerts([...rows(5, 'base', 10000), ...rows(5, 'recent', 13000)], TODAY);
  assert.equal(a.direction, 'bigger');
  assert.equal(a.change_pct, 30);
});

test('one outlier install cannot move the median', () => {
  assert.deepEqual(detectAlerts([...rows(6, 'base', 10000), ...rows(5, 'recent', 10000), ...rows(1, 'recent', 1, 5)], TODAY), []);
});
