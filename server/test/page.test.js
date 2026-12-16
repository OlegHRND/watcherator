import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildSummary } from '../src/summary.js';
import { renderPage, renderAbout, renderFeed, planName, fmt, alertText } from '../src/page.js';

const d = (day, weighted, over = {}) => ({
  tool: 'claude', plan_key: 'claude/max_5x', win: '5h', model: 'claude-opus-5-5', day,
  input: 10, output: weighted, cache_write: 0, cache_read: 2000, weighted, installs: 7, samples: 20, ...over,
});
const NOW = Date.parse('2026-12-11T00:00:00Z');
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
  const withAlert = renderPage(buildSummary([d('2026-12-10', 90)], [alert], NOW));
  assert.match(withAlert, /class="banner"/);
  assert.match(withAlert, /22% smaller/);
  const calm = renderPage(buildSummary([d('2026-12-10', 90, { model: '<script>' })], [], NOW));
  assert.doesNotMatch(calm, /class="banner"/);
  assert.doesNotMatch(calm, /<script>/);
});

test('empty page says data is still coming in', () => {
  assert.match(renderPage(buildSummary([], [], Date.now())), /No data yet/);
});

test('about page and RSS', () => {
  assert.match(renderAbout(), /median/);
  const rss = renderFeed([{ ...alert, id: 7, created_at: Date.parse('2026-12-10T05:00:00Z') }], 'https://w.test');
  assert.match(rss, /<rss version="2.0">/);
  assert.match(rss, /22% smaller/);
  assert.match(rss, /watcherator-alert-7/);
  assert.match(rss, /Thu, 10 Dec 2026 05:00:00 GMT/);
});

test('buildSummary drops models older than 7 days and cards left empty', () => {
  const s = buildSummary([d('2026-12-01', 50, { model: 'old' }), d('2026-12-02', 60, { win: '7d' }), d('2026-12-04', 70)], [], NOW);
  assert.equal(s.cards.length, 1);
  assert.deepEqual(s.cards[0].models.map((m) => m.model), ['claude-opus-5-5']);
});

test('unknown window or tool falls back to the raw name', () => {
  assert.match(alertText({ ...alert, win: '1d' }), /: 1d appears/);
  assert.match(alertText({ ...alert, tool: 'gemini' }), /^gemini /);
  assert.match(renderPage(buildSummary([d('2026-12-10', 90, { win: '1d', tool: 'gemini' })], [], NOW)), /<h2>gemini <span>Max 5x<\/span><\/h2>[\s\S]*<th>1d<\/th>/);
});

test('about page explains the collector version and the salted network hash', () => {
  const about = renderAbout();
  assert.match(about, /collector version/);
  assert.match(about, /salted hash/);
  assert.match(about, /IPv6 \/64/);
  assert.match(about, /raw IP address is never stored/);
});

test('a card with fewer than 3 reporters is shown, labelled early data', () => {
  const few = renderPage(buildSummary([d('2026-12-10', 90, { installs: 1 })], [], NOW));
  assert.match(few, /class="pill"[^>]*>Early data</);
  assert.match(few, /1 reporter · 2026-12-10/);
  const many = renderPage(buildSummary([d('2026-12-10', 90)], [], NOW));
  assert.match(many, /7 reporters · 2026-12-10/);
  assert.doesNotMatch(many, /Early data/);
});

test('one card per plan: both windows of a model in one table, models named for people', async () => {
  const { modelName } = await import('../src/page.js');
  assert.equal(modelName('claude-opus-5-5'), 'Opus 5.5');
  assert.equal(modelName('claude-haiku-4-5-20251001'), 'Haiku 4.5');
  assert.equal(modelName('gpt-6.2-sol'), 'GPT-6.2 Sol');
  assert.equal(modelName('gpt-5.5'), 'GPT-5.5');
  const html = renderPage(buildSummary([d('2026-12-10', 90, { win: '7d' }), d('2026-12-10', 80)], [], NOW));
  assert.equal(html.match(/<section class="card">/g).length, 1);
  assert.match(html, /<th>5-hour<\/th>[\s\S]*<th>Weekly<\/th>/);
});
