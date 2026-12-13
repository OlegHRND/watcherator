import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { tick } from '../src/tick.js';
import { paths } from '../src/paths.js';
import { writeJson, appendJsonl, readJsonl } from '../src/jsonfile.js';

const jwt = (payload) => ['e30', Buffer.from(JSON.stringify(payload)).toString('base64url'), 'sig'].join('.');

function fakeHome(now) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wtr-'));
  const p = paths({ WATCHERATOR_USER_HOME: home });
  const iso = (ms) => new Date(ms).toISOString();
  const t = (min) => now - 60 * 60000 + min * 60000;

  // Claude: credentials, one session with a duplicated message id, wrapper readings
  fs.mkdirSync(path.join(p.claudeDir, 'projects', 'proj'), { recursive: true });
  writeJson(path.join(p.claudeDir, '.credentials.json'), { claudeAiOauth: { rateLimitTier: 'default_claude_max_5x' } });
  const msg = (id, min, out) => JSON.stringify({ type: 'assistant', timestamp: iso(t(min)), message: { id, model: 'claude-opus-5-5', usage: { input_tokens: 5, output_tokens: out, cache_creation_input_tokens: 0, cache_read_input_tokens: 1000 } } });
  fs.writeFileSync(path.join(p.claudeDir, 'projects', 'proj', 's.jsonl'), [msg('a', 12, 3000), msg('a', 12, 3000), msg('b', 25, 500)].join('\n') + '\n');
  for (const [min, pct] of [[0, 7], [10, 8], [30, 9]]) appendJsonl(p.claudePct, { ts: t(min), window: '5h', pct, resetsAt: 7000 });

  // Codex: credentials and one session crossing 2 -> 3 -> 4 in the 5h window
  fs.mkdirSync(path.join(p.codexDir, 'sessions', '2026', '12', '11'), { recursive: true });
  writeJson(path.join(p.codexDir, 'auth.json'), { tokens: { id_token: jwt({ 'https://api.openai.com/auth': { chatgpt_plan_type: 'plus' } }) } });
  const ev = (min, out, pct) => JSON.stringify({ timestamp: iso(t(min)), type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: { input_tokens: out * 10, cached_input_tokens: out * 5, output_tokens: out } }, rate_limits: { limit_id: 'codex', primary: { used_percent: pct, window_minutes: 300, resets_at: 8000 }, secondary: { used_percent: 0, window_minutes: 10080, resets_at: 9000 } } } });
  fs.writeFileSync(path.join(p.codexDir, 'sessions', '2026', '12', '11', 'rollout-x.jsonl'), [
    JSON.stringify({ timestamp: iso(t(0)), type: 'turn_context', payload: { model: 'gpt-6.1-sol' } }),
    ev(1, 100, 2), ev(5, 200, 3), ev(20, 2000, 3), ev(30, 3000, 3), ev(40, 4000, 4),
  ].join('\n') + '\n');

  writeJson(p.config, { installId: '11111111-2222-4333-8444-555555555555', endpoint: 'https://x.test' });
  return p;
}

test('tick builds samples for both tools, queues and sends them, and never resends', async () => {
  const now = Date.now();
  const p = fakeHome(now);
  const posted = [];
  const fetchImpl = async (_url, init) => {
    posted.push(...JSON.parse(init.body).samples);
    return { ok: true, status: 200 };
  };
  const first = await tick({ p, now, fetchImpl });
  assert.equal(first.queued, 2);
  assert.equal(first.sent, 2);

  const claude = posted.find((s) => s.tool === 'claude');
  assert.equal(claude.plan_key, 'claude/max_5x');
  assert.equal(claude.window, '5h');
  assert.deepEqual([claude.pct_from, claude.pct_to], [8, 9]);
  assert.deepEqual(claude.tokens, { 'claude-opus-5-5': { input: 10, output: 3500, cache_write: 0, cache_read: 2000 } });
  assert.equal(claude.install_id, '11111111-2222-4333-8444-555555555555');

  const codex = posted.find((s) => s.tool === 'codex');
  assert.equal(codex.plan_key, 'codex/plus');
  assert.deepEqual([codex.pct_from, codex.pct_to], [3, 4]);
  assert.deepEqual(codex.tokens, { 'gpt-6.1-sol': { input: 19000, output: 3800, cache_write: 0, cache_read: 19000 } });

  const second = await tick({ p, now: now + 1000, fetchImpl });
  assert.equal(second.queued, 0);
  assert.equal(readJsonl(p.sent).length, 2);
});

test('tick refuses to run before install', async () => {
  const p = paths({ WATCHERATOR_USER_HOME: fs.mkdtempSync(path.join(os.tmpdir(), 'wtr-')) });
  await assert.rejects(tick({ p }), /not installed/);
});

test('codex readings from interleaved sessions are judged in time order', async () => {
  const now = Date.now();
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wtr-'));
  const p = paths({ WATCHERATOR_USER_HOME: home });
  const t = (min) => now - 60 * 60000 + min * 60000;
  const iso = (min) => new Date(t(min)).toISOString();
  writeJson(path.join(p.codexDir, 'auth.json'), { tokens: { id_token: jwt({ 'https://api.openai.com/auth': { chatgpt_plan_type: 'plus' } }) } });
  const dir = path.join(p.codexDir, 'sessions', '2026', '12', '11');
  fs.mkdirSync(dir, { recursive: true });
  const ev = (min, out, pct) => JSON.stringify({ timestamp: iso(min), type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: { input_tokens: 0, cached_input_tokens: 0, output_tokens: out } }, rate_limits: { limit_id: 'codex', primary: { used_percent: pct, window_minutes: 300, resets_at: 8000 } } } });
  const ctxLine = JSON.stringify({ timestamp: iso(0), type: 'turn_context', payload: { model: 'gpt-6.1-sol' } });
  // A: 2% -> 3% (min 5), 4% at min 30. B: 4% at min 10 (the real 3 -> 4 crossing).
  fs.writeFileSync(path.join(dir, 'rollout-a.jsonl'), [ctxLine, ev(1, 10, 2), ev(5, 20, 3), ev(30, 30, 4)].join('\n') + '\n');
  fs.writeFileSync(path.join(dir, 'rollout-b.jsonl'), [ctxLine, ev(10, 6000, 4)].join('\n') + '\n');
  writeJson(p.config, { installId: '11111111-2222-4333-8444-555555555555', endpoint: 'https://x.test' });
  const posted = [];
  await tick({ p, now, fetchImpl: async (_u, init) => { posted.push(...JSON.parse(init.body).samples); return { ok: true, status: 200 }; } });
  const s = posted.find((x) => x.window === '5h' && x.pct_from === 3);
  assert.ok(s, 'the 3 -> 4 sample exists');
  assert.equal(s.ended_at, t(10));
});

test('a fresh lock makes tick skip and stays untouched; a stale lock is replaced', async () => {
  const now = Date.now();
  const p = fakeHome(now);
  fs.writeFileSync(p.lock, '99999');
  assert.deepEqual(await tick({ p, now, fetchImpl: async () => ({ ok: true, status: 200 }) }), { skipped: true, queued: 0, sent: 0 });
  assert.equal(fs.readFileSync(p.lock, 'utf8'), '99999');
  const old = new Date(Date.now() - 11 * 60000);
  fs.utimesSync(p.lock, old, old);
  const r = await tick({ p, now, fetchImpl: async () => ({ ok: true, status: 200 }) });
  assert.equal(r.skipped, undefined);
  assert.ok(!fs.existsSync(p.lock));
});

test('tick forgets files that are gone, keeps the Claude percentage file, stores compact state and lastTickAt', async () => {
  const now = Date.now();
  const p = fakeHome(now);
  const f = (await import('../src/jsonfile.js')).readJson;
  const fetchImpl = async () => ({ ok: true, status: 200 });
  await tick({ p, now, fetchImpl });
  let state = f(p.state, null);
  assert.equal(state.lastTickAt, now);
  assert.ok(!fs.readFileSync(p.state, 'utf8').includes('\n  '));
  assert.ok(state.files[p.claudePct]);
  const session = Object.keys(state.files).find((k) => k.endsWith('s.jsonl'));
  assert.ok(session);
  fs.rmSync(session);
  await tick({ p, now: now + 1000, fetchImpl });
  state = f(p.state, null);
  assert.ok(!state.files[session]);
  assert.ok(state.files[p.claudePct]);
});

test('the same Claude message id in two files is counted once', async () => {
  const now = Date.now();
  const p = fakeHome(now);
  const dir = path.join(p.claudeDir, 'projects', 'proj');
  fs.copyFileSync(path.join(dir, 's.jsonl'), path.join(dir, 's2.jsonl'));
  const posted = [];
  await tick({ p, now, fetchImpl: async (_u, init) => { posted.push(...JSON.parse(init.body).samples); return { ok: true, status: 200 }; } });
  const claude = posted.find((s) => s.tool === 'claude');
  assert.equal(claude.tokens['claude-opus-5-5'].output, 3500);
});

test('tick skips a tool whose plan is not supported yet', async () => {
  const now = Date.now();
  const p = fakeHome(now);
  writeJson(path.join(p.codexDir, 'auth.json'), { tokens: { id_token: jwt({ 'https://api.openai.com/auth': { chatgpt_plan_type: 'go' } }) } });
  const posted = [];
  await tick({ p, now, fetchImpl: async (_u, init) => { posted.push(...JSON.parse(init.body).samples); return { ok: true, status: 200 }; } });
  assert.deepEqual(posted.map((s) => s.tool), ['claude']);
});

test('a tick that does not detect Codex keeps its file offsets, so tokens are not counted twice', async () => {
  const now = Date.now();
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wtr-'));
  const p = paths({ WATCHERATOR_USER_HOME: home });
  const t = (min) => now - 60 * 60000 + min * 60000;
  const iso = (min) => new Date(t(min)).toISOString();
  const auth = path.join(p.codexDir, 'auth.json');
  writeJson(auth, { tokens: { id_token: jwt({ 'https://api.openai.com/auth': { chatgpt_plan_type: 'plus' } }) } });
  const dir = path.join(p.codexDir, 'sessions', '2026', '12', '11');
  fs.mkdirSync(dir, { recursive: true });
  const ev = (min, out, pct) => JSON.stringify({ timestamp: iso(min), type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: { input_tokens: 0, cached_input_tokens: 0, output_tokens: out } }, rate_limits: { limit_id: 'codex', primary: { used_percent: pct, window_minutes: 300, resets_at: 8000 } } } });
  const file = path.join(dir, 'rollout-a.jsonl');
  fs.writeFileSync(file, [JSON.stringify({ timestamp: iso(0), type: 'turn_context', payload: { model: 'gpt-6.1-sol' } }), ev(1, 100, 2), ev(5, 200, 3), ev(20, 2000, 3), ev(30, 3000, 3)].join('\n') + '\n');
  writeJson(p.config, { installId: '11111111-2222-4333-8444-555555555555', endpoint: 'https://x.test' });
  const posted = [];
  const fetchImpl = async (_u, init) => { posted.push(...JSON.parse(init.body).samples); return { ok: true, status: 200 }; };
  await tick({ p, now, fetchImpl });
  const saved = fs.readFileSync(auth);
  fs.rmSync(auth);
  await tick({ p, now: now + 1000, fetchImpl });
  fs.writeFileSync(auth, saved);
  fs.appendFileSync(file, ev(40, 4000, 4) + '\n');
  await tick({ p, now: now + 2000, fetchImpl });
  assert.equal(posted.length, 1);
  assert.equal(posted[0].tokens['gpt-6.1-sol'].output, 3800);
});

test('events of a model that does not fit the tool never leave the PC and do not count', async () => {
  const now = Date.now();
  const p = fakeHome(now);
  const iso = (min) => new Date(now - 60 * 60000 + min * 60000).toISOString();
  const odd = JSON.stringify({ type: 'assistant', timestamp: iso(20), message: { id: 'odd', model: 'secret-internal-model', usage: { input_tokens: 7, output_tokens: 9000, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } } });
  fs.appendFileSync(path.join(p.claudeDir, 'projects', 'proj', 's.jsonl'), odd + '\n');
  const posted = [];
  await tick({ p, now, fetchImpl: async (_u, init) => { posted.push(...JSON.parse(init.body).samples); return { ok: true, status: 200 }; } });
  const claude = posted.find((s) => s.tool === 'claude');
  assert.deepEqual(Object.keys(claude.tokens), ['claude-opus-5-5']);
  assert.equal(claude.tokens['claude-opus-5-5'].output, 3500);
  assert.ok(!fs.readFileSync(p.sent, 'utf8').includes('secret-internal-model'));
});

test('a step whose tokens are all from an unknown model is not sent', async () => {
  const now = Date.now();
  const p = fakeHome(now);
  const file = path.join(p.claudeDir, 'projects', 'proj', 's.jsonl');
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replaceAll('claude-opus-5-5', 'mystery'));
  const posted = [];
  await tick({ p, now, fetchImpl: async (_u, init) => { posted.push(...JSON.parse(init.body).samples); return { ok: true, status: 200 }; } });
  assert.deepEqual(posted.map((s) => s.tool), ['codex']);
});

function vscodeHome(now) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wtr-'));
  const p = paths({ WATCHERATOR_USER_HOME: home });
  const t = (min) => now - 60 * 60000 + min * 60000;
  fs.mkdirSync(path.join(p.claudeDir, 'projects', 'proj'), { recursive: true });
  writeJson(path.join(p.claudeDir, '.credentials.json'), { claudeAiOauth: { rateLimitTier: 'default_claude_max_5x' } });
  const msg = (id, min, out) => JSON.stringify({ type: 'assistant', timestamp: new Date(t(min)).toISOString(), message: { id, model: 'claude-opus-5-5', usage: { input_tokens: 5, output_tokens: out, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } } });
  fs.writeFileSync(path.join(p.claudeDir, 'projects', 'proj', 's.jsonl'), [msg('a', 5, 100), msg('b', 15, 4000)].join('\n') + '\n');
  writeJson(p.config, { installId: '11111111-2222-4333-8444-555555555555', endpoint: 'https://x.test' });
  return { p, t };
}
const rateEvent = (ts, five, seven = 0.03) => JSON.stringify({ ts, event: { type: 'rate_limit_event', rate_limit_info: { unifiedWindows: { five_hour: { utilization: five, resetsAt: 1796994600 }, seven_day: { utilization: seven, resetsAt: 1797112800 } } }, uuid: 'u' } });

test('VS Code launcher events (18% -> 19% -> 20%) produce a Claude sample', async () => {
  const now = Date.now();
  const { p, t } = vscodeHome(now);
  fs.mkdirSync(p.root, { recursive: true });
  // a stale lower value from another chat between the two crossings is ignored
  fs.writeFileSync(p.claudeEvents, [rateEvent(t(0), 0.18), rateEvent(t(10), 0.19), rateEvent(t(12), 0.18), rateEvent(t(11), 0.19), rateEvent(t(30), 0.2)].join('\n') + '\n');
  const posted = [];
  await tick({ p, now, fetchImpl: async (_u, init) => { posted.push(...JSON.parse(init.body).samples); return { ok: true, status: 200 }; } });
  assert.equal(posted.length, 1);
  assert.deepEqual([posted[0].tool, posted[0].window, posted[0].pct_from, posted[0].pct_to], ['claude', '5h', 19, 20]);
  assert.equal(posted[0].tokens['claude-opus-5-5'].output, 4000);
  assert.equal(posted[0].ended_at, t(30));
});

test('claude-events.jsonl is rotated once fully read and over the limit', async () => {
  const now = Date.now();
  const { p, t } = vscodeHome(now);
  fs.mkdirSync(p.root, { recursive: true });
  fs.writeFileSync(p.claudeEventsOld, 'older\n');
  fs.writeFileSync(p.claudeEvents, [rateEvent(t(0), 0.18), rateEvent(t(10), 0.19)].join('\n') + '\n');
  const fetchImpl = async () => ({ ok: true, status: 200 });
  await tick({ p, now, fetchImpl, rotateBytes: 100 });
  assert.ok(!fs.existsSync(p.claudeEvents));
  assert.ok(fs.readFileSync(p.claudeEventsOld, 'utf8').includes('"utilization":0.19'));
  const state = JSON.parse(fs.readFileSync(p.state, 'utf8'));
  assert.equal(state.files[p.claudeEvents].offset, 0);
  // a launcher recreates the file; the next tick reads it from the start and makes the 19 -> 20 sample
  fs.writeFileSync(p.claudeEvents, rateEvent(t(30), 0.2) + '\n');
  const posted = [];
  await tick({ p, now: now + 1000, fetchImpl: async (_u, init) => { posted.push(...JSON.parse(init.body).samples); return { ok: true, status: 200 }; } });
  assert.deepEqual(posted.map((s) => [s.pct_from, s.pct_to]), [[19, 20]]);
  // under the limit: kept
  assert.ok(fs.existsSync(p.claudeEvents));
});

test('tick turns VS Code capture off and restores the setting when the launcher can no longer run', async () => {
  const { parseJsonc } = await import('../src/vscode.js');
  const { readJson } = await import('../src/jsonfile.js');
  const p = paths({ WATCHERATOR_USER_HOME: fs.mkdtempSync(path.join(os.tmpdir(), 'wtr-')), WATCHERATOR_VSCODE_SETTINGS: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'wtr-')), 'settings.json') });
  const mine = 'D:\\tools\\my-wrapper.exe';
  fs.mkdirSync(p.root, { recursive: true });
  // a launcher that security software emptied: not a program any more
  fs.writeFileSync(p.wrapperExe, 'quarantined');
  fs.writeFileSync(p.wrapperNext, mine);
  fs.writeFileSync(p.vscodeSettings, JSON.stringify({ 'claudeCode.claudeProcessWrapper': p.wrapperExe, a: 1 }));
  writeJson(p.config, { installId: 'x', endpoint: 'https://x.test', vscodeWrapper: p.wrapperExe, originalVsCodeWrapper: mine });
  await tick({ p, fetchImpl: async () => ({ ok: true, status: 200 }) });
  assert.deepEqual(parseJsonc(fs.readFileSync(p.vscodeSettings, 'utf8')), { 'claudeCode.claudeProcessWrapper': mine, a: 1 });
  const config = readJson(p.config, null);
  assert.equal(config.vscodeWrapper, undefined);
  assert.equal(typeof config.vscodeAutoOff?.at, 'number');
  assert.match(fs.readFileSync(p.log, 'utf8'), /VS Code capture turned off: the launcher could not run on this PC/);
  assert.ok(!fs.existsSync(p.wrapperExe));
});

test('tick keeps VS Code capture on while the launcher runs', async () => {
  const p = paths({ WATCHERATOR_USER_HOME: fs.mkdtempSync(path.join(os.tmpdir(), 'wtr-')), WATCHERATOR_VSCODE_SETTINGS: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'wtr-')), 'settings.json') });
  fs.mkdirSync(p.root, { recursive: true });
  fs.writeFileSync(p.vscodeSettings, JSON.stringify({ 'claudeCode.claudeProcessWrapper': p.wrapperExe }));
  writeJson(p.config, { installId: 'x', endpoint: 'https://x.test', vscodeWrapper: p.wrapperExe, originalVsCodeWrapper: null });
  const calls = [];
  await tick({ p, fetchImpl: async () => ({ ok: true, status: 200 }), smoke: (file) => (calls.push(file), { ok: true }) });
  assert.deepEqual(calls, [p.wrapperExe]);
  assert.equal(JSON.parse(fs.readFileSync(p.config, 'utf8')).vscodeWrapper, p.wrapperExe);
  assert.equal(JSON.parse(fs.readFileSync(p.vscodeSettings, 'utf8'))['claudeCode.claudeProcessWrapper'], p.wrapperExe);
});

test('tick drops a sample far below the install\'s own usual and logs it', async () => {
  const now = Date.now();
  const p = fakeHome(now);
  // five earlier Claude 5h samples of ~10x the weight of the fixture's step
  writeJson(p.state, { files: {}, lastEnded: {}, data: {}, history: { 'claude/max_5x:5h:claude-opus-5-5': [40000, 40000, 40000, 40000, 40000] } });
  const posted = [];
  await tick({ p, now, fetchImpl: async (_u, init) => { posted.push(...JSON.parse(init.body).samples); return { ok: true, status: 200 }; } });
  assert.equal(posted.filter((s) => s.tool === 'claude').length, 0);
  assert.ok(posted.some((s) => s.tool === 'codex'), 'other tools are not affected');
  assert.match(fs.readFileSync(p.log, 'utf8'), /claude:5h: 1 sample\(s\) dropped/);
});
