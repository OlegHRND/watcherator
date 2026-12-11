import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { cscPath, compileLauncher } from '../src/launcher.js';
import { fakeChild, expectedOut } from './fake-claude.js';

const skip = process.platform !== 'win32' ? 'Windows only' : !cscPath() ? 'csc.exe not found' : false;
let exe;
const build = () => {
  if (!exe) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wtr-exe-'));
    exe = path.join(dir, 'claude-wrapper.exe');
    compileLauncher(exe);
  }
  return exe;
};
// a fresh dir per test (events file and .next live next to the exe)
const freshExe = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wtr-win-'));
  const copy = path.join(dir, 'claude-wrapper.exe');
  fs.copyFileSync(build(), copy);
  return { dir, exe: copy };
};
const events = (dir) => fs.readFileSync(path.join(dir, 'claude-events.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

test('launcher: passthrough, quoting, stdin, exit code, one event captured', { skip }, () => {
  const { dir, exe } = freshExe();
  const child = fakeChild(dir);
  const args = ['a b', '--x', 'q"uote', 'back\\slash\\', 'tail\\ "x"', ''];
  const r = spawnSync(exe, [process.execPath, child, ...args], { input: 'hello stdin' });
  assert.equal(r.stderr.toString(), '');
  assert.equal(r.stdout.toString('utf8'), expectedOut(args));
  assert.equal(r.status, 3);
  const ev = events(dir);
  assert.equal(ev.length, 1);
  assert.equal(ev[0].event.uuid, 'a');
  assert.ok(Math.abs(ev[0].ts - Date.now()) < 60000);
});

test('launcher: chains to the previous wrapper in claude-wrapper.next', { skip }, () => {
  const { dir, exe } = freshExe();
  const child = fakeChild(dir);
  fs.writeFileSync(path.join(dir, 'claude-wrapper.next'), process.execPath + '\r\n');
  const r = spawnSync(exe, [child, '--y'], { input: 'hello stdin' });
  assert.equal(r.stdout.toString('utf8'), expectedOut(['--y']));
  assert.equal(r.status, 3);
});

test('launcher: a program that cannot start gives exit code 1 and a message', { skip }, () => {
  const { dir, exe } = freshExe();
  const r = spawnSync(exe, [path.join(dir, 'missing.exe')]);
  assert.equal(r.status, 1);
  assert.match(r.stderr.toString(), /claude-wrapper: could not start/);
});

test('launcher: a 2 MiB line passes through intact and capture keeps working', { skip }, () => {
  const { dir, exe } = freshExe();
  const child = path.join(dir, 'big.mjs');
  const ev = JSON.stringify({ type: 'rate_limit_event', rate_limit_info: { unifiedWindows: { five_hour: { utilization: 0.5 } } }, uuid: 'z' });
  const expected = '{"type":"rate_limit_event","pad":"' + 'x'.repeat(2 * 1024 * 1024) + '"}\n' + ev + '\n';
  fs.writeFileSync(child, `process.stdout.write(${JSON.stringify(expected)});`);
  const r = spawnSync(exe, [process.execPath, child], { maxBuffer: 64 * 1024 * 1024 });
  const out = r.stdout.toString('utf8');
  assert.equal(r.status, 0);
  assert.equal(out.length, expected.length);
  assert.ok(out === expected, 'output differs');
  const got = events(dir);
  assert.equal(got.length, 1);
  assert.equal(got[0].event.uuid, 'z');
});

test('launcher: killing it ends Claude and Claude\'s own children', { skip }, async () => {
  const { dir, exe } = freshExe();
  const child = path.join(dir, 'tree.mjs');
  // the grandchild is detached, so only the launcher's job can end it
  fs.writeFileSync(child, `
import { spawn } from 'node:child_process';
const g = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: true, stdio: 'ignore' });
process.stdout.write(JSON.stringify({ child: process.pid, grandchild: g.pid }) + '\\n');
setInterval(() => {}, 1000);
`);
  const w = spawn(exe, [process.execPath, child], { stdio: ['ignore', 'pipe', 'inherit'] });
  const pids = await new Promise((res) => {
    let buf = '';
    w.stdout.on('data', (d) => {
      buf += d;
      if (buf.includes('\n')) res(JSON.parse(buf.split('\n')[0]));
    });
  });
  assert.ok(alive(pids.child) && alive(pids.grandchild));
  w.kill();
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline && (alive(pids.child) || alive(pids.grandchild))) await new Promise((r) => setTimeout(r, 100));
  const left = [pids.child, pids.grandchild].filter(alive);
  for (const pid of left) process.kill(pid);
  assert.deepEqual(left, []);
});

test('launcher: adds little latency to a round trip', { skip }, async () => {
  const { dir, exe } = freshExe();
  const child = path.join(dir, 'echo.mjs');
  fs.writeFileSync(child, "process.stdin.on('data', (d) => process.stdout.write(d));");
  const roundTrips = async (cmd, args) => {
    const c = spawn(cmd, args, { stdio: ['pipe', 'pipe', 'inherit'] });
    const times = [];
    for (let i = 0; i < 30; i++) {
      const t0 = process.hrtime.bigint();
      const got = new Promise((res) => c.stdout.once('data', res));
      c.stdin.write(`ping ${i}\n`);
      await got;
      times.push(Number(process.hrtime.bigint() - t0) / 1e6);
    }
    c.stdin.end();
    await new Promise((res) => c.on('close', res));
    return times.sort((a, b) => a - b)[15];
  };
  const direct = await roundTrips(process.execPath, [child]);
  const wrapped = await roundTrips(exe, [process.execPath, child]);
  console.log(`round trip median: direct ${direct.toFixed(2)} ms, through the launcher ${wrapped.toFixed(2)} ms`);
  assert.ok(wrapped - direct < 20, `launcher adds ${wrapped - direct} ms`);
});

test('install builds a real launcher; its readings reach tick', { skip }, async () => {
  const { paths } = await import('../src/paths.js');
  const { install } = await import('../src/install.js');
  const { tick } = await import('../src/tick.js');
  const { writeJson } = await import('../src/jsonfile.js');
  const h = fs.mkdtempSync(path.join(os.tmpdir(), 'wtr-'));
  const p = paths({ WATCHERATOR_USER_HOME: h, WATCHERATOR_VSCODE_SETTINGS: path.join(h, 'AppData', 'Code', 'User', 'settings.json'), WATCHERATOR_VSCODE_EXT_DIR: path.join(h, 'ext') });
  fs.mkdirSync(path.join(p.claudeDir, 'projects'), { recursive: true });
  writeJson(path.join(p.claudeDir, '.credentials.json'), { claudeAiOauth: { subscriptionType: 'pro' } });
  fs.mkdirSync(path.dirname(p.vscodeSettings), { recursive: true });
  fs.mkdirSync(path.join(p.vscodeExtDir, 'anthropic.claude-code-2.1.341-win32-x64'), { recursive: true });
  const r = install({ p, platform: 'win32', run: () => {}, endpoint: 'https://x.test' });
  assert.match(r.vscode, /readings on/);
  const child = fakeChild(fs.mkdtempSync(path.join(os.tmpdir(), 'wtr-')));
  const out = spawnSync(p.wrapperExe, [process.execPath, child], { input: 'hello stdin' });
  assert.equal(out.stdout.toString('utf8'), expectedOut([]));
  await tick({ p, fetchImpl: async () => ({ ok: true, status: 200 }) });
  const state = JSON.parse(fs.readFileSync(p.state, 'utf8'));
  const readings = state.data.claude.readings;
  assert.deepEqual(readings.map((x) => [x.window, x.pct]), [['5h', 19], ['7d', 3]]);
});
