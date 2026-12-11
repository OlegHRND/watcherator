import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { show } from '../src/show.js';
import { paths } from '../src/paths.js';
import { writeJson, writeJsonl } from '../src/jsonfile.js';

function setup(state) {
  const p = paths({ WATCHERATOR_HOME: fs.mkdtempSync(path.join(os.tmpdir(), 'wtr-')), WATCHERATOR_USER_HOME: fs.mkdtempSync(path.join(os.tmpdir(), 'wtr-')) });
  writeJson(p.config, { installId: 'id-1', endpoint: 'https://x.test' });
  if (state) writeJson(p.state, state);
  return p;
}
const run = (p, now) => {
  const lines = [];
  show({ p, now, out: (l) => lines.push(l) });
  return lines;
};

test('show prints up to 10 queued samples exactly as they will be sent', () => {
  const p = setup({ lastTickAt: 1000 });
  writeJsonl(p.queue, Array.from({ length: 12 }, (_, i) => ({ i })));
  const lines = run(p, 1000);
  assert.ok(lines.includes('Waiting to send: 12'));
  const at = lines.indexOf('Waiting to send: 12');
  assert.deepEqual(lines.slice(at + 1, at + 11), Array.from({ length: 10 }, (_, i) => JSON.stringify({ i })));
});

test('show reports the last background run and warns when it is old or missing', () => {
  const now = 100 * 60000;
  let lines = run(setup({ lastTickAt: now - 3 * 60000 }), now);
  assert.ok(lines.includes('Last background run: 3 minutes ago'));
  assert.ok(!lines.some((l) => /warning/i.test(l)));
  lines = run(setup({ lastTickAt: now - 45 * 60000 }), now);
  assert.ok(lines.includes('Last background run: 45 minutes ago'));
  assert.ok(lines.some((l) => /warning/i.test(l)));
  lines = run(setup(null), now);
  assert.ok(lines.includes('Last background run: never'));
  assert.ok(lines.some((l) => /warning/i.test(l)));
});

test('show names plans that are not supported yet', () => {
  const p = setup({ lastTickAt: 1000 });
  fs.mkdirSync(path.join(p.codexDir, 'sessions'), { recursive: true });
  const jwt = ['e30', Buffer.from(JSON.stringify({ 'https://api.openai.com/auth': { chatgpt_plan_type: 'go' } })).toString('base64url'), 's'].join('.');
  writeJson(path.join(p.codexDir, 'auth.json'), { tokens: { id_token: jwt } });
  const lines = run(p, 1000);
  assert.ok(lines.includes('Not supported yet: codex/go (your numbers are not sent)'));
  assert.ok(lines.includes('Watching: no tools found'));
});

test('show says whether VS Code capture is on and when the last VS Code reading came', () => {
  const p = setup({ lastTickAt: 1000 });
  const settings = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'wtr-')), 'settings.json');
  const q = { ...p, vscodeSettings: settings };
  let lines = run(q, 1000);
  assert.ok(lines.includes('VS Code capture: off'));
  writeJson(q.config, { installId: 'id-1', endpoint: 'https://x.test', vscodeWrapper: 'C:\\w\\claude-wrapper.exe' });
  fs.writeFileSync(settings, '{ // c\n "claudeCode.claudeProcessWrapper": "C:\\\\w\\\\claude-wrapper.exe" }');
  fs.writeFileSync(q.claudeEvents, '{"ts":1000,"event":{}}\n{"ts":' + (10 * 60000) + ',"event":{}}\n');
  lines = run(q, 13 * 60000);
  assert.ok(lines.includes('VS Code capture: on'));
  assert.ok(lines.includes('Last VS Code reading: 3 minutes ago'));
});

test('show says when VS Code capture was turned off automatically', () => {
  const p = setup({ lastTickAt: 1000 });
  writeJson(p.config, { installId: 'id-1', endpoint: 'https://x.test', vscodeAutoOff: { at: 1000 } });
  const lines = run(p, 1000);
  assert.ok(lines.includes('VS Code capture: off (turned off automatically: the launcher could not run on this PC (maybe blocked by security software))'), lines.join('\n'));
});
