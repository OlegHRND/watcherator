import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { wrapClaudeStatusLine, restoreClaudeStatusLine, install, uninstall, pickNode } from '../src/install.js';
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

test('invalid settings.json: clear error, nothing written', () => {
  const p = home();
  const file = path.join(p.claudeDir, 'settings.json');
  fs.writeFileSync(file, '{ "theme": ');
  assert.throws(() => wrapClaudeStatusLine(p, '/app/bin/watcherator.js', null), /settings\.json is not valid JSON; fix it and run install again/);
  assert.equal(fs.readFileSync(file, 'utf8'), '{ "theme": ');
  assert.ok(!fs.existsSync(`${file}.watcherator-backup`));
});

test('the backup keeps the true original across repeated installs', () => {
  const p = home({ statusLine: { type: 'command', command: 'my-line.sh' } });
  const file = path.join(p.claudeDir, 'settings.json');
  const first = fs.readFileSync(file, 'utf8');
  const original = wrapClaudeStatusLine(p, '/app/bin/watcherator.js', null);
  wrapClaudeStatusLine(p, '/app/bin/watcherator.js', original);
  assert.equal(fs.readFileSync(`${file}.watcherator-backup`, 'utf8'), first);
});

test('install picks a stable node path on linux/macOS, process.execPath on Windows', () => {
  const p = home();
  install({ p, platform: 'linux', run: () => {}, findNode: () => '/usr/local/bin/node\n' });
  assert.match(fs.readFileSync(path.join(p.home, '.config', 'systemd', 'user', 'watcherator.service'), 'utf8'), /ExecStart="\/usr\/local\/bin\/node"/);
  assert.equal(pickNode('linux', () => { throw new Error('no sh'); }), process.execPath);
  assert.equal(pickNode('linux', () => ''), process.execPath);
  assert.equal(pickNode('win32', () => '/usr/bin/node'), process.execPath);
});

test('install: scheduling failure leaves settings.json and config untouched', () => {
  const p = home({ statusLine: { type: 'command', command: 'my-line.sh' } });
  const file = path.join(p.claudeDir, 'settings.json');
  const before = fs.readFileSync(file, 'utf8');
  const run = () => { throw new Error('systemctl missing'); };
  assert.throws(() => install({ p, platform: 'linux', run, findNode: () => '/usr/bin/node' }), /could not set up the background task: systemctl missing/);
  assert.equal(fs.readFileSync(file, 'utf8'), before);
  assert.ok(!fs.existsSync(p.config));
});

test('install run from the installed copy does not delete it', () => {
  const p = home();
  install({ p, platform: 'linux', run: () => {}, findNode: () => '/usr/bin/node' });
  fs.writeFileSync(path.join(p.app, 'marker'), 'x');
  install({ p, platform: 'linux', run: () => {}, findNode: () => '/usr/bin/node', pkgRoot: p.app });
  assert.ok(fs.existsSync(path.join(p.app, 'marker')));
  assert.ok(fs.existsSync(path.join(p.app, 'bin', 'watcherator.js')));
});
