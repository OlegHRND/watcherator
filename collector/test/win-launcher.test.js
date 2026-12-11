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
  const r = spawnSync(exe, [child, '--y'], { input: 'hello stdin', env: { ...process.env, WATCHERATOR_WRAPPED: '' } });
  assert.equal(r.stdout.toString('utf8'), expectedOut(['--y']));
  assert.equal(r.status, 3);
});

test('launcher: a claude-wrapper.next naming the launcher itself is ignored (no loop)', { skip }, () => {
  const { dir, exe } = freshExe();
  const child = fakeChild(dir);
  // another spelling of the same path
  fs.writeFileSync(path.join(dir, 'claude-wrapper.next'), exe.toUpperCase().replace(/\\/g, '/') + '\n');
  const r = spawnSync(exe, [process.execPath, child], { input: 'hello stdin', timeout: 15000 });
  assert.equal(r.error, undefined);
  assert.equal(r.stdout.toString('utf8'), expectedOut([]));
  assert.equal(r.status, 3);
});

test('launcher: sets WATCHERATOR_WRAPPED=1 and, when it is already set, skips claude-wrapper.next', { skip }, () => {
  const { dir, exe } = freshExe();
  const child = path.join(dir, 'env.cjs');
  fs.writeFileSync(child, "process.stdout.write('wrapped=' + process.env.WATCHERATOR_WRAPPED);");
  let r = spawnSync(exe, [process.execPath, child], { env: { ...process.env, WATCHERATOR_WRAPPED: '' } });
  assert.equal(r.stdout.toString(), 'wrapped=1');
  fs.writeFileSync(path.join(dir, 'claude-wrapper.next'), path.join(dir, 'missing-wrapper.exe'));
  r = spawnSync(exe, [process.execPath, child], { env: { ...process.env, WATCHERATOR_WRAPPED: '1' } });
  assert.equal(r.stderr.toString(), '');
  assert.equal(r.stdout.toString(), 'wrapped=1');
  assert.equal(r.status, 0);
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

const waitFor = async (cond, ms = 5000) => {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline && !cond()) await new Promise((r) => setTimeout(r, 100));
  return cond();
};
const kill = (pid) => {
  try {
    process.kill(pid);
  } catch {
    // gone
  }
};
const firstLine = (stream) => new Promise((res) => {
  let buf = '';
  stream.on('data', (d) => {
    buf += d;
    if (buf.includes('\n')) res(JSON.parse(buf.split('\n')[0]));
  });
});

test('launcher: killing it ends Claude; Claude\'s own children live on as without the launcher', { skip }, async () => {
  const { dir, exe } = freshExe();
  const child = path.join(dir, 'tree.mjs');
  fs.writeFileSync(child, `
import { spawn } from 'node:child_process';
const g = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: true, stdio: 'ignore' });
process.stdout.write(JSON.stringify({ child: process.pid, grandchild: g.pid }) + '\\n');
setInterval(() => {}, 1000);
`);
  const w = spawn(exe, [process.execPath, child], { stdio: ['ignore', 'pipe', 'inherit'] });
  const pids = await firstLine(w.stdout);
  try {
    assert.ok(alive(pids.child) && alive(pids.grandchild));
    w.kill();
    assert.ok(await waitFor(() => !alive(pids.child)), 'Claude still runs after the launcher was killed');
    assert.ok(alive(pids.grandchild), 'a process Claude started was killed with the launcher');
  } finally {
    kill(pids.child);
    kill(pids.grandchild);
  }
});

// A program Claude opens with "start" (an app, a dev server) must outlive the chat, like without the launcher.
const startKeeper = (dir, stay) => {
  const keeper = path.join(dir, 'keeper.cjs');
  const pidFile = path.join(dir, 'keeper.pid');
  fs.writeFileSync(keeper, "require('fs').writeFileSync(process.argv[2], String(process.pid)); setInterval(() => {}, 1000);");
  const child = path.join(dir, 'starter.cjs');
  fs.writeFileSync(child, `
const { execSync } = require('child_process');
execSync('start "" ' + ${JSON.stringify(JSON.stringify(process.execPath))} + ' ' + ${JSON.stringify(JSON.stringify(keeper))} + ' ' + ${JSON.stringify(JSON.stringify(pidFile))}, { stdio: 'ignore', windowsHide: true });
process.stdout.write(JSON.stringify({ child: process.pid }) + '\\n');
${stay ? 'setInterval(() => {}, 1000);' : ''}
`);
  return { child, pidFile };
};
const keeperPid = async (pidFile) => {
  assert.ok(await waitFor(() => fs.existsSync(pidFile) && fs.readFileSync(pidFile, 'utf8').length > 0), 'the started program never ran');
  return Number(fs.readFileSync(pidFile, 'utf8'));
};

test('launcher: a program Claude starts with "start" outlives the launcher when Claude exits', { skip }, async () => {
  const { dir, exe } = freshExe();
  const { child, pidFile } = startKeeper(dir, false);
  const w = spawn(exe, [process.execPath, child], { stdio: ['ignore', 'pipe', 'inherit'] });
  // 'exit', not 'close': the started program inherits the pipe, as it would without the launcher
  await new Promise((res) => w.on('exit', res));
  const pid = await keeperPid(pidFile);
  try {
    await new Promise((r) => setTimeout(r, 500));
    assert.ok(alive(pid), 'the started program died with the launcher');
  } finally {
    kill(pid);
  }
});

test('launcher: a program Claude starts with "start" outlives a killed launcher; Claude itself ends', { skip }, async () => {
  const { dir, exe } = freshExe();
  const { child, pidFile } = startKeeper(dir, true);
  const w = spawn(exe, [process.execPath, child], { stdio: ['ignore', 'pipe', 'inherit'] });
  const pids = await firstLine(w.stdout);
  const pid = await keeperPid(pidFile);
  try {
    w.kill();
    assert.ok(await waitFor(() => !alive(pids.child)), 'Claude still runs after the launcher was killed');
    await new Promise((r) => setTimeout(r, 500));
    assert.ok(alive(pid), 'the started program died with the launcher');
  } finally {
    kill(pids.child);
    kill(pid);
  }
});

test('launcher: launchers writing events at the same time never overwrite each other', { skip }, async () => {
  const { dir, exe } = freshExe();
  const child = path.join(dir, 'many.cjs');
  // distinct events (each has its own utilization), padded so writes take a while
  fs.writeFileSync(child, `
const id = process.argv[2];
const pad = 'p'.repeat(3000);
let out = '';
for (let i = 0; i < 400; i++) out += JSON.stringify({ type: 'rate_limit_event', rate_limit_info: { unifiedWindows: { five_hour: { utilization: i / 1000, id } } }, pad, uuid: id + i }) + '\\n';
process.stdout.write(out);
`);
  const runs = ['a', 'b', 'c', 'd'].map((id) => new Promise((res) => {
    const w = spawn(exe, [process.execPath, child, id], { stdio: ['ignore', 'ignore', 'inherit'] });
    w.on('exit', res);
  }));
  await Promise.all(runs);
  const lines = fs.readFileSync(path.join(dir, 'claude-events.jsonl'), 'utf8').split('\n').filter(Boolean);
  const bad = lines.filter((l) => {
    try {
      JSON.parse(l);
      return false;
    } catch {
      return true;
    }
  });
  assert.equal(bad.length, 0, 'mangled lines');
  assert.equal(lines.length, 1600);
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
  const r = install({ p, platform: 'win32', run: () => {}, endpoint: 'https://x.test', enableVsCode: true });
  assert.match(r.vscode, /readings on/);
  const child = fakeChild(fs.mkdtempSync(path.join(os.tmpdir(), 'wtr-')));
  const out = spawnSync(p.wrapperExe, [process.execPath, child], { input: 'hello stdin' });
  assert.equal(out.stdout.toString('utf8'), expectedOut([]));
  await tick({ p, fetchImpl: async () => ({ ok: true, status: 200 }) });
  const state = JSON.parse(fs.readFileSync(p.state, 'utf8'));
  const readings = state.data.claude.readings;
  assert.deepEqual(readings.map((x) => [x.window, x.pct]), [['5h', 19], ['7d', 3]]);
});

test('install replaces a launcher that a running chat still uses', { skip }, async () => {
  const { paths } = await import('../src/paths.js');
  const { install } = await import('../src/install.js');
  const { writeJson, readJson } = await import('../src/jsonfile.js');
  const h = fs.mkdtempSync(path.join(os.tmpdir(), 'wtr-'));
  const p = paths({ WATCHERATOR_USER_HOME: h, WATCHERATOR_VSCODE_SETTINGS: path.join(h, 'AppData', 'Code', 'User', 'settings.json'), WATCHERATOR_VSCODE_EXT_DIR: path.join(h, 'ext') });
  fs.mkdirSync(path.join(p.claudeDir, 'projects'), { recursive: true });
  writeJson(path.join(p.claudeDir, '.credentials.json'), { claudeAiOauth: { subscriptionType: 'pro' } });
  fs.mkdirSync(path.dirname(p.vscodeSettings), { recursive: true });
  fs.mkdirSync(path.join(p.vscodeExtDir, 'anthropic.claude-code-2.1.341-win32-x64'), { recursive: true });
  const opts = { p, platform: 'win32', run: () => {}, endpoint: 'https://x.test', enableVsCode: true };
  install(opts);
  const chat = spawn(p.wrapperExe, [process.execPath, '-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  await new Promise((r) => setTimeout(r, 500));
  try {
    const before = fs.readFileSync(p.wrapperExe);
    const config = readJson(p.config, null);
    config.vscodeWrapperHash = 'old';
    writeJson(p.config, config);
    const r = install(opts);
    assert.equal(r.vscode, 'VS Code: Claude limit readings on (takes effect in new Claude chats)');
    assert.ok(!before.equals(fs.readFileSync(p.wrapperExe)), 'the launcher was not replaced');
    assert.equal(fs.readdirSync(p.root).filter((n) => n.startsWith('claude-wrapper.old-')).length, 1);
  } finally {
    chat.kill();
    await new Promise((r) => chat.on('exit', r));
  }
  install(opts);
  assert.deepEqual(fs.readdirSync(p.root).filter((n) => n.startsWith('claude-wrapper.old-')), []);
});

test('smoke test: the real launcher passes, a broken previous wrapper in the chain fails', { skip }, async () => {
  const { smokeTest } = await import('../src/vscode-setup.js');
  const { dir, exe } = freshExe();
  assert.equal(smokeTest(exe).ok, true);
  fs.writeFileSync(path.join(dir, 'claude-wrapper.next'), path.join(dir, 'missing-wrapper.exe'));
  assert.equal(smokeTest(exe).ok, false);
});
