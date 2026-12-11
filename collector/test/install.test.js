import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { wrapClaudeStatusLine, restoreClaudeStatusLine, install, uninstall } from '../src/install.js';
import { paths } from '../src/paths.js';
import { readJson, writeJson } from '../src/jsonfile.js';

function home({ statusLine } = {}) {
  const h = fs.mkdtempSync(path.join(os.tmpdir(), 'wtr-'));
  const p = paths({ WATCHERATOR_USER_HOME: h });
  fs.mkdirSync(path.join(p.claudeDir, 'projects'), { recursive: true });
  writeJson(path.join(p.claudeDir, '.credentials.json'), { claudeAiOauth: { subscriptionType: 'pro', rateLimitTier: 'default_claude_ai' } });
  writeJson(path.join(p.claudeDir, 'settings.json'), statusLine ? { theme: 'dark', statusLine } : { theme: 'dark' });
  return p;
}
const settings = (p) => readJson(path.join(p.claudeDir, 'settings.json'), null);

test('wraps an existing status line and restores it', () => {
  const p = home({ statusLine: { type: 'command', command: 'my-line.sh', padding: 1 } });
  const original = wrapClaudeStatusLine(p, '/app/bin/watcherator.js', null);
  assert.deepEqual(original, { type: 'command', command: 'my-line.sh', padding: 1 });
  assert.deepEqual(settings(p).statusLine, { type: 'command', command: 'node "/app/bin/watcherator.js" statusline', padding: 1 });
  assert.equal(settings(p).theme, 'dark');
  assert.ok(fs.existsSync(path.join(p.claudeDir, 'settings.json.watcherator-backup')));
  // a second install must not treat our own wrapper as the original
  assert.deepEqual(wrapClaudeStatusLine(p, '/app/bin/watcherator.js', original), original);
  restoreClaudeStatusLine(p, original);
  assert.deepEqual(settings(p).statusLine, original);
});

test('with no status line before, uninstall removes ours', () => {
  const p = home();
  const original = wrapClaudeStatusLine(p, '/app/bin/watcherator.js', null);
  assert.equal(original, null);
  restoreClaudeStatusLine(p, original);
  assert.equal(settings(p).statusLine, undefined);
});

test('install writes config, copies the app, schedules; uninstall cleans up', () => {
  const p = home();
  const ran = [];
  const run = (cmd, args) => ran.push([cmd, ...args].join(' '));
  const r = install({ p, platform: 'linux', run, endpoint: 'https://x.test' });
  assert.deepEqual(r.tools, [{ tool: 'claude', planKey: 'claude/pro' }]);
  const config = readJson(p.config, null);
  assert.match(config.installId, /^[0-9a-f-]{36}$/);
  assert.equal(config.endpoint, 'https://x.test');
  assert.ok(fs.existsSync(path.join(p.app, 'bin', 'watcherator.js')));
  assert.ok(fs.existsSync(path.join(p.app, 'src', 'tick.js')));
  assert.ok(!fs.existsSync(path.join(p.app, 'test')));
  assert.ok(ran.some((c) => c.includes('enable --now watcherator.timer')));
  // reinstall keeps the same install id
  install({ p, platform: 'linux', run, endpoint: 'https://x.test' });
  assert.equal(readJson(p.config, null).installId, config.installId);

  uninstall({ p, platform: 'linux', run, keepData: false });
  assert.equal(settings(p).statusLine, undefined);
  assert.ok(!fs.existsSync(p.root));
});

test('install fails clearly when no tool is found', () => {
  const p = paths({ WATCHERATOR_USER_HOME: fs.mkdtempSync(path.join(os.tmpdir(), 'wtr-')) });
  assert.throws(() => install({ p, platform: 'linux', run: () => {} }), /No supported AI tools/);
});
