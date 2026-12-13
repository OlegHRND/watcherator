import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { main, HELP } from '../src/cli.js';
import { DISCLOSURE, HINT } from '../src/vscode-setup.js';
import { install } from '../src/install.js';
import { paths } from '../src/paths.js';
import { readJson, writeJson } from '../src/jsonfile.js';

// main with install and tick replaced (the real install would register a scheduled task)
async function runCli(args, { isTTY = false, answer, vscode = null } = {}) {
  const lines = [];
  const calls = [];
  const asked = [];
  const p = paths({ WATCHERATOR_USER_HOME: fs.mkdtempSync(path.join(os.tmpdir(), 'wtr-')) });
  await main(args, {
    p,
    out: (l) => lines.push(l),
    isTTY,
    ask: async (q) => (asked.push(q), answer),
    installImpl: (opts) => (calls.push(opts), { tools: [], vscode }),
    tickImpl: async () => ({ queued: 0, sent: 0 }),
  });
  return { lines, calls, asked, out: lines.join('\n') };
}

test('the side-effects text says what changes and how to turn it off', () => {
  assert.equal(DISCLOSURE, `Turning this on changes how the Claude extension behaves while it is on:
- new chats start in 'default' permission mode (your configured default mode is ignored)
- Claude can't read your VS Code terminal output
- you can't delete old chat sessions
- closing VS Code ends chats abruptly
These are the extension's own rules for any process wrapper. Turn it off any time with: npx github:OlegHRND/watcherator vscode off`);
  assert.ok(HELP.includes('install --vscode'));
  assert.ok(HELP.includes('vscode off'));
  assert.ok(HELP.includes(DISCLOSURE));
});

test('plain install never turns VS Code capture on', async () => {
  const r = await runCli(['install'], { vscode: HINT });
  assert.equal(r.calls[0].enableVsCode, false);
  assert.ok(!r.out.includes('Turning this on'));
  assert.ok(r.lines.includes("Claude in VS Code: run 'npx github:OlegHRND/watcherator install --vscode' to also measure it (see the side effects first)"));
});

test('install --vscode without a terminal and without --yes shows the side effects and does not turn it on', async () => {
  const r = await runCli(['install', '--vscode']);
  assert.ok(r.out.includes(DISCLOSURE));
  assert.deepEqual(r.asked, []);
  assert.equal(r.calls[0].enableVsCode, false);
  assert.match(r.out, /npx github:OlegHRND\/watcherator install --vscode --yes/);
});

test('install --vscode --yes turns it on after showing the side effects', async () => {
  const r = await runCli(['install', '--vscode', '--yes']);
  assert.ok(r.out.includes(DISCLOSURE));
  assert.equal(r.calls[0].enableVsCode, true);
});

test('install --vscode in a terminal asks; only "yes" turns it on', async () => {
  let r = await runCli(['install', '--vscode'], { isTTY: true, answer: 'yes' });
  assert.equal(r.asked.length, 1);
  assert.equal(r.calls[0].enableVsCode, true);
  r = await runCli(['install', '--vscode'], { isTTY: true, answer: 'no' });
  assert.equal(r.calls[0].enableVsCode, false);
  assert.match(r.out, /not turned on/i);
});

test('vscode off restores the setting and marks capture off; show reports it', async () => {
  const h = fs.mkdtempSync(path.join(os.tmpdir(), 'wtr-'));
  const p = paths({ WATCHERATOR_USER_HOME: h, WATCHERATOR_VSCODE_SETTINGS: path.join(h, 'Code', 'settings.json'), WATCHERATOR_VSCODE_EXT_DIR: path.join(h, 'ext') });
  fs.mkdirSync(path.join(p.claudeDir, 'projects'), { recursive: true });
  writeJson(path.join(p.claudeDir, '.credentials.json'), { claudeAiOauth: { subscriptionType: 'pro' } });
  fs.mkdirSync(path.join(p.vscodeExtDir, 'anthropic.claude-code-2.1.341-win32-x64'), { recursive: true });
  fs.mkdirSync(path.dirname(p.vscodeSettings), { recursive: true });
  fs.writeFileSync(p.vscodeSettings, '{"a": 1}');
  const fakeCompile = (out) => fs.writeFileSync(out, 'fake exe');
  install({ p, platform: 'win32', run: () => {}, enableVsCode: true, vscode: { csc: 'csc.exe', compile: fakeCompile, smoke: () => ({ ok: true }) } });
  const lines = [];
  const out = (l) => lines.push(l);
  await main(['show'], { p, out });
  assert.ok(lines.includes('VS Code capture: on'));
  lines.length = 0;
  await main(['vscode', 'off'], { p, out });
  assert.ok(lines.includes('VS Code capture is off.'));
  assert.equal(fs.readFileSync(p.vscodeSettings, 'utf8'), '{"a": 1}');
  assert.ok(!fs.existsSync(p.wrapperExe));
  assert.equal(readJson(p.config, null).vscodeWrapper, undefined);
  lines.length = 0;
  await main(['show'], { p, out });
  assert.ok(lines.includes('VS Code capture: off'));
});
