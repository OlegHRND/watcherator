import { test } from 'node:test';
import assert from 'node:assert/strict';
import { costOf, priceOf } from '../src/prices.js';
import { money, calculator, renderPage, renderAbout } from '../src/page.js';
import { buildSummary } from '../src/summary.js';

const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} != ${b}`);

test('costOf prices each token type (Opus 5.5: $4 in, $8 1h write, $0.20 read, $20 out per million)', () => {
  const c = costOf('claude-opus-5-5', { input: 1e6, output: 1e6, cache_write: 1e6, cache_read: 1e6 });
  close(c.input, 4); close(c.cache_write, 8); close(c.cache_read, 0.2); close(c.output, 20); close(c.total, 32.2);
});

test('OpenAI cache writes count as input; unknown models have no price; suffixes are ignored', () => {
  close(costOf('gpt-5.3-codex', { input: 0, output: 0, cache_write: 1e6, cache_read: 0 }).total, 1.75);
  assert.equal(costOf('gpt-5.2-codex', { input: 1, output: 1, cache_write: 0, cache_read: 0 }), null);
  assert.ok(priceOf('claude-opus-4-5-20251101'));
  assert.ok(priceOf('claude-opus-5-5[1m]'));
});

test('money formats cents and whole dollars', () => {
  assert.equal(money(0.004), '<$0.01');
  assert.equal(money(0.4), '$0.40');
  assert.equal(money(1234.4), '$1,234');
  assert.equal(money(null), '–');
});

const row = (model, win, over = {}) => ({ tool: 'claude', plan_key: 'claude/max_5x', win, model, day: '2026-12-10',
  input: 0, output: 10000, cache_write: 0, cache_read: 1000000, weighted: 1, installs: 1, samples: 3, ...over });

test('cards show the dollar value of 1% and of the full limit; the calculator lists priced models only', () => {
  const summary = buildSummary([row('claude-opus-5-5', '7d'), row('claude-mystery-9', '5h')], [], Date.parse('2026-12-11T00:00:00Z'));
  const html = renderPage(summary);
  // 10k output * $20/M = $0.20, 1M cache read * $0.20/M = $0.20 -> $0.40 per 1%, $40 for 100%
  assert.match(html, /<th>Weekly<\/th><td>10\.0k<\/td><td class="usd">\$0\.40<\/td><td class="usd">\$40\.00<\/td>/);
  assert.match(html, /<th>5-hour<\/th><td>10\.0k<\/td><td class="na">–<\/td><td class="na">–<\/td>/, 'no public price: a dash');
  const calc = calculator(summary);
  assert.match(calc, /<option value="0\.400000" data-win="7d">Claude Max 5x · Opus 5\.5 · Weekly<\/option>/);
  assert.doesNotMatch(calc, /claude-mystery-9/);
  assert.equal(calculator(buildSummary([row('claude-mystery-9', '5h')], [], Date.parse('2026-12-11T00:00:00Z'))), '');
});

test('the About page names the price date and sources', () => {
  assert.match(renderAbout(), /id="prices"[\s\S]*platform\.claude\.com\/docs\/en\/about-claude\/pricing/);
});
