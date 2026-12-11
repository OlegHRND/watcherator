import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildSummary } from '../src/summary.js';
import { renderPage, renderAbout, renderFeed, planName, fmt, alertText } from '../src/page.js';

const d = (day, weighted, over = {}) => ({
  tool: 'claude', plan_key: 'claude/max_5x', win: '5h', model: 'claude-opus-5-5', day,
  input: 10, output: weighted, cache_write: 0, cache_read: 2000, weighted, installs: 7, samples: 20, ...over,
});
const alert = { tool: 'claude', plan_key: 'claude/max_5x', win: '5h', model: 'claude-opus-5-5', direction: 'smaller', change_pct: -22, since_day: '2026-12-08', reporters: 31 };

test('buildSummary groups daily rows into cards with history', () => {
  const s = buildSummary([d('2026-12-09', 100), d('2026-12-10', 90), d('2026-12-10', 5, { win: '7d' })], [alert], Date.parse('2026-12-11T00:00:00Z'));
  assert.equal(s.cards.length, 2);
  assert.equal(s.cards[0].win, '5h');
  assert.equal(s.cards[0].models[0].latest.day, '2026-12-10');
  assert.deepEqual(s.cards[0].models[0].history.map((h) => h.weighted), [100, 90]);
  assert.equal(s.alerts.length, 1);
});

test('helpers', () => {
  assert.equal(planName('claude/max_5x'), 'Max 5x');
  assert.equal(fmt(1234), '1.2k');
  assert.equal(fmt(2_500_000), '2.5M');
  assert.equal(fmt(null), '–');
  assert.equal(alertText(alert), 'Claude Max 5x (claude-opus-5-5): 5-hour limit appears ~22% smaller since 2026-12-08 (31 reporters)');
});

test('page shows the red banner only when an alert is active, and escapes text', () => {
  const withAlert = renderPage(buildSummary([d('2026-12-10', 90)], [alert], Date.now()));
  assert.match(withAlert, /class="banner"/);
  assert.match(withAlert, /22% smaller/);
  const calm = renderPage(buildSummary([d('2026-12-10', 90, { model: '<script>' })], [], Date.now()));
  assert.doesNotMatch(calm, /class="banner"/);
  assert.doesNotMatch(calm, /<script>/);
});

test('empty page says data is still coming in', () => {
  assert.match(renderPage(buildSummary([], [], Date.now())), /No data yet/);
});

test('about page and RSS', () => {
  assert.match(renderAbout(), /median/);
  const rss = renderFeed([alert], 'https://w.test');
  assert.match(rss, /<rss version="2.0">/);
  assert.match(rss, /22% smaller/);
});
