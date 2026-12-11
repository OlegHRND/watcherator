import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createCapture } from '../src/claude-wrapper.js';
import { EVENT, fakeChild, expectedOut } from './fake-claude.js';

const MODULE = new URL('../src/claude-wrapper.js', import.meta.url).href;
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'wtr-wrap-'));
const runWrapper = (dir, argv, env = { ...process.env, WATCHERATOR_WRAPPED: '' }) =>
  spawnSync(process.execPath, ['--input-type=module', '-e', `import { main } from ${JSON.stringify(MODULE)}; main({ argv: process.argv.slice(1), dir: ${JSON.stringify(dir)} });`, ...argv], { input: 'hello stdin', env, timeout: 15000 });
const events = (dir) => fs.readFileSync(path.join(dir, 'claude-events.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));

test('wrapper: stdout passes through byte for byte, stdin reaches the child, exit code kept, one event captured', () => {
  const dir = tmp();
  const child = fakeChild(dir);
  const r = runWrapper(dir, [process.execPath, child, 'a b', '--x']);
  assert.equal(r.stdout.toString('utf8'), expectedOut(['a b', '--x']));
  assert.equal(r.status, 3);
  const ev = events(dir);
  assert.equal(ev.length, 1);
  assert.equal(ev[0].event.uuid, 'a');
  assert.ok(Math.abs(ev[0].ts - Date.now()) < 60000);
});

test('wrapper: a previous wrapper in claude-wrapper.next runs first, with the bundled path', () => {
  const dir = tmp();
  const child = fakeChild(dir);
  // node plays the previous wrapper: it is given the "bundled Claude" (our fake script) and the args
  fs.writeFileSync(path.join(dir, 'claude-wrapper.next'), process.execPath + '\n');
  const r = runWrapper(dir, [child, '--y']);
  assert.equal(r.stdout.toString('utf8'), expectedOut(['--y']));
  assert.equal(r.status, 3);
});

test('wrapper: a claude-wrapper.next naming our own launcher is ignored (no loop)', () => {
  const dir = tmp();
  const child = fakeChild(dir);
  fs.writeFileSync(path.join(dir, 'claude-wrapper.next'), path.join(dir, 'claude-wrapper').toUpperCase() + '\n');
  const r = runWrapper(dir, [process.execPath, child]);
  assert.equal(r.stdout.toString('utf8'), expectedOut([]));
  assert.equal(r.status, 3);
});

test('wrapper: sets WATCHERATOR_WRAPPED=1 and, when it is already set, skips claude-wrapper.next', () => {
  const dir = tmp();
  const child = path.join(dir, 'env.cjs');
  fs.writeFileSync(child, "process.stdout.write('wrapped=' + process.env.WATCHERATOR_WRAPPED);");
  let r = runWrapper(dir, [process.execPath, child], { ...process.env, WATCHERATOR_WRAPPED: '' });
  assert.equal(r.stdout.toString(), 'wrapped=1');
  fs.writeFileSync(path.join(dir, 'claude-wrapper.next'), path.join(dir, 'missing-wrapper'));
  r = runWrapper(dir, [process.execPath, child], { ...process.env, WATCHERATOR_WRAPPED: '1' });
  assert.equal(r.stderr.toString(), '');
  assert.equal(r.stdout.toString(), 'wrapped=1');
  assert.equal(r.status, 0);
});

test('wrapper: a child that cannot start gives a message and exit code 1', () => {
  const dir = tmp();
  const r = runWrapper(dir, [path.join(dir, 'missing-claude')]);
  assert.equal(r.status, 1);
  assert.match(r.stderr.toString(), /claude-wrapper: could not start/);
});

test('capture: split chunks, CRLF, duplicates, huge lines and write failures', () => {
  const dir = tmp();
  const file = path.join(dir, 'claude-events.jsonl');
  const push = createCapture(file, { now: () => 42, maxLine: 1000 });
  const line = EVENT('a');
  push(Buffer.from(line.slice(0, 10)));
  push(Buffer.from(line.slice(10) + '\r\nnoise\n' + EVENT('b') + '\n'));
  push(Buffer.from('{"type":"rate_limit_event","big":"' + 'x'.repeat(2000) + '"}\n'));
  push(Buffer.from(line.replace('0.19', '0.2') + '\n'));
  const got = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  assert.equal(got.length, 2);
  assert.deepEqual(got[0], { ts: 42, event: JSON.parse(line) });
  assert.equal(got[1].event.rate_limit_info.unifiedWindows.five_hour.utilization, 0.2);
  // a directory where the file should be: writes fail silently
  const bad = createCapture(dir);
  assert.doesNotThrow(() => bad(Buffer.from(line + '\n')));
});

test('wrapper: SIGTERM is forwarded and re-raised', { skip: process.platform === 'win32' && 'POSIX signals' }, async () => {
  const dir = tmp();
  const child = path.join(dir, 'sleep.mjs');
  fs.writeFileSync(child, "process.stdout.write('ready\\n'); setInterval(() => {}, 1000);");
  const { spawn } = await import('node:child_process');
  const w = spawn(process.execPath, ['--input-type=module', '-e', `import { main } from ${JSON.stringify(MODULE)}; main({ argv: process.argv.slice(1), dir: ${JSON.stringify(dir)} });`, process.execPath, child]);
  await new Promise((res) => w.stdout.once('data', res));
  w.kill('SIGTERM');
  const [code, signal] = await new Promise((res) => w.on('close', (c, s) => res([c, s])));
  assert.equal(code, null);
  assert.equal(signal, 'SIGTERM');
});

// The macOS/Linux launcher is a /bin/sh script; Git Bash's sh runs it on Windows.
const SH = process.platform === 'win32' ? (spawnSync('where', ['sh']).stdout?.toString().split(/\r?\n/)[0].trim() || 'sh') : 'sh';
const shSkip = spawnSync(SH, ['-c', 'exit 0']).status === 0 ? false : 'no sh';
// the environment with PATH (any casing) replaced
const withPath = (value) => {
  const env = { WATCHERATOR_WRAPPED: '' };
  for (const [k, v] of Object.entries(process.env)) if (k.toUpperCase() !== 'PATH' && k !== 'WATCHERATOR_WRAPPED') env[k] = v;
  env.PATH = value;
  return env;
};
const PKG = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const runScript = (script, argv, env = { ...process.env, WATCHERATOR_WRAPPED: '' }) =>
  spawnSync(SH, [script, ...argv], { input: 'hello stdin', env, timeout: 15000 });

test('the installed macOS/Linux script runs the wrapper', { skip: shSkip }, async () => {
  const { paths } = await import('../src/paths.js');
  const { install } = await import('../src/install.js');
  const { writeJson } = await import('../src/jsonfile.js');
  const h = tmp();
  const p = paths({ WATCHERATOR_USER_HOME: h, WATCHERATOR_VSCODE_SETTINGS: path.join(h, 'Code', 'User', 'settings.json'), WATCHERATOR_VSCODE_EXT_DIR: path.join(h, 'ext') });
  fs.mkdirSync(path.join(p.claudeDir, 'projects'), { recursive: true });
  writeJson(path.join(p.claudeDir, '.credentials.json'), { claudeAiOauth: { subscriptionType: 'pro' } });
  fs.mkdirSync(path.dirname(p.vscodeSettings), { recursive: true });
  fs.mkdirSync(path.join(p.vscodeExtDir, 'anthropic.claude-code-2.1.341-linux-x64'), { recursive: true });
  install({ p, platform: 'linux', run: () => {}, findNode: () => process.execPath, endpoint: 'https://x.test', enableVsCode: true, vscode: { smoke: () => ({ ok: true }) } });
  assert.ok(fs.readFileSync(p.wrapperScript, 'utf8').startsWith('#!/bin/sh\n'));
  const child = fakeChild(tmp());
  const r = runScript(p.wrapperScript, [process.execPath, child, '--z']);
  assert.equal(r.stdout.toString('utf8'), expectedOut(['--z']));
  assert.equal(r.status, 3);
  assert.equal(events(p.root).length, 1);
});

test('launcher script: paths with spaces and quotes; missing node or app runs Claude directly', { skip: shSkip }, async () => {
  const { posixLauncherScript } = await import('../src/vscode-setup.js');
  const base = tmp();
  // our app folder, with a space and a quote in its path
  const app = path.join(base, "my app's copy");
  fs.cpSync(path.join(PKG, 'src'), path.join(app, 'src'), { recursive: true });
  fs.copyFileSync(path.join(PKG, 'package.json'), path.join(app, 'package.json'));
  const root = path.join(base, 'data dir');
  fs.mkdirSync(root);
  const child = fakeChild(tmp());
  const script = (node, appDir = app) => {
    const file = path.join(root, 'claude-wrapper');
    fs.writeFileSync(file, posixLauncherScript({ app: appDir, root, node }));
    return file;
  };
  const hasEvents = () => fs.existsSync(path.join(root, 'claude-events.jsonl'));

  // the node recorded at install
  let r = runScript(script(process.execPath), [process.execPath, child, 'a b']);
  assert.equal(r.stdout.toString('utf8'), expectedOut(['a b']));
  assert.equal(r.status, 3);
  assert.ok(hasEvents());
  fs.rmSync(path.join(root, 'claude-events.jsonl'));

  // recorded node gone: node from PATH
  const nodeDir = path.dirname(process.execPath);
  r = runScript(script(path.join(base, 'gone', 'node')), [process.execPath, child], withPath(nodeDir + path.delimiter + path.dirname(SH)));
  assert.equal(r.stdout.toString('utf8'), expectedOut([]));
  assert.ok(hasEvents());
  fs.rmSync(path.join(root, 'claude-events.jsonl'));

  // no node anywhere: Claude runs directly, nothing captured
  const noNode = withPath(process.platform === 'win32' ? path.dirname(SH) : '/usr/bin:/bin');
  if (spawnSync(SH, ['-c', 'command -v node || [ -x /opt/homebrew/bin/node ] || [ -x /usr/local/bin/node ] || [ -x /usr/bin/node ]'], { env: noNode }).status !== 0) {
    r = runScript(script(path.join(base, 'gone', 'node')), [process.execPath, child, '--q'], noNode);
    assert.equal(r.stdout.toString('utf8'), expectedOut(['--q']));
    assert.equal(r.status, 3);
    assert.ok(!hasEvents());
  }

  // our app folder missing (mid-reinstall): Claude runs directly
  r = runScript(script(process.execPath, path.join(base, 'no app')), [process.execPath, child]);
  assert.equal(r.stdout.toString('utf8'), expectedOut([]));
  assert.equal(r.status, 3);
  assert.ok(!hasEvents());
});
