import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { wrapClaudeStatusLine, restoreClaudeStatusLine, install, uninstall, pickNode } from '../src/install.js';
import { paths } from '../src/paths.js';
import { readJson, writeJson } from '../src/jsonfile.js';
import { parseJsonc } from '../src/vscode.js';
import { tick } from '../src/tick.js';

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

// --- VS Code ---
function vsHome({ settings, extension = true } = {}) {
  const h = fs.mkdtempSync(path.join(os.tmpdir(), 'wtr-'));
  const appData = fs.mkdtempSync(path.join(os.tmpdir(), 'wtr-appdata-'));
  const settingsFile = path.join(appData, 'Code', 'User', 'settings.json');
  const extDir = path.join(h, '.vscode', 'extensions');
  const p = paths({ WATCHERATOR_USER_HOME: h, WATCHERATOR_VSCODE_SETTINGS: settingsFile, WATCHERATOR_VSCODE_EXT_DIR: extDir });
  fs.mkdirSync(path.join(p.claudeDir, 'projects'), { recursive: true });
  writeJson(path.join(p.claudeDir, '.credentials.json'), { claudeAiOauth: { subscriptionType: 'pro' } });
  fs.mkdirSync(path.dirname(settingsFile), { recursive: true });
  if (settings !== undefined) fs.writeFileSync(settingsFile, settings);
  if (extension) fs.mkdirSync(path.join(extDir, 'anthropic.claude-code-2.1.341-win32-x64'), { recursive: true });
  return p;
}
const fakeCompile = (calls = []) => (out) => {
  calls.push(out);
  fs.writeFileSync(out, 'fake exe');
};
const KEY = 'claudeCode.claudeProcessWrapper';
const okSmoke = () => ({ ok: true });
const vsValue = (p) => parseJsonc(fs.readFileSync(p.vscodeSettings, 'utf8'))[KEY];

test('install on Windows builds the launcher, sets the VS Code setting; uninstall restores', () => {
  const before = '{\n  // mine\n  "editor.fontSize": 14,\n}\n';
  const p = vsHome({ settings: before });
  const calls = [];
  const r = install({ p, platform: 'win32', run: () => {}, enableVsCode: true, vscode: { smoke: okSmoke, csc: 'csc.exe', compile: fakeCompile(calls) } });
  assert.equal(r.vscode, 'VS Code: Claude limit readings on (takes effect in new Claude chats)');
  assert.equal(fs.readFileSync(p.wrapperExe, 'utf8'), 'fake exe');
  assert.equal(vsValue(p), p.wrapperExe);
  assert.equal(fs.readFileSync(p.wrapperNext, 'utf8'), '');
  const config = readJson(p.config, null);
  assert.equal(config.originalVsCodeWrapper, null);
  assert.match(config.vscodeWrapperHash, /^[0-9a-f]{64}$/);
  // reinstall with the same source keeps the exe
  install({ p, platform: 'win32', run: () => {}, enableVsCode: true, vscode: { smoke: okSmoke, csc: 'csc.exe', compile: fakeCompile(calls) } });
  assert.equal(calls.length, 1);
  assert.equal(readJson(p.config, null).originalVsCodeWrapper, null);

  const lines = uninstall({ p, platform: 'win32', run: () => {}, keepData: false });
  assert.equal(fs.readFileSync(p.vscodeSettings, 'utf8'), before);
  assert.ok(!fs.existsSync(p.wrapperExe));
  assert.ok(!fs.existsSync(p.root));
  assert.ok(Array.isArray(lines));
});

test('install chains an existing VS Code wrapper and uninstall puts it back', () => {
  const mine = 'D:\\tools\\my-wrapper.exe';
  const p = vsHome({ settings: JSON.stringify({ [KEY]: mine }, null, 2) });
  install({ p, platform: 'win32', run: () => {}, enableVsCode: true, vscode: { smoke: okSmoke, csc: 'csc.exe', compile: fakeCompile() } });
  assert.equal(fs.readFileSync(p.wrapperNext, 'utf8'), mine);
  assert.equal(vsValue(p), p.wrapperExe);
  // a second install sees our own value and keeps the stored original
  install({ p, platform: 'win32', run: () => {}, enableVsCode: true, vscode: { smoke: okSmoke, csc: 'csc.exe', compile: fakeCompile() } });
  assert.equal(readJson(p.config, null).originalVsCodeWrapper, mine);
  assert.equal(fs.readFileSync(p.wrapperNext, 'utf8'), mine);
  uninstall({ p, platform: 'win32', run: () => {}, keepData: true });
  assert.equal(vsValue(p), mine);
  assert.ok(!fs.existsSync(p.wrapperNext));
  assert.ok(!fs.existsSync(p.wrapperExe));
});

test('install never chains to its own launcher and recovers the original from claude-wrapper.next', () => {
  const mine = 'D:\\tools\\my-wrapper.exe';
  // config lost while the setting holds our launcher: the original comes back from claude-wrapper.next
  let p = vsHome({ settings: '{}' });
  fs.mkdirSync(p.root, { recursive: true });
  fs.writeFileSync(p.vscodeSettings, JSON.stringify({ [KEY]: p.wrapperExe }));
  fs.writeFileSync(p.wrapperNext, mine + '\n');
  install({ p, platform: 'win32', run: () => {}, enableVsCode: true, vscode: { smoke: okSmoke, csc: 'csc.exe', compile: fakeCompile() } });
  assert.equal(readJson(p.config, null).originalVsCodeWrapper, mine);
  assert.equal(fs.readFileSync(p.wrapperNext, 'utf8'), mine);
  assert.equal(vsValue(p), p.wrapperExe);

  // the setting names our launcher in another spelling, and so does claude-wrapper.next
  p = vsHome({ settings: '{}' });
  fs.mkdirSync(p.root, { recursive: true });
  const other = p.wrapperExe.toUpperCase().replace(/\\/g, '/');
  fs.writeFileSync(p.vscodeSettings, JSON.stringify({ [KEY]: other }));
  fs.writeFileSync(p.wrapperNext, other);
  install({ p, platform: 'win32', run: () => {}, enableVsCode: true, vscode: { smoke: okSmoke, csc: 'csc.exe', compile: fakeCompile() } });
  assert.equal(readJson(p.config, null).originalVsCodeWrapper, null);
  assert.equal(fs.readFileSync(p.wrapperNext, 'utf8'), '');

  // WATCHERATOR_HOME elsewhere: our launcher path does not end in .watcherator, still never chained
  const h = fs.mkdtempSync(path.join(os.tmpdir(), 'wtr-'));
  p = { ...vsHome({ settings: '{}' }) };
  const q = paths({ WATCHERATOR_USER_HOME: p.home, WATCHERATOR_HOME: path.join(h, 'wtr-data'), WATCHERATOR_VSCODE_SETTINGS: p.vscodeSettings, WATCHERATOR_VSCODE_EXT_DIR: p.vscodeExtDir });
  fs.writeFileSync(q.vscodeSettings, JSON.stringify({ [KEY]: q.wrapperExe }));
  install({ p: q, platform: 'win32', run: () => {}, enableVsCode: true, vscode: { smoke: okSmoke, csc: 'csc.exe', compile: fakeCompile() } });
  assert.equal(fs.readFileSync(q.wrapperNext, 'utf8'), '');
});

test('install on Linux writes an executable /bin/sh script that knows the install-time node', () => {
  const p = vsHome();
  const r = install({ p, platform: 'linux', run: () => {}, findNode: () => '/usr/bin/node', enableVsCode: true, vscode: { smoke: okSmoke } });
  assert.match(r.vscode, /readings on/);
  const script = fs.readFileSync(p.wrapperScript, 'utf8');
  assert.ok(script.startsWith('#!/bin/sh\n'));
  assert.ok(script.includes("node='/usr/bin/node'"));
  assert.ok(script.includes('claude-wrapper.js'));
  if (process.platform !== 'win32') assert.ok(fs.statSync(p.wrapperScript).mode & 0o100);
  assert.equal(vsValue(p), p.wrapperScript);
  uninstall({ p, platform: 'linux', run: () => {}, keepData: true });
  assert.equal(vsValue(p), undefined);
  assert.ok(!fs.existsSync(p.wrapperScript));
});

test('VS Code part: skipped without the extension, without csc, or with unreadable settings; install still works', () => {
  let p = vsHome({ extension: false });
  let r = install({ p, platform: 'win32', run: () => {}, enableVsCode: true, vscode: { smoke: okSmoke, csc: 'csc.exe', compile: fakeCompile() } });
  assert.equal(r.vscode, 'VS Code: skipped (VS Code with the Claude extension was not found)');
  assert.ok(!fs.existsSync(p.vscodeSettings));

  p = vsHome({ settings: '{}' });
  r = install({ p, platform: 'win32', run: () => {}, enableVsCode: true, vscode: { smoke: okSmoke, csc: null } });
  assert.match(r.vscode, /VS Code: skipped .*csc\.exe/);
  assert.equal(fs.readFileSync(p.vscodeSettings, 'utf8'), '{}');

  p = vsHome({ settings: '{ "a": ' });
  r = install({ p, platform: 'win32', run: () => {}, enableVsCode: true, vscode: { smoke: okSmoke, csc: 'csc.exe', compile: fakeCompile() } });
  assert.match(r.vscode, /VS Code: skipped .*settings\.json/);
  assert.equal(fs.readFileSync(p.vscodeSettings, 'utf8'), '{ "a": ');
  assert.ok(fs.existsSync(p.config));

  p = vsHome({ settings: '{}' });
  r = install({ p, platform: 'win32', run: () => {}, enableVsCode: true, vscode: { smoke: okSmoke, csc: 'csc.exe', compile: () => { throw new Error('boom'); } } });
  assert.match(r.vscode, /VS Code: skipped .*boom/);
  assert.ok(fs.existsSync(p.config));
});

test('a locked launcher: same source is kept, a new source asks for a VS Code restart', () => {
  const p = vsHome({ settings: '{}' });
  install({ p, platform: 'win32', run: () => {}, enableVsCode: true, vscode: { smoke: okSmoke, csc: 'csc.exe', compile: fakeCompile() } });
  const locked = () => { throw Object.assign(new Error('busy'), { code: 'EBUSY' }); };
  // same hash: nothing to do even though the file is locked
  let r = install({ p, platform: 'win32', run: () => {}, enableVsCode: true, vscode: { smoke: okSmoke, csc: 'csc.exe', compile: fakeCompile(), rename: locked } });
  assert.match(r.vscode, /readings on/);
  const config = readJson(p.config, null);
  config.vscodeWrapperHash = 'old';
  writeJson(p.config, config);
  r = install({ p, platform: 'win32', run: () => {}, enableVsCode: true, vscode: { smoke: okSmoke, csc: 'csc.exe', compile: fakeCompile(), rename: locked } });
  assert.match(r.vscode, /restart VS Code/);
  assert.equal(readJson(p.config, null).vscodeWrapperHash, 'old');
  assert.deepEqual(fs.readdirSync(p.root).filter((n) => n.includes('.tmp')), []);
});

test('a launcher in use is renamed aside and replaced; leftovers go on later installs and ticks', async () => {
  const p = vsHome({ settings: '{}' });
  install({ p, platform: 'win32', run: () => {}, enableVsCode: true, vscode: { smoke: okSmoke, csc: 'csc.exe', compile: fakeCompile() } });
  // Windows refuses to replace a running exe, but lets it be renamed
  const lockedTarget = (from, to) => {
    if (to === p.wrapperExe && fs.existsSync(to)) throw Object.assign(new Error('busy'), { code: 'EPERM' });
    fs.renameSync(from, to);
  };
  const config = readJson(p.config, null);
  config.vscodeWrapperHash = 'old';
  writeJson(p.config, config);
  const newCompile = (out) => fs.writeFileSync(out, 'new exe');
  const r = install({ p, platform: 'win32', run: () => {}, enableVsCode: true, vscode: { smoke: okSmoke, csc: 'csc.exe', compile: newCompile, rename: lockedTarget } });
  assert.equal(r.vscode, 'VS Code: Claude limit readings on (takes effect in new Claude chats)');
  assert.equal(fs.readFileSync(p.wrapperExe, 'utf8'), 'new exe');
  assert.notEqual(readJson(p.config, null).vscodeWrapperHash, 'old');
  const old = fs.readdirSync(p.root).filter((n) => /^claude-wrapper\.old-\d+\.exe$/.test(n));
  assert.equal(old.length, 1);
  assert.equal(fs.readFileSync(path.join(p.root, old[0]), 'utf8'), 'fake exe');
  // the next tick removes the leftover
  await tick({ p, fetchImpl: async () => ({ ok: true, status: 200 }), smoke: okSmoke });
  assert.deepEqual(fs.readdirSync(p.root).filter((n) => n.includes('.old-')), []);
  // and so does the next install
  fs.writeFileSync(path.join(p.root, 'claude-wrapper.old-1.exe'), 'x');
  install({ p, platform: 'win32', run: () => {}, enableVsCode: true, vscode: { smoke: okSmoke, csc: 'csc.exe', compile: newCompile } });
  assert.deepEqual(fs.readdirSync(p.root).filter((n) => n.includes('.old-')), []);
});

test('uninstall without config.json still restores the setting: original from claude-wrapper.next, else removed', () => {
  const mine = 'D:\\tools\\my-wrapper.exe';
  let p = vsHome({ settings: JSON.stringify({ [KEY]: mine, other: 1 }) });
  install({ p, platform: 'win32', run: () => {}, enableVsCode: true, vscode: { smoke: okSmoke, csc: 'csc.exe', compile: fakeCompile() } });
  fs.rmSync(p.config);
  uninstall({ p, platform: 'win32', run: () => {}, keepData: false });
  assert.equal(vsValue(p), mine);
  assert.ok(!fs.existsSync(p.root));

  p = vsHome({ settings: '{"other": 1}' });
  install({ p, platform: 'win32', run: () => {}, enableVsCode: true, vscode: { smoke: okSmoke, csc: 'csc.exe', compile: fakeCompile() } });
  fs.rmSync(p.config);
  fs.rmSync(p.wrapperNext);
  uninstall({ p, platform: 'win32', run: () => {}, keepData: false });
  assert.deepEqual(parseJsonc(fs.readFileSync(p.vscodeSettings, 'utf8')), { other: 1 });
  assert.ok(!fs.existsSync(p.root));
});

test('uninstall with an unreadable settings.json keeps the launcher and says how to fix it by hand', () => {
  const p = vsHome({ settings: '{}' });
  install({ p, platform: 'win32', run: () => {}, enableVsCode: true, vscode: { smoke: okSmoke, csc: 'csc.exe', compile: fakeCompile() } });
  const broken = `{ "${KEY}": "${p.wrapperExe.replace(/\\/g, '\\\\')}", `;
  fs.writeFileSync(p.vscodeSettings, broken);
  const lines = uninstall({ p, platform: 'win32', run: () => {}, keepData: false });
  assert.ok(lines.some((l) => l.includes(`remove the line "${KEY}" from ${p.vscodeSettings}`)), lines.join('\n'));
  assert.equal(fs.readFileSync(p.vscodeSettings, 'utf8'), broken);
  assert.ok(fs.existsSync(p.wrapperExe));
  assert.ok(fs.existsSync(p.wrapperNext));
  assert.ok(fs.existsSync(p.config));
  // once fixed, uninstall again finishes the job
  fs.writeFileSync(p.vscodeSettings, broken.replace(/, $/, '}'));
  uninstall({ p, platform: 'win32', run: () => {}, keepData: false });
  assert.equal(vsValue(p), undefined);
  assert.ok(!fs.existsSync(p.root));
});

test('install leaves the setting alone when the launcher cannot run (smoke test)', () => {
  const before = '{\n  "a": 1\n}\n';
  const p = vsHome({ settings: before });
  // the fake exe is not a program: the real smoke test fails
  const r = install({ p, platform: 'win32', run: () => {}, enableVsCode: true, vscode: { csc: 'csc.exe', compile: fakeCompile() } });
  assert.equal(r.vscode, 'VS Code: skipped (the launcher could not run on this PC (maybe blocked by security software))');
  assert.equal(fs.readFileSync(p.vscodeSettings, 'utf8'), before);
  assert.equal(readJson(p.config, null).vscodeWrapper, undefined);
});

test('install turns capture off when a launcher that was on can no longer run', () => {
  const mine = 'D:\\tools\\my-wrapper.exe';
  const p = vsHome({ settings: JSON.stringify({ [KEY]: mine }) });
  install({ p, platform: 'win32', run: () => {}, enableVsCode: true, vscode: { smoke: okSmoke, csc: 'csc.exe', compile: fakeCompile() } });
  assert.equal(vsValue(p), p.wrapperExe);
  const r = install({ p, platform: 'win32', run: () => {}, enableVsCode: true, vscode: { smoke: () => ({ ok: false }), csc: 'csc.exe', compile: fakeCompile() } });
  assert.match(r.vscode, /could not run on this PC/);
  assert.equal(vsValue(p), mine);
  assert.equal(readJson(p.config, null).vscodeWrapper, undefined);
});

test('plain install leaves VS Code alone and prints the hint; a later plain install keeps capture that is on', () => {
  const before = '{"a": 1}';
  const p = vsHome({ settings: before });
  let r = install({ p, platform: 'win32', run: () => {}, vscode: { smoke: okSmoke, csc: 'csc.exe', compile: fakeCompile() } });
  assert.equal(r.vscode, "Claude in VS Code: run 'npx github:OlegHRND/watcherator install --vscode' to also measure it (see the side effects first)");
  assert.equal(fs.readFileSync(p.vscodeSettings, 'utf8'), before);
  assert.ok(!fs.existsSync(p.wrapperExe));
  // without VS Code and the extension: no hint
  r = install({ p: vsHome({ extension: false }), platform: 'win32', run: () => {}, vscode: { smoke: okSmoke, csc: 'csc.exe', compile: fakeCompile() } });
  assert.equal(r.vscode, null);
  // turned on once, a plain reinstall (an update) keeps it on
  install({ p, platform: 'win32', run: () => {}, enableVsCode: true, vscode: { smoke: okSmoke, csc: 'csc.exe', compile: fakeCompile() } });
  r = install({ p, platform: 'win32', run: () => {}, vscode: { smoke: okSmoke, csc: 'csc.exe', compile: fakeCompile() } });
  assert.match(r.vscode, /readings on/);
  assert.equal(vsValue(p), p.wrapperExe);
});
