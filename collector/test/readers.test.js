import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseClaudeLine, parseReadingLine } from '../src/claude-reader.js';
import { parseCodexLine } from '../src/codex-reader.js';

const claudeLine = (over = {}) =>
  JSON.stringify({
    type: 'assistant',
    timestamp: '2026-12-10T17:30:07.811Z',
    message: {
      id: 'msg_1',
      model: 'claude-opus-5-5',
      usage: { input_tokens: 2, cache_creation_input_tokens: 27707, cache_read_input_tokens: 26209, output_tokens: 88 },
    },
    ...over,
  });

test('parseClaudeLine turns an assistant line into a token event', () => {
  assert.deepEqual(parseClaudeLine(claudeLine()), {
    id: 'msg_1', ts: Date.parse('2026-12-10T17:30:07.811Z'), model: 'claude-opus-5-5',
    input: 2, output: 88, cacheWrite: 27707, cacheRead: 26209,
  });
});

test('parseClaudeLine ignores other lines', () => {
  assert.equal(parseClaudeLine(JSON.stringify({ type: 'user' })), null);
  assert.equal(parseClaudeLine('not json'), null);
  assert.equal(parseClaudeLine(claudeLine({ message: { id: 'x', model: '<synthetic>', usage: {} } })), null);
});

test('parseReadingLine accepts wrapper lines only', () => {
  assert.deepEqual(parseReadingLine('{"ts":5,"window":"5h","pct":12.5,"resetsAt":99}'), { ts: 5, window: '5h', pct: 12.5, resetsAt: 99 });
  assert.equal(parseReadingLine('{"ts":5,"window":"1d","pct":1}'), null);
});

const codex = (type, payload, timestamp = '2026-10-12T18:49:30.879Z') => JSON.stringify({ timestamp, type, payload });
const tokenCount = (total, rl = {}) =>
  codex('event_msg', {
    type: 'token_count',
    info: { total_token_usage: total },
    rate_limits: {
      limit_id: 'codex',
      primary: { used_percent: 3, window_minutes: 300, resets_at: 1000 },
      secondary: { used_percent: 1, window_minutes: 10080, resets_at: 2000 },
      ...rl,
    },
  });

test('parseCodexLine tracks model and turns totals into deltas', () => {
  const ctx = {};
  assert.equal(parseCodexLine(codex('turn_context', { model: 'gpt-6.1-sol' }), ctx), null);
  assert.equal(ctx.model, 'gpt-6.1-sol');
  const first = parseCodexLine(tokenCount({ input_tokens: 100, cached_input_tokens: 40, output_tokens: 10 }), ctx);
  assert.deepEqual(first.event, { ts: Date.parse('2026-10-12T18:49:30.879Z'), model: 'gpt-6.1-sol', input: 60, output: 10, cacheWrite: 0, cacheRead: 40 });
  assert.deepEqual(first.readings, [
    { ts: first.event.ts, window: '5h', pct: 3, resetsAt: 1000 },
    { ts: first.event.ts, window: '7d', pct: 1, resetsAt: 2000 },
  ]);
  const second = parseCodexLine(tokenCount({ input_tokens: 150, cached_input_tokens: 80, output_tokens: 15 }), ctx);
  assert.deepEqual([second.event.input, second.event.cacheRead, second.event.output], [10, 40, 5]);
  const same = parseCodexLine(tokenCount({ input_tokens: 150, cached_input_tokens: 80, output_tokens: 15 }), ctx);
  assert.equal(same.event, null);
});

test('parseCodexLine skips readings from other limit ids', () => {
  const r = parseCodexLine(tokenCount({ input_tokens: 1, output_tokens: 1 }, { limit_id: 'other' }), {});
  assert.deepEqual(r.readings, []);
});

test('parseCodexLine computes resetsAt from resets_in_seconds when resets_at is missing', () => {
  const line = JSON.stringify({
    timestamp: '2026-12-10T17:30:07.600Z', type: 'event_msg',
    payload: { type: 'token_count', rate_limits: { primary: { used_percent: 3, window_minutes: 300, resets_in_seconds: 1200 }, secondary: { used_percent: 1, window_minutes: 10080 } } },
  });
  const r = parseCodexLine(line, {});
  const ts = Date.parse('2026-12-10T17:30:07.600Z');
  assert.deepEqual(r.readings, [
    { ts, window: '5h', pct: 3, resetsAt: Math.round(ts / 1000) + 1200 },
    { ts, window: '7d', pct: 1, resetsAt: null },
  ]);
});

test('parseClaudeEventLine turns a captured rate_limit_event into 5h and 7d readings', async () => {
  const { parseClaudeEventLine } = await import('../src/claude-reader.js');
  const event = '{"type":"rate_limit_event","rate_limit_info":{"status":"allowed","resetsAt":1796994600,"rateLimitType":"five_hour","overageStatus":"rejected","overageDisabledReason":"out_of_credits","isUsingOverage":false,"unifiedWindows":{"five_hour":{"utilization":0.19,"resetsAt":1796994600,"status":"allowed"},"seven_day":{"utilization":0.03,"resetsAt":1797112800,"status":"allowed"}}},"uuid":"u-1","session_id":"s-1"}';
  assert.deepEqual(parseClaudeEventLine(`{"ts":1765000000000,"event":${event}}`), [
    { ts: 1765000000000, window: '5h', pct: 19, resetsAt: 1796994600 },
    { ts: 1765000000000, window: '7d', pct: 3, resetsAt: 1797112800 },
  ]);
  assert.equal(parseClaudeEventLine('{"ts":1,"event":{"type":"rate_limit_event","rate_limit_info":{"unifiedWindows":{"five_hour":{"utilization":0.57}}}}}')[0].pct, 57);
  for (const junk of ['', 'nope', '{"ts":1}', '{"ts":1,"event":{"type":"assistant"}}', '{"event":{"type":"rate_limit_event"}}', '{"ts":1,"event":{"type":"rate_limit_event","rate_limit_info":{"unifiedWindows":{"five_hour":{"utilization":"x"}}}}}']) {
    assert.deepEqual(parseClaudeEventLine(junk), [], junk);
  }
});
