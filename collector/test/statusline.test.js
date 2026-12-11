import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { recordReadings, runOriginal } from '../src/statusline.js';
import { paths } from '../src/paths.js';
import { readJsonl } from '../src/jsonfile.js';

const input = (five, seven) =>
  JSON.stringify({ model: {}, rate_limits: { five_hour: { used_percentage: five, resets_at: 1000 }, seven_day: { used_percentage: seven, resets_at: 9000 } } });

test('writes a reading only when the whole-number level changes', () => {
  const p = paths({ WATCHERATOR_HOME: fs.mkdtempSync(path.join(os.tmpdir(), 'wtr-')) });
  assert.equal(recordReadings(p, input(3.2, 1), 100), 2);
  assert.equal(recordReadings(p, input(3.9, 1), 200), 0);
  assert.equal(recordReadings(p, input(4.0, 1), 300), 1);
  assert.deepEqual(readJsonl(p.claudePct), [
    { ts: 100, window: '5h', pct: 3.2, resetsAt: 1000 },
    { ts: 100, window: '7d', pct: 1, resetsAt: 9000 },
    { ts: 300, window: '5h', pct: 4, resetsAt: 1000 },
  ]);
});

test('ignores input without rate limits or broken JSON', () => {
  const p = paths({ WATCHERATOR_HOME: fs.mkdtempSync(path.join(os.tmpdir(), 'wtr-')) });
  assert.equal(recordReadings(p, '{"model":{}}', 1), 0);
  assert.equal(recordReadings(p, 'nope', 1), 0);
});

test('runOriginal passes stdin through to the original command', () => {
  const out = runOriginal(`node -e "process.stdin.pipe(process.stdout)"`, 'hello');
  assert.equal(out, 'hello');
});

test('runOriginal returns empty output when the command fails', () => {
  assert.equal(runOriginal('this-command-does-not-exist-xyz', 'x'), '');
});

test('does not write a lower level within the same window, but does after a reset', () => {
  const p = paths({ WATCHERATOR_HOME: fs.mkdtempSync(path.join(os.tmpdir(), 'wtr-')) });
  assert.equal(recordReadings(p, input(5, 1), 100), 2);
  assert.equal(recordReadings(p, input(4, 1), 200), 0);
  const reset = JSON.stringify({ rate_limits: { five_hour: { used_percentage: 1, resets_at: 50000 } } });
  assert.equal(recordReadings(p, reset, 300), 1);
});

test('runOriginal on Windows falls back to the shell only when bash is missing', () => {
  const calls = [];
  const spawn = (error) => (...a) => { calls.push(a); return a.length === 2 && !Array.isArray(a[0]) ? { stdout: 'via shell' } : { error, stdout: '' }; };
  calls.length = 0;
  assert.equal(runOriginal('slow', 'x', 'win32', spawn({ code: 'ETIMEDOUT' })), '');
  assert.equal(calls.length, 1);
  assert.equal(calls[0][2].timeout, 3000);
  calls.length = 0;
  assert.equal(runOriginal('cmd', 'x', 'win32', spawn({ code: 'ENOENT' })), 'via shell');
  assert.equal(calls.length, 2);
});

test('a lower level with an unknown resets_at is written (it may be a reset)', () => {
  const p = paths({ WATCHERATOR_HOME: fs.mkdtempSync(path.join(os.tmpdir(), 'wtr-')) });
  const noReset = (pct) => JSON.stringify({ rate_limits: { five_hour: { used_percentage: pct } } });
  assert.equal(recordReadings(p, noReset(5), 100), 1);
  assert.equal(recordReadings(p, noReset(1), 200), 1);
});
