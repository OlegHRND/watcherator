# Watcherator Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A collector anyone can install that measures how many tokens 1% of their Claude Code / Codex subscription limit buys, plus a free public Cloudflare site that pools everyone's anonymous samples and shouts when the limits change.

**Architecture:** Two independent packages in one repo. `collector/` is a dependency-free Node CLI (published to npm as `watcherator`). It reads local logs every 5 minutes, turns "usage % went from N to N+1" into samples, and POSTs them in batches. `server/` is one Cloudflare Worker with a D1 database. It stores samples, runs an hourly cron for medians and alerts, and serves the HTML page, JSON and RSS. All maths lives in pure modules tested with `node:test`. The Worker and DB glue is checked with `wrangler dev`.

**Tech Stack:** Node.js 20+ (ESM, no runtime dependencies), `node:test`, Cloudflare Workers + D1 + Cron Triggers, Wrangler.

**Spec:** `docs/superpowers/specs/2026-12-10-watcherator-design.md`

---

## Facts verified on a real machine (2026-12-11)

- **Claude Code logs**: `~/.claude/projects/**/*.jsonl` (also `<session>/subagents/*.jsonl`). Assistant lines:
  `{"type":"assistant","timestamp":"2026-12-10T17:30:07.811Z","message":{"id":"msg_…","model":"claude-opus-5-5","usage":{"input_tokens":2,"cache_creation_input_tokens":27707,"cache_read_input_tokens":26209,"output_tokens":88,…}}}`.
  **The same `message.id` appears on several lines** (one per content block): de-duplicate by id.
- **Claude status line stdin JSON** (Claude Code 2.1.319) contains
  `rate_limits.five_hour.{used_percentage,resets_at}` and `rate_limits.seven_day.{used_percentage,resets_at}`
  (`resets_at` = Unix seconds). Only present for subscribers.
- **Claude plan**: `~/.claude/.credentials.json` contains `"subscriptionType":"team"`, `"rateLimitTier":"default_claude_max_5x"`.
  On macOS the credentials live in the Keychain (service `Claude Code-credentials`) instead.
- **Codex logs**: `~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl`.
  - `{"type":"turn_context","payload":{"model":"gpt-6.1-sol",…}}` gives the current model.
  - `{"type":"event_msg","payload":{"type":"token_count","info":{"total_token_usage":{"input_tokens":20362,"cached_input_tokens":7168,"cache_write_input_tokens":0,"output_tokens":197,…},"last_token_usage":{…}},"rate_limits":{"limit_id":"codex","primary":{"used_percent":0,"window_minutes":300,"resets_at":1791848962},"secondary":{"used_percent":0,"window_minutes":10080,"resets_at":1792435762}}}}`
  - `input_tokens` **includes** `cached_input_tokens`. Tokens are taken as deltas of `total_token_usage`.
- **Codex plan**: `~/.codex/auth.json` → `tokens.id_token` (JWT) → claim `https://api.openai.com/auth`.`chatgpt_plan_type` (e.g. `team`).
- npm name `watcherator` is free. Node 22 and npm 10 are installed. `gh` is not installed.

## How a sample is defined (read before Task 6)

For one tool and one window, a **crossing** is the first reading at integer level `L = floor(pct)` after a reading at
level `L-1` in the same window (same `resets_at` ± 300 s). A **sample** is the token sum of all events with
`crossing(L).ts < ts <= crossing(L+1).ts`. Both crossings must be clean: no jump of 2+, no reset, and no level going
down in between. Samples with fewer than 1,000 output tokens are dropped, because that % was probably used on
another device.

## Weight score (server only, for trends and alerts)

`weighted = output + 0.2·input + 0.25·cache_write + 0.02·cache_read` (Anthropic price ratios). The page shows the full
split. The weight score gives each series one number to chart and compare. Alerts use only samples where one model
has ≥ 90% of the weight, so each series is tool + plan + window + model.

## File structure

```
.gitignore
README.md
collector/
  package.json
  bin/watcherator.js          CLI entry (#!/usr/bin/env node)
  src/constants.js            VERSION, DEFAULT_ENDPOINT, KEEP_MS
  src/paths.js                every file location (overridable by env for tests)
  src/jsonfile.js             read/write JSON and JSONL, append log line
  src/detect.js               which tools are installed + plan keys
  src/tail.js                 incremental reading of growing .jsonl files
  src/claude-reader.js        Claude log line -> token event; pct line -> reading
  src/codex-reader.js         Codex log line -> token event + readings
  src/store.js                merge/de-dup events, prune old data, reading de-dup
  src/sampler.js              readings + events -> samples (pure)
  src/sender.js               queue -> POST /api/samples in batches
  src/tick.js                 one collection pass (ingest, sample, queue, send)
  src/statusline.js           Claude status line wrapper
  src/schedule.js             start-every-5-min task per OS
  src/install.js              install + uninstall
  src/show.js                 print what was sent
  src/cli.js                  argument dispatch
  test/*.test.js
server/
  package.json
  wrangler.toml
  schema.sql
  src/stats.js                median
  src/weights.js              weight score
  src/validate.js             incoming batch validation
  src/aggregate.js            dominant model, daily medians
  src/alerts.js               change detection
  src/summary.js              daily rows -> page/JSON model
  src/page.js                 HTML page, About page, RSS
  src/db.js                   D1 queries, recompute
  src/index.js                Worker fetch + scheduled
  scripts/seed.mjs            writes seed.sql with synthetic data for local checks
  test/*.test.js
```

---

## Part A — Collector

### Task 1: Repo skeleton

**Files:**
- Create: `.gitignore`, `collector/package.json`, `collector/src/constants.js`, `collector/src/paths.js`

- [ ] **Step 1: Create `.gitignore`**

```
node_modules/
.wrangler/
server/.dev.vars
server/seed.sql
*.log
```

- [ ] **Step 2: Create `collector/package.json`**

```json
{
  "name": "watcherator",
  "version": "0.1.0",
  "description": "Measures how many tokens 1% of your AI subscription limit buys and reports it anonymously to the community.",
  "type": "module",
  "bin": { "watcherator": "bin/watcherator.js" },
  "files": ["bin", "src"],
  "engines": { "node": ">=20" },
  "scripts": { "test": "node --test" },
  "license": "MIT"
}
```

- [ ] **Step 3: Create `collector/src/constants.js`**

```js
export const VERSION = '0.1.0';
// Replaced with the real workers.dev URL in Task 22.
export const DEFAULT_ENDPOINT = 'http://127.0.0.1:8787';
export const KEEP_MS = 8 * 24 * 60 * 60 * 1000;
export const MIN_OUTPUT_TOKENS = 1000;
export const RESET_TOLERANCE_S = 300;
```

- [ ] **Step 4: Create `collector/src/paths.js`**

```js
import os from 'node:os';
import path from 'node:path';

export function paths(env = process.env) {
  const home = env.WATCHERATOR_USER_HOME || os.homedir();
  const root = env.WATCHERATOR_HOME || path.join(home, '.watcherator');
  return {
    home,
    root,
    claudeDir: env.WATCHERATOR_CLAUDE_DIR || path.join(home, '.claude'),
    codexDir: env.CODEX_HOME || path.join(home, '.codex'),
    config: path.join(root, 'config.json'),
    state: path.join(root, 'state.json'),
    claudePct: path.join(root, 'claude-pct.jsonl'),
    claudePctLast: path.join(root, 'claude-pct-last.json'),
    queue: path.join(root, 'queue.jsonl'),
    sent: path.join(root, 'sent.jsonl'),
    log: path.join(root, 'watcherator.log'),
    lock: path.join(root, 'tick.lock'),
    app: path.join(root, 'app'),
  };
}
```

- [ ] **Step 5: Commit**

```bash
git add .gitignore collector
git commit -m "chore: collector package skeleton"
```

### Task 2: JSON file helpers

**Files:**
- Create: `collector/src/jsonfile.js`
- Test: `collector/test/jsonfile.test.js`

- [ ] **Step 1: Write the failing test**

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readJson, writeJson, appendJsonl, readJsonl, writeJsonl } from '../src/jsonfile.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'wtr-'));

test('readJson returns fallback for missing or broken files', () => {
  const d = tmp();
  assert.deepEqual(readJson(path.join(d, 'nope.json'), { a: 1 }), { a: 1 });
  fs.writeFileSync(path.join(d, 'bad.json'), '{oops');
  assert.equal(readJson(path.join(d, 'bad.json'), null), null);
});

test('readJson strips a UTF-8 BOM', () => {
  const d = tmp();
  fs.writeFileSync(path.join(d, 'bom.json'), '\uFEFF{"x":2}');
  assert.deepEqual(readJson(path.join(d, 'bom.json'), null), { x: 2 });
});

test('writeJson creates folders and round-trips', () => {
  const f = path.join(tmp(), 'a', 'b.json');
  writeJson(f, { y: [1, 2] });
  assert.deepEqual(readJson(f, null), { y: [1, 2] });
});

test('jsonl append, read (skipping broken lines), rewrite', () => {
  const f = path.join(tmp(), 'q.jsonl');
  appendJsonl(f, { n: 1 });
  fs.appendFileSync(f, 'garbage\n');
  appendJsonl(f, { n: 2 });
  assert.deepEqual(readJsonl(f), [{ n: 1 }, { n: 2 }]);
  writeJsonl(f, [{ n: 3 }]);
  assert.deepEqual(readJsonl(f), [{ n: 3 }]);
  assert.deepEqual(readJsonl(path.join(tmp(), 'missing.jsonl')), []);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd collector && node --test test/jsonfile.test.js`
Expected: FAIL, `Cannot find module '../src/jsonfile.js'`

- [ ] **Step 3: Write the implementation**

```js
import fs from 'node:fs';
import path from 'node:path';

export function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return fallback;
  }
}

export function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n');
  fs.renameSync(tmp, file);
}

export function appendJsonl(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, JSON.stringify(value) + '\n');
}

export function readJsonl(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return [];
  }
  return text.split('\n').filter(Boolean).flatMap((line) => {
    try {
      return [JSON.parse(line)];
    } catch {
      return [];
    }
  });
}

export function writeJsonl(file, values) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, values.map((v) => JSON.stringify(v) + '\n').join(''));
}

export function logLine(p, message) {
  try {
    fs.mkdirSync(p.root, { recursive: true });
    const stat = fs.existsSync(p.log) ? fs.statSync(p.log) : null;
    if (stat && stat.size > 1_000_000) {
      const text = fs.readFileSync(p.log, 'utf8');
      fs.writeFileSync(p.log, text.slice(text.length / 2));
    }
    fs.appendFileSync(p.log, `${new Date().toISOString()} ${message}\n`);
  } catch {
    // logging must never break anything
  }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd collector && node --test test/jsonfile.test.js`
Expected: PASS (4 tests)

- [ ] **Step 5: Commit**

```bash
git add collector/src/jsonfile.js collector/test/jsonfile.test.js
git commit -m "feat(collector): JSON and JSONL file helpers"
```

### Task 3: Tool and plan detection

**Files:**
- Create: `collector/src/detect.js`
- Test: `collector/test/detect.test.js`

- [ ] **Step 1: Write the failing test**

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { claudePlanKey, codexPlanKey, detectTools } from '../src/detect.js';
import { paths } from '../src/paths.js';

const jwt = (payload) =>
  ['e30', Buffer.from(JSON.stringify(payload)).toString('base64url'), 'sig'].join('.');

test('claudePlanKey prefers the rate limit tier', () => {
  const creds = { claudeAiOauth: { accessToken: 'SECRET', subscriptionType: 'team', rateLimitTier: 'default_claude_max_5x' } };
  assert.equal(claudePlanKey(creds), 'claude/max_5x');
});

test('claudePlanKey falls back to subscription type, null when unknown', () => {
  assert.equal(claudePlanKey({ claudeAiOauth: { subscriptionType: 'Pro' } }), 'claude/pro');
  assert.equal(claudePlanKey({}), null);
  assert.equal(claudePlanKey(null), null);
});

test('codexPlanKey reads chatgpt_plan_type from the id token', () => {
  const auth = { tokens: { id_token: jwt({ 'https://api.openai.com/auth': { chatgpt_plan_type: 'plus' } }) } };
  assert.equal(codexPlanKey(auth), 'codex/plus');
  assert.equal(codexPlanKey({ tokens: { id_token: 'not-a-jwt' } }), null);
});

test('detectTools finds both tools from their folders', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wtr-'));
  const p = paths({ WATCHERATOR_USER_HOME: home });
  fs.mkdirSync(path.join(p.claudeDir, 'projects'), { recursive: true });
  fs.writeFileSync(path.join(p.claudeDir, '.credentials.json'), JSON.stringify({ claudeAiOauth: { rateLimitTier: 'default_claude_max_20x' } }));
  fs.mkdirSync(path.join(p.codexDir, 'sessions'), { recursive: true });
  fs.writeFileSync(path.join(p.codexDir, 'auth.json'), JSON.stringify({ tokens: { id_token: jwt({ 'https://api.openai.com/auth': { chatgpt_plan_type: 'pro' } }) } }));
  assert.deepEqual(detectTools(p, { platform: 'linux' }), [
    { tool: 'claude', planKey: 'claude/max_20x' },
    { tool: 'codex', planKey: 'codex/pro' },
  ]);
});

test('detectTools returns nothing on an empty machine', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wtr-'));
  assert.deepEqual(detectTools(paths({ WATCHERATOR_USER_HOME: home }), { platform: 'linux' }), []);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd collector && node --test test/detect.test.js`
Expected: FAIL, module not found

- [ ] **Step 3: Write the implementation**

```js
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { readJson } from './jsonfile.js';

function findKey(obj, key) {
  if (!obj || typeof obj !== 'object') return undefined;
  if (Object.hasOwn(obj, key)) return obj[key];
  for (const value of Object.values(obj)) {
    const found = findKey(value, key);
    if (found !== undefined) return found;
  }
  return undefined;
}

const clean = (s) => String(s).toLowerCase().replace(/[^a-z0-9_.-]/g, '_').slice(0, 40);

// Only plan labels are read. Tokens in these objects are never stored or sent.
export function claudePlanKey(creds) {
  const tier = findKey(creds, 'rateLimitTier');
  if (typeof tier === 'string' && tier) return 'claude/' + clean(tier.replace(/^default_claude_/, ''));
  const sub = findKey(creds, 'subscriptionType');
  if (typeof sub === 'string' && sub) return 'claude/' + clean(sub);
  return null;
}

export function decodeJwtPayload(jwt) {
  try {
    return JSON.parse(Buffer.from(String(jwt).split('.')[1], 'base64url').toString('utf8'));
  } catch {
    return null;
  }
}

export function codexPlanKey(auth) {
  const payload = decodeJwtPayload(auth?.tokens?.id_token ?? '');
  const plan = payload?.['https://api.openai.com/auth']?.chatgpt_plan_type;
  return typeof plan === 'string' && plan ? 'codex/' + clean(plan) : null;
}

function readClaudeCreds(p, platform) {
  const fromFile = readJson(path.join(p.claudeDir, '.credentials.json'), null);
  if (fromFile || platform !== 'darwin') return fromFile;
  try {
    const out = execFileSync('security', ['find-generic-password', '-s', 'Claude Code-credentials', '-w'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return JSON.parse(out);
  } catch {
    return null;
  }
}

export function detectTools(p, { platform = process.platform } = {}) {
  const tools = [];
  if (fs.existsSync(path.join(p.claudeDir, 'projects'))) {
    const planKey = claudePlanKey(readClaudeCreds(p, platform));
    if (planKey) tools.push({ tool: 'claude', planKey });
  }
  if (fs.existsSync(path.join(p.codexDir, 'sessions'))) {
    const planKey = codexPlanKey(readJson(path.join(p.codexDir, 'auth.json'), null));
    if (planKey) tools.push({ tool: 'codex', planKey });
  }
  return tools;
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd collector && node --test test/detect.test.js`
Expected: PASS (5 tests)

- [ ] **Step 5: Commit**

```bash
git add collector/src/detect.js collector/test/detect.test.js
git commit -m "feat(collector): detect Claude Code and Codex with plan keys"
```

### Task 4: Incremental file reading

**Files:**
- Create: `collector/src/tail.js`
- Test: `collector/test/tail.test.js`

- [ ] **Step 1: Write the failing test**

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readNewLines, listJsonl } from '../src/tail.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'wtr-'));

test('reads only complete new lines and remembers the offset', () => {
  const f = path.join(tmp(), 'a.jsonl');
  fs.writeFileSync(f, 'one\r\ntwo\nthr');
  let r = readNewLines(f, 0);
  assert.deepEqual(r.lines, ['one', 'two']);
  fs.appendFileSync(f, 'ee\n');
  r = readNewLines(f, r.offset);
  assert.deepEqual(r.lines, ['three']);
  assert.deepEqual(readNewLines(f, r.offset).lines, []);
});

test('starts over when the file shrank, handles missing files', () => {
  const f = path.join(tmp(), 'b.jsonl');
  fs.writeFileSync(f, 'x\n');
  assert.deepEqual(readNewLines(f, 999), { lines: ['x'], offset: 2 });
  assert.deepEqual(readNewLines(path.join(tmp(), 'none'), 5), { lines: [], offset: 0 });
});

test('listJsonl walks sub-folders and skips old files', () => {
  const d = tmp();
  fs.mkdirSync(path.join(d, 's', 'sub'), { recursive: true });
  fs.writeFileSync(path.join(d, 's', 'sub', 'new.jsonl'), '');
  fs.writeFileSync(path.join(d, 'old.jsonl'), '');
  fs.writeFileSync(path.join(d, 'note.txt'), '');
  const old = new Date(Date.now() - 30 * 86400000);
  fs.utimesSync(path.join(d, 'old.jsonl'), old, old);
  const found = listJsonl(d, { since: Date.now() - 86400000 }).map((f) => path.basename(f));
  assert.deepEqual(found, ['new.jsonl']);
  assert.deepEqual(listJsonl(path.join(d, 'missing')), []);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd collector && node --test test/tail.test.js`
Expected: FAIL, module not found

- [ ] **Step 3: Write the implementation**

```js
import fs from 'node:fs';
import path from 'node:path';

export function readNewLines(file, offset = 0) {
  let size;
  try {
    size = fs.statSync(file).size;
  } catch {
    return { lines: [], offset: 0 };
  }
  if (size < offset) offset = 0;
  if (size === offset) return { lines: [], offset };
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(size - offset);
    fs.readSync(fd, buf, 0, buf.length, offset);
    const lastNewline = buf.lastIndexOf(0x0a);
    if (lastNewline === -1) return { lines: [], offset };
    const lines = buf
      .subarray(0, lastNewline)
      .toString('utf8')
      .split('\n')
      .map((l) => l.replace(/\r$/, ''))
      .filter(Boolean);
    return { lines, offset: offset + lastNewline + 1 };
  } finally {
    fs.closeSync(fd);
  }
}

export function listJsonl(dir, { since = 0 } = {}) {
  let names;
  try {
    names = fs.readdirSync(dir, { recursive: true });
  } catch {
    return [];
  }
  return names
    .filter((n) => n.endsWith('.jsonl'))
    .map((n) => path.join(dir, n))
    .filter((f) => {
      try {
        return fs.statSync(f).mtimeMs >= since;
      } catch {
        return false;
      }
    })
    .sort();
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd collector && node --test test/tail.test.js`
Expected: PASS (3 tests)

- [ ] **Step 5: Commit**

```bash
git add collector/src/tail.js collector/test/tail.test.js
git commit -m "feat(collector): incremental JSONL reading"
```

### Task 5: Log readers (Claude + Codex) and event store

**Files:**
- Create: `collector/src/claude-reader.js`, `collector/src/codex-reader.js`, `collector/src/store.js`
- Test: `collector/test/readers.test.js`, `collector/test/store.test.js`

- [ ] **Step 1: Write the failing tests**

`collector/test/readers.test.js`:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseClaudeLine, parseReadingLine } from '../src/claude-reader.js';
import { parseCodexLine } from '../src/codex-reader.js';

const claudeLine = (over = {}) =>
  JSON.stringify({
    type: 'assistant',
    timestamp: '2026-12-10T17:30:07.811Z',
    message: {
      id: 'msg_1',
      model: 'claude-opus-5-5',
      usage: { input_tokens: 2, cache_creation_input_tokens: 27707, cache_read_input_tokens: 26209, output_tokens: 88 },
    },
    ...over,
  });

test('parseClaudeLine turns an assistant line into a token event', () => {
  assert.deepEqual(parseClaudeLine(claudeLine()), {
    id: 'msg_1', ts: Date.parse('2026-12-10T17:30:07.811Z'), model: 'claude-opus-5-5',
    input: 2, output: 88, cacheWrite: 27707, cacheRead: 26209,
  });
});

test('parseClaudeLine ignores other lines', () => {
  assert.equal(parseClaudeLine(JSON.stringify({ type: 'user' })), null);
  assert.equal(parseClaudeLine('not json'), null);
  assert.equal(parseClaudeLine(claudeLine({ message: { id: 'x', model: '<synthetic>', usage: {} } })), null);
});

test('parseReadingLine accepts wrapper lines only', () => {
  assert.deepEqual(parseReadingLine('{"ts":5,"window":"5h","pct":12.5,"resetsAt":99}'), { ts: 5, window: '5h', pct: 12.5, resetsAt: 99 });
  assert.equal(parseReadingLine('{"ts":5,"window":"1d","pct":1}'), null);
});

const codex = (type, payload, timestamp = '2026-10-12T18:49:30.879Z') => JSON.stringify({ timestamp, type, payload });
const tokenCount = (total, rl = {}) =>
  codex('event_msg', {
    type: 'token_count',
    info: { total_token_usage: total },
    rate_limits: {
      limit_id: 'codex',
      primary: { used_percent: 3, window_minutes: 300, resets_at: 1000 },
      secondary: { used_percent: 1, window_minutes: 10080, resets_at: 2000 },
      ...rl,
    },
  });

test('parseCodexLine tracks model and turns totals into deltas', () => {
  const ctx = {};
  assert.equal(parseCodexLine(codex('turn_context', { model: 'gpt-6.1-sol' }), ctx), null);
  assert.equal(ctx.model, 'gpt-6.1-sol');
  const first = parseCodexLine(tokenCount({ input_tokens: 100, cached_input_tokens: 40, output_tokens: 10 }), ctx);
  assert.deepEqual(first.event, { ts: Date.parse('2026-10-12T18:49:30.879Z'), model: 'gpt-6.1-sol', input: 60, output: 10, cacheWrite: 0, cacheRead: 40 });
  assert.deepEqual(first.readings, [
    { ts: first.event.ts, window: '5h', pct: 3, resetsAt: 1000 },
    { ts: first.event.ts, window: '7d', pct: 1, resetsAt: 2000 },
  ]);
  const second = parseCodexLine(tokenCount({ input_tokens: 150, cached_input_tokens: 80, output_tokens: 15 }), ctx);
  assert.deepEqual([second.event.input, second.event.cacheRead, second.event.output], [10, 40, 5]);
  const same = parseCodexLine(tokenCount({ input_tokens: 150, cached_input_tokens: 80, output_tokens: 15 }), ctx);
  assert.equal(same.event, null);
});

test('parseCodexLine skips readings from other limit ids', () => {
  const r = parseCodexLine(tokenCount({ input_tokens: 1, output_tokens: 1 }, { limit_id: 'other' }), {});
  assert.deepEqual(r.readings, []);
});
```

`collector/test/store.test.js`:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mergeEvents, prune, levelOf, levelChanged } from '../src/store.js';

test('mergeEvents de-duplicates by id keeping the largest numbers', () => {
  const a = [{ id: 'm1', ts: 1, model: 'x', input: 1, output: 5, cacheWrite: 0, cacheRead: 0 }];
  const merged = mergeEvents(a, [
    { id: 'm1', ts: 1, model: 'x', input: 1, output: 9, cacheWrite: 0, cacheRead: 0 },
    { id: 'm2', ts: 2, model: 'x', input: 0, output: 1, cacheWrite: 0, cacheRead: 0 },
    { ts: 3, model: 'y', input: 0, output: 1, cacheWrite: 0, cacheRead: 0 },
  ]);
  assert.equal(merged.length, 3);
  assert.equal(merged[0].output, 9);
});

test('prune drops items older than the keep window', () => {
  assert.deepEqual(prune([{ ts: 1 }, { ts: 100 }], 150, 60), [{ ts: 100 }]);
});

test('levelOf floors the percentage; levelChanged spots level or window changes', () => {
  assert.equal(levelOf(4.999999999999), 5);
  assert.equal(levelOf(4.4), 4);
  assert.equal(levelChanged(null, 4, 1000), true);
  assert.equal(levelChanged({ level: 4, resetsAt: 1000 }, 4, 1100), false);
  assert.equal(levelChanged({ level: 4, resetsAt: 1000 }, 5, 1000), true);
  assert.equal(levelChanged({ level: 4, resetsAt: 1000 }, 4, 9000), true);
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd collector && node --test test/readers.test.js test/store.test.js`
Expected: FAIL, modules not found

- [ ] **Step 3: Write `collector/src/claude-reader.js`**

```js
export function parseClaudeLine(line) {
  let o;
  try {
    o = JSON.parse(line);
  } catch {
    return null;
  }
  if (o?.type !== 'assistant') return null;
  const m = o.message;
  const u = m?.usage;
  const ts = Date.parse(o.timestamp);
  if (!u || !m.id || typeof m.model !== 'string' || m.model.startsWith('<') || !Number.isFinite(ts)) return null;
  return {
    id: m.id,
    ts,
    model: m.model,
    input: u.input_tokens || 0,
    output: u.output_tokens || 0,
    cacheWrite: u.cache_creation_input_tokens || 0,
    cacheRead: u.cache_read_input_tokens || 0,
  };
}

export function parseReadingLine(line) {
  try {
    const r = JSON.parse(line);
    if ((r.window === '5h' || r.window === '7d') && Number.isFinite(r.ts) && typeof r.pct === 'number') {
      return { ts: r.ts, window: r.window, pct: r.pct, resetsAt: r.resetsAt ?? null };
    }
  } catch {
    // skip
  }
  return null;
}
```

- [ ] **Step 4: Write `collector/src/codex-reader.js`**

```js
const WINDOWS = { 300: '5h', 10080: '7d' };
const KEYS = ['input_tokens', 'cached_input_tokens', 'cache_write_input_tokens', 'output_tokens'];

const pick = (u) => Object.fromEntries(KEYS.map((k) => [k, Number(u?.[k]) || 0]));

// ctx is per log file and persisted between runs: { model, total }
export function parseCodexLine(line, ctx) {
  let o;
  try {
    o = JSON.parse(line);
  } catch {
    return null;
  }
  const p = o?.payload;
  if (!p || typeof p !== 'object') return null;
  if (o.type === 'turn_context') {
    if (typeof p.model === 'string') ctx.model = p.model;
    return null;
  }
  if (o.type !== 'event_msg' || p.type !== 'token_count') return null;
  const ts = Date.parse(o.timestamp);
  if (!Number.isFinite(ts)) return null;

  const result = { event: null, readings: [] };
  const totalRaw = p.info?.total_token_usage;
  if (totalRaw) {
    const total = pick(totalRaw);
    const prev = ctx.total ?? pick({});
    let d = Object.fromEntries(KEYS.map((k) => [k, total[k] - prev[k]]));
    if (Object.values(d).some((v) => v < 0)) d = pick(p.info.last_token_usage);
    ctx.total = total;
    if (ctx.model) {
      const cached = d.cached_input_tokens;
      const event = {
        ts,
        model: ctx.model,
        input: Math.max(0, d.input_tokens - cached),
        output: d.output_tokens,
        cacheWrite: d.cache_write_input_tokens,
        cacheRead: cached,
      };
      if (event.input + event.output + event.cacheWrite + event.cacheRead > 0) result.event = event;
    }
  }

  const rl = p.rate_limits;
  if (rl && (rl.limit_id == null || rl.limit_id === 'codex')) {
    for (const key of ['primary', 'secondary']) {
      const r = rl[key];
      const window = r && WINDOWS[r.window_minutes];
      if (window && typeof r.used_percent === 'number') {
        result.readings.push({ ts, window, pct: r.used_percent, resetsAt: r.resets_at ?? null });
      }
    }
  }
  return result;
}
```

- [ ] **Step 5: Write `collector/src/store.js`**

```js
import { KEEP_MS, RESET_TOLERANCE_S } from './constants.js';

const FIELDS = ['input', 'output', 'cacheWrite', 'cacheRead'];

export function mergeEvents(existing, incoming) {
  const byId = new Map();
  const out = [];
  for (const e of existing) {
    if (e.id) byId.set(e.id, e);
    out.push(e);
  }
  for (const e of incoming) {
    const prev = e.id ? byId.get(e.id) : undefined;
    if (prev) {
      for (const f of FIELDS) prev[f] = Math.max(prev[f], e[f]);
    } else {
      if (e.id) byId.set(e.id, e);
      out.push(e);
    }
  }
  return out;
}

export function prune(list, now, keepMs = KEEP_MS) {
  return list.filter((x) => x.ts >= now - keepMs);
}

export const levelOf = (pct) => Math.floor(pct + 1e-9);

export function sameWindow(a, b) {
  return Math.abs((a ?? 0) - (b ?? 0)) <= RESET_TOLERANCE_S;
}

export function levelChanged(prev, level, resetsAt) {
  return !prev || prev.level !== level || !sameWindow(prev.resetsAt, resetsAt);
}
```

- [ ] **Step 6: Run tests to verify they pass**

Run: `cd collector && node --test test/readers.test.js test/store.test.js`
Expected: PASS (8 tests)

- [ ] **Step 7: Commit**

```bash
git add collector/src/claude-reader.js collector/src/codex-reader.js collector/src/store.js collector/test/readers.test.js collector/test/store.test.js
git commit -m "feat(collector): Claude and Codex log readers, event store"
```

### Task 6: Sampler (the core measurement)

**Files:**
- Create: `collector/src/sampler.js`
- Test: `collector/test/sampler.test.js`

- [ ] **Step 1: Write the failing test**

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildSamples } from '../src/sampler.js';

const R = (ts, pct, resetsAt = 5000) => ({ ts, window: '5h', pct, resetsAt });
const E = (ts, output, model = 'm') => ({ ts, model, input: 10, output, cacheWrite: 1, cacheRead: 100 });

test('one sample per clean 1% step, tokens between the two crossings', () => {
  const readings = [R(0, 3), R(10, 4), R(20, 4.5), R(30, 5), R(40, 6)];
  const events = [E(5, 9999), E(15, 1000), E(30, 500), E(35, 2000), E(41, 7777)];
  const samples = buildSamples({ readings, events });
  assert.deepEqual(samples, [
    { pctFrom: 4, pctTo: 5, startedAt: 10, endedAt: 30, tokens: { m: { input: 20, output: 1500, cacheWrite: 2, cacheRead: 200 } } },
    { pctFrom: 5, pctTo: 6, startedAt: 30, endedAt: 40, tokens: { m: { input: 10, output: 2000, cacheWrite: 1, cacheRead: 100 } } },
  ]);
});

test('splits tokens by model', () => {
  const s = buildSamples({ readings: [R(0, 1), R(10, 2), R(20, 3)], events: [E(12, 800, 'a'), E(14, 700, 'b')] });
  assert.deepEqual(Object.keys(s[0].tokens).sort(), ['a', 'b']);
});

test('drops steps around a jump of 2 or more', () => {
  const s = buildSamples({ readings: [R(0, 1), R(10, 2), R(20, 4), R(30, 5)], events: [E(15, 5000), E(25, 5000)] });
  assert.deepEqual(s, []);
});

test('drops steps across a window reset', () => {
  const s = buildSamples({ readings: [R(0, 1), R(10, 2), R(20, 3, 99999)], events: [E(15, 5000)] });
  assert.deepEqual(s, []);
});

test('tolerates small resets_at jitter', () => {
  const s = buildSamples({ readings: [R(0, 1), R(10, 2, 5000), R(20, 3, 5100)], events: [E(15, 5000)] });
  assert.equal(s.length, 1);
});

test('drops steps with too few local output tokens', () => {
  const s = buildSamples({ readings: [R(0, 1), R(10, 2), R(20, 3)], events: [E(15, 999)] });
  assert.deepEqual(s, []);
});

test('works on unsorted input', () => {
  const s = buildSamples({ readings: [R(20, 3), R(0, 1), R(10, 2)], events: [E(15, 5000)] });
  assert.equal(s.length, 1);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd collector && node --test test/sampler.test.js`
Expected: FAIL, module not found

- [ ] **Step 3: Write the implementation**

```js
import { MIN_OUTPUT_TOKENS } from './constants.js';
import { levelOf, sameWindow } from './store.js';

// readings: one tool, one window. Returns crossings in time order.
export function findCrossings(readings) {
  const sorted = [...readings].sort((a, b) => a.ts - b.ts);
  const out = [];
  for (let i = 1; i < sorted.length; i++) {
    const prev = sorted[i - 1];
    const cur = sorted[i];
    const prevLevel = levelOf(prev.pct);
    const level = levelOf(cur.pct);
    if (!sameWindow(prev.resetsAt, cur.resetsAt)) out.push({ ts: cur.ts, level, clean: false });
    else if (level === prevLevel + 1) out.push({ ts: cur.ts, level, clean: true });
    else if (level !== prevLevel) out.push({ ts: cur.ts, level, clean: false });
  }
  return out;
}

export function buildSamples({ readings, events, minOutput = MIN_OUTPUT_TOKENS }) {
  const crossings = findCrossings(readings);
  const sortedEvents = [...events].sort((a, b) => a.ts - b.ts);
  const samples = [];
  for (let i = 1; i < crossings.length; i++) {
    const a = crossings[i - 1];
    const b = crossings[i];
    if (!a.clean || !b.clean || b.level !== a.level + 1) continue;
    const tokens = {};
    let output = 0;
    for (const e of sortedEvents) {
      if (e.ts <= a.ts) continue;
      if (e.ts > b.ts) break;
      const t = (tokens[e.model] ??= { input: 0, output: 0, cacheWrite: 0, cacheRead: 0 });
      t.input += e.input;
      t.output += e.output;
      t.cacheWrite += e.cacheWrite;
      t.cacheRead += e.cacheRead;
      output += e.output;
    }
    if (output < minOutput) continue;
    samples.push({ pctFrom: a.level, pctTo: b.level, startedAt: a.ts, endedAt: b.ts, tokens });
  }
  return samples;
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd collector && node --test test/sampler.test.js`
Expected: PASS (7 tests)

- [ ] **Step 5: Commit**

```bash
git add collector/src/sampler.js collector/test/sampler.test.js
git commit -m "feat(collector): sampler turns 1% steps into token samples"
```

### Task 7: Sender (queue → server)

**Files:**
- Create: `collector/src/sender.js`
- Test: `collector/test/sender.test.js`

- [ ] **Step 1: Write the failing test**

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { flush } from '../src/sender.js';
import { paths } from '../src/paths.js';
import { writeJsonl, readJsonl } from '../src/jsonfile.js';

const setup = (n) => {
  const p = paths({ WATCHERATOR_HOME: fs.mkdtempSync(path.join(os.tmpdir(), 'wtr-')) });
  writeJsonl(p.queue, Array.from({ length: n }, (_, i) => ({ i })));
  return p;
};
const reply = (status) => async () => ({ ok: status < 300, status, text: async () => 'msg' });

test('sends in batches of 50 and empties the queue', async () => {
  const p = setup(120);
  const bodies = [];
  const fetchImpl = async (url, init) => {
    assert.equal(url, 'https://x.test/api/samples');
    bodies.push(JSON.parse(init.body).samples.length);
    return { ok: true, status: 200 };
  };
  assert.deepEqual(await flush({ p, endpoint: 'https://x.test', fetchImpl }), { sent: 120, remaining: 0 });
  assert.deepEqual(bodies, [50, 50, 20]);
  assert.equal(readJsonl(p.queue).length, 0);
  assert.equal(readJsonl(p.sent).length, 120);
});

test('keeps everything on network error, 429 or 5xx', async () => {
  for (const fetchImpl of [async () => { throw new Error('offline') }, reply(429), reply(503)]) {
    const p = setup(3);
    assert.deepEqual(await flush({ p, endpoint: 'https://x.test', fetchImpl }), { sent: 0, remaining: 3 });
    assert.equal(readJsonl(p.queue).length, 3);
  }
});

test('drops a batch the server rejects with 4xx and logs it', async () => {
  const p = setup(2);
  const logs = [];
  assert.deepEqual(await flush({ p, endpoint: 'https://x.test', fetchImpl: reply(400), log: (m) => logs.push(m) }), { sent: 0, remaining: 0 });
  assert.match(logs[0], /rejected 2 samples \(400\)/);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd collector && node --test test/sender.test.js`
Expected: FAIL, module not found

- [ ] **Step 3: Write the implementation**

```js
import { readJsonl, writeJsonl, appendJsonl } from './jsonfile.js';

const BATCH = 50;

export async function flush({ p, endpoint, fetchImpl = fetch, log = () => {} }) {
  const queue = readJsonl(p.queue);
  if (!queue.length) return { sent: 0, remaining: 0 };
  let i = 0;
  let sent = 0;
  for (; i < queue.length; i += BATCH) {
    const batch = queue.slice(i, i + BATCH);
    let res;
    try {
      res = await fetchImpl(`${endpoint}/api/samples`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ samples: batch }),
      });
    } catch (e) {
      log(`send failed, will retry: ${e.message}`);
      break;
    }
    if (res.ok) {
      for (const sample of batch) appendJsonl(p.sent, { at: Date.now(), sample });
      sent += batch.length;
      continue;
    }
    if (res.status === 429 || res.status >= 500) {
      log(`server busy (${res.status}), will retry`);
      break;
    }
    const text = await res.text().catch(() => '');
    log(`server rejected ${batch.length} samples (${res.status}): ${text}`);
  }
  writeJsonl(p.queue, queue.slice(i));
  return { sent, remaining: queue.length - Math.min(i, queue.length) };
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd collector && node --test test/sender.test.js`
Expected: PASS (3 tests)

- [ ] **Step 5: Commit**

```bash
git add collector/src/sender.js collector/test/sender.test.js
git commit -m "feat(collector): batched sender with retry queue"
```

### Task 8: Claude status line wrapper

**Files:**
- Create: `collector/src/statusline.js`
- Test: `collector/test/statusline.test.js`

- [ ] **Step 1: Write the failing test**

```js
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
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd collector && node --test test/statusline.test.js`
Expected: FAIL, module not found

- [ ] **Step 3: Write the implementation**

```js
import { spawnSync } from 'node:child_process';
import { readJson, writeJson, appendJsonl } from './jsonfile.js';
import { levelOf, levelChanged } from './store.js';

const WINDOWS = [
  ['five_hour', '5h'],
  ['seven_day', '7d'],
];

export function recordReadings(p, input, now) {
  let data;
  try {
    data = JSON.parse(input);
  } catch {
    return 0;
  }
  const rl = data?.rate_limits;
  if (!rl) return 0;
  const last = readJson(p.claudePctLast, {});
  let written = 0;
  for (const [key, window] of WINDOWS) {
    const x = rl[key];
    if (!x || typeof x.used_percentage !== 'number') continue;
    const level = levelOf(x.used_percentage);
    const resetsAt = x.resets_at ?? null;
    if (!levelChanged(last[window], level, resetsAt)) continue;
    appendJsonl(p.claudePct, { ts: now, window, pct: x.used_percentage, resetsAt });
    last[window] = { level, resetsAt };
    written++;
  }
  if (written) writeJson(p.claudePctLast, last);
  return written;
}

// Claude Code runs status line commands through bash on Windows (Git Bash) and sh elsewhere.
export function runOriginal(command, input, platform = process.platform) {
  const opts = { input, encoding: 'utf8', timeout: 5000, windowsHide: true };
  let r = spawnSync(platform === 'win32' ? 'bash' : '/bin/sh', ['-c', command], opts);
  if (r.error && platform === 'win32') r = spawnSync(command, { ...opts, shell: true });
  return r.stdout || '';
}

async function readAll(stream) {
  const chunks = [];
  for await (const c of stream) chunks.push(c);
  return Buffer.concat(chunks).toString('utf8');
}

export async function statusline({ p, stdin = process.stdin, stdout = process.stdout, now = Date.now() }) {
  const input = await readAll(stdin);
  try {
    recordReadings(p, input, now);
  } catch {
    // never break the status line
  }
  const original = readJson(p.config, {})?.originalStatusLine?.command;
  if (original) stdout.write(runOriginal(original, input));
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd collector && node --test test/statusline.test.js`
Expected: PASS (4 tests)

- [ ] **Step 5: Commit**

```bash
git add collector/src/statusline.js collector/test/statusline.test.js
git commit -m "feat(collector): Claude status line wrapper records limit readings"
```

### Task 9: Tick (one full collection pass)

**Files:**
- Create: `collector/src/tick.js`
- Test: `collector/test/tick.test.js`

- [ ] **Step 1: Write the failing test** (realistic fake home with both tools)

```js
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
    ev(1, 100, 2), ev(5, 200, 3), ev(20, 2000, 3), ev(40, 4000, 4),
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
```

Check the Codex numbers by hand: cumulative totals at minutes 5, 20, 40 are output 200, 2000, 4000.
The sample covers (min 5, min 40], so it gets the deltas at min 20 and min 40: output 1800 + 2000 = 3800.
Input deltas are 18000 + 20000 = 38000 and cached deltas are 9000 + 10000 = 19000, so uncached input = 19000.

- [ ] **Step 2: Run test to verify it fails**

Run: `cd collector && node --test test/tick.test.js`
Expected: FAIL, module not found

- [ ] **Step 3: Write the implementation**

```js
import fs from 'node:fs';
import path from 'node:path';
import { KEEP_MS, VERSION } from './constants.js';
import { readJson, writeJson, appendJsonl, logLine } from './jsonfile.js';
import { detectTools } from './detect.js';
import { readNewLines, listJsonl } from './tail.js';
import { parseClaudeLine, parseReadingLine } from './claude-reader.js';
import { parseCodexLine } from './codex-reader.js';
import { mergeEvents, prune, levelOf, levelChanged } from './store.js';
import { buildSamples } from './sampler.js';
import { flush } from './sender.js';

const LOCK_MAX_AGE_MS = 10 * 60 * 1000;

function ingestClaude(p, state, data, now) {
  for (const file of listJsonl(path.join(p.claudeDir, 'projects'), { since: now - KEEP_MS })) {
    const { lines, offset } = readNewLines(file, state.files[file]?.offset ?? 0);
    state.files[file] = { offset };
    data.events = mergeEvents(data.events, lines.map(parseClaudeLine).filter(Boolean));
  }
  const { lines, offset } = readNewLines(p.claudePct, state.files[p.claudePct]?.offset ?? 0);
  state.files[p.claudePct] = { offset };
  for (const line of lines) {
    const r = parseReadingLine(line);
    if (r) data.readings.push(r);
  }
}

function ingestCodex(p, state, data, now) {
  data.last ??= {};
  for (const file of listJsonl(path.join(p.codexDir, 'sessions'), { since: now - KEEP_MS })) {
    const entry = state.files[file] ?? { offset: 0, ctx: {} };
    const { lines, offset } = readNewLines(file, entry.offset);
    for (const line of lines) {
      const r = parseCodexLine(line, entry.ctx);
      if (!r) continue;
      if (r.event) data.events.push(r.event);
      for (const reading of r.readings) {
        const level = levelOf(reading.pct);
        if (!levelChanged(data.last[reading.window], level, reading.resetsAt)) continue;
        data.last[reading.window] = { level, resetsAt: reading.resetsAt };
        data.readings.push(reading);
      }
    }
    state.files[file] = { offset, ctx: entry.ctx };
  }
}

function toPayload(config, tool, planKey, window, s) {
  const tokens = {};
  for (const [model, t] of Object.entries(s.tokens)) {
    tokens[model] = { input: t.input, output: t.output, cache_write: t.cacheWrite, cache_read: t.cacheRead };
  }
  return {
    install_id: config.installId,
    collector_version: VERSION,
    tool,
    plan_key: planKey,
    window,
    pct_from: s.pctFrom,
    pct_to: s.pctTo,
    started_at: s.startedAt,
    ended_at: s.endedAt,
    tokens,
  };
}

export async function tick({ p, now = Date.now(), fetchImpl = fetch }) {
  const config = readJson(p.config, null);
  if (!config) throw new Error('Watcherator is not installed. Run: npx watcherator install');
  try {
    if (Date.now() - fs.statSync(p.lock).mtimeMs < LOCK_MAX_AGE_MS) return { skipped: true, queued: 0, sent: 0 };
  } catch {
    // no lock
  }
  fs.mkdirSync(p.root, { recursive: true });
  fs.writeFileSync(p.lock, String(process.pid));
  try {
    const state = readJson(p.state, null) ?? { files: {}, lastEnded: {}, data: {} };
    const queued = [];
    for (const { tool, planKey } of detectTools(p)) {
      const data = (state.data[tool] ??= { events: [], readings: [] });
      if (tool === 'claude') ingestClaude(p, state, data, now);
      else ingestCodex(p, state, data, now);
      data.events = prune(data.events, now);
      data.readings = prune(data.readings, now);
      for (const window of ['5h', '7d']) {
        const key = `${tool}:${window}`;
        const fresh = buildSamples({
          readings: data.readings.filter((r) => r.window === window),
          events: data.events,
        }).filter((s) => s.endedAt > (state.lastEnded[key] ?? 0));
        for (const s of fresh) queued.push(toPayload(config, tool, planKey, window, s));
        if (fresh.length) state.lastEnded[key] = fresh.at(-1).endedAt;
      }
    }
    for (const sample of queued) appendJsonl(p.queue, sample);
    writeJson(p.state, state);
    const endpoint = process.env.WATCHERATOR_ENDPOINT || config.endpoint;
    const result = await flush({ p, endpoint, fetchImpl, log: (m) => logLine(p, m) });
    return { queued: queued.length, ...result };
  } finally {
    fs.rmSync(p.lock, { force: true });
  }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd collector && node --test test/tick.test.js`
Expected: PASS (2 tests)

- [ ] **Step 5: Commit**

```bash
git add collector/src/tick.js collector/test/tick.test.js
git commit -m "feat(collector): tick ingests logs, samples, queues and sends"
```

### Task 10: Background schedule per OS

**Files:**
- Create: `collector/src/schedule.js`
- Test: `collector/test/schedule.test.js`

- [ ] **Step 1: Write the failing test**

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scheduleActions, unscheduleActions, applyActions } from '../src/schedule.js';

const p = { root: '/h/.watcherator', home: '/h' };

test('windows: hidden VBS launcher + schtasks every 5 minutes', () => {
  const a = scheduleActions({ platform: 'win32', p, bin: 'C:\\w\\bin\\watcherator.js', node: 'C:\\node.exe' });
  assert.equal(a[0].type, 'write');
  assert.match(a[0].content, /"""C:\\node\.exe"" ""C:\\w\\bin\\watcherator\.js"" tick", 0, False/);
  assert.deepEqual(a[1].args.slice(0, 8), ['/Create', '/F', '/SC', 'MINUTE', '/MO', '5', '/TN', 'Watcherator']);
});

test('macOS: launchd agent with 300 s interval', () => {
  const a = scheduleActions({ platform: 'darwin', p, bin: '/w/bin/watcherator.js', node: '/usr/bin/node' });
  assert.match(a[0].file, /LaunchAgents[\\/]com\.watcherator\.tick\.plist$/);
  assert.match(a[0].content, /<integer>300<\/integer>/);
  assert.deepEqual(a.at(-1).args, ['load', '-w', a[0].file]);
});

test('linux: systemd user timer', () => {
  const a = scheduleActions({ platform: 'linux', p, bin: '/w/bin/watcherator.js', node: '/usr/bin/node' });
  assert.match(a[1].content, /OnUnitActiveSec=5min/);
  assert.deepEqual(a.at(-1).args, ['--user', 'enable', '--now', 'watcherator.timer']);
});

test('unschedule removes what schedule created', () => {
  assert.deepEqual(unscheduleActions({ platform: 'win32', p })[0].args, ['/Delete', '/F', '/TN', 'Watcherator']);
  assert.ok(unscheduleActions({ platform: 'darwin', p }).some((x) => x.type === 'remove'));
});

test('applyActions runs commands and ignores errors when allowed', () => {
  const ran = [];
  const run = (cmd, args) => {
    ran.push(cmd);
    if (cmd === 'bad') throw new Error('boom');
  };
  applyActions([{ type: 'exec', cmd: 'bad', args: [], ignoreErrors: true }, { type: 'exec', cmd: 'ok', args: [] }], run);
  assert.deepEqual(ran, ['bad', 'ok']);
  assert.throws(() => applyActions([{ type: 'exec', cmd: 'bad', args: [] }], run), /boom/);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd collector && node --test test/schedule.test.js`
Expected: FAIL, module not found

- [ ] **Step 3: Write the implementation**

```js
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const xml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const plistPath = (home) => path.join(home, 'Library', 'LaunchAgents', 'com.watcherator.tick.plist');
const systemdDir = (home) => path.join(home, '.config', 'systemd', 'user');

export function scheduleActions({ platform, p, bin, node = process.execPath }) {
  if (platform === 'win32') {
    const vbs = path.join(p.root, 'tick-hidden.vbs');
    return [
      { type: 'write', file: vbs, content: `CreateObject("WScript.Shell").Run """${node}"" ""${bin}"" tick", 0, False\r\n` },
      { type: 'exec', cmd: 'schtasks', args: ['/Create', '/F', '/SC', 'MINUTE', '/MO', '5', '/TN', 'Watcherator', '/TR', `wscript.exe "${vbs}"`] },
    ];
  }
  if (platform === 'darwin') {
    const file = plistPath(p.home);
    const content = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>com.watcherator.tick</string>
  <key>ProgramArguments</key><array><string>${xml(node)}</string><string>${xml(bin)}</string><string>tick</string></array>
  <key>StartInterval</key><integer>300</integer>
  <key>RunAtLoad</key><true/>
</dict></plist>
`;
    return [
      { type: 'write', file, content },
      { type: 'exec', cmd: 'launchctl', args: ['unload', file], ignoreErrors: true },
      { type: 'exec', cmd: 'launchctl', args: ['load', '-w', file] },
    ];
  }
  const dir = systemdDir(p.home);
  return [
    { type: 'write', file: path.join(dir, 'watcherator.service'), content: `[Unit]\nDescription=Watcherator collection pass\n\n[Service]\nType=oneshot\nExecStart="${node}" "${bin}" tick\n` },
    { type: 'write', file: path.join(dir, 'watcherator.timer'), content: `[Unit]\nDescription=Run Watcherator every 5 minutes\n\n[Timer]\nOnBootSec=2min\nOnUnitActiveSec=5min\n\n[Install]\nWantedBy=timers.target\n` },
    { type: 'exec', cmd: 'systemctl', args: ['--user', 'daemon-reload'] },
    { type: 'exec', cmd: 'systemctl', args: ['--user', 'enable', '--now', 'watcherator.timer'] },
  ];
}

export function unscheduleActions({ platform, p }) {
  if (platform === 'win32') return [{ type: 'exec', cmd: 'schtasks', args: ['/Delete', '/F', '/TN', 'Watcherator'], ignoreErrors: true }];
  if (platform === 'darwin') {
    const file = plistPath(p.home);
    return [
      { type: 'exec', cmd: 'launchctl', args: ['unload', file], ignoreErrors: true },
      { type: 'remove', file },
    ];
  }
  const dir = systemdDir(p.home);
  return [
    { type: 'exec', cmd: 'systemctl', args: ['--user', 'disable', '--now', 'watcherator.timer'], ignoreErrors: true },
    { type: 'remove', file: path.join(dir, 'watcherator.timer') },
    { type: 'remove', file: path.join(dir, 'watcherator.service') },
  ];
}

const defaultRun = (cmd, args) => execFileSync(cmd, args, { stdio: 'ignore', windowsHide: true });

export function applyActions(actions, run = defaultRun) {
  for (const a of actions) {
    if (a.type === 'write') {
      fs.mkdirSync(path.dirname(a.file), { recursive: true });
      fs.writeFileSync(a.file, a.content);
    } else if (a.type === 'remove') {
      fs.rmSync(a.file, { force: true });
    } else {
      try {
        run(a.cmd, a.args);
      } catch (e) {
        if (!a.ignoreErrors) throw e;
      }
    }
  }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd collector && node --test test/schedule.test.js`
Expected: PASS (5 tests)

- [ ] **Step 5: Commit**

```bash
git add collector/src/schedule.js collector/test/schedule.test.js
git commit -m "feat(collector): run every 5 minutes on Windows, macOS and Linux"
```

### Task 11: Install, uninstall, show, CLI

**Files:**
- Create: `collector/src/install.js`, `collector/src/show.js`, `collector/src/cli.js`, `collector/bin/watcherator.js`
- Test: `collector/test/install.test.js`

- [ ] **Step 1: Write the failing test**

```js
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
  writeJson(path.join(p.claudeDir, '.credentials.json'), { claudeAiOauth: { rateLimitTier: 'default_claude_pro' } });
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
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd collector && node --test test/install.test.js`
Expected: FAIL, module not found

- [ ] **Step 3: Write `collector/src/install.js`**

```js
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { DEFAULT_ENDPOINT } from './constants.js';
import { readJson, writeJson } from './jsonfile.js';
import { detectTools } from './detect.js';
import { scheduleActions, unscheduleActions, applyActions } from './schedule.js';

const PKG_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const isOurs = (statusLine) => typeof statusLine?.command === 'string' && statusLine.command.includes('watcherator');

export function wrapClaudeStatusLine(p, bin, previousOriginal) {
  const file = path.join(p.claudeDir, 'settings.json');
  const settings = readJson(file, {});
  if (fs.existsSync(file)) fs.copyFileSync(file, `${file}.watcherator-backup`);
  const current = settings.statusLine;
  const original = isOurs(current) ? previousOriginal ?? null : current ?? null;
  settings.statusLine = { ...(original ?? {}), type: 'command', command: `node "${bin}" statusline` };
  writeJson(file, settings);
  return original;
}

export function restoreClaudeStatusLine(p, original) {
  const file = path.join(p.claudeDir, 'settings.json');
  const settings = readJson(file, null);
  if (!settings || !isOurs(settings.statusLine)) return;
  if (original) settings.statusLine = original;
  else delete settings.statusLine;
  writeJson(file, settings);
}

function copyApp(p) {
  fs.rmSync(p.app, { recursive: true, force: true });
  for (const part of ['bin', 'src', 'package.json']) {
    fs.cpSync(path.join(PKG_ROOT, part), path.join(p.app, part), { recursive: true });
  }
  return path.join(p.app, 'bin', 'watcherator.js');
}

export function install({ p, platform = process.platform, run, endpoint = process.env.WATCHERATOR_ENDPOINT || DEFAULT_ENDPOINT, now = Date.now() }) {
  const tools = detectTools(p, { platform });
  if (!tools.length) throw new Error('No supported AI tools found. Watcherator works with Claude Code and Codex.');
  fs.mkdirSync(p.root, { recursive: true });
  const config = readJson(p.config, null) ?? { installId: crypto.randomUUID(), installedAt: now, originalStatusLine: null };
  config.endpoint = endpoint;
  const bin = copyApp(p);
  if (tools.some((t) => t.tool === 'claude')) {
    config.originalStatusLine = wrapClaudeStatusLine(p, bin, config.originalStatusLine);
  }
  writeJson(p.config, config);
  applyActions(scheduleActions({ platform, p, bin }), run);
  return { config, tools };
}

export function uninstall({ p, platform = process.platform, run, keepData = false }) {
  const config = readJson(p.config, {});
  restoreClaudeStatusLine(p, config.originalStatusLine ?? null);
  applyActions(unscheduleActions({ platform, p }), run);
  if (!keepData) fs.rmSync(p.root, { recursive: true, force: true });
}
```

- [ ] **Step 4: Write `collector/src/show.js`**

```js
import { readJson, readJsonl } from './jsonfile.js';
import { detectTools } from './detect.js';

export function show({ p, out = console.log }) {
  const config = readJson(p.config, null);
  if (!config) return out('Watcherator is not installed. Run: npx watcherator install');
  out(`Install ID (random, not linked to you): ${config.installId}`);
  out(`Sends to: ${process.env.WATCHERATOR_ENDPOINT || config.endpoint}`);
  out(`Watching: ${detectTools(p).map((t) => t.planKey).join(', ') || 'no tools found'}`);
  out(`Waiting to send: ${readJsonl(p.queue).length}`);
  const sent = readJsonl(p.sent).slice(-10);
  out(`Last ${sent.length} samples, exactly as sent:`);
  for (const s of sent) out(JSON.stringify(s.sample));
}
```

- [ ] **Step 5: Write `collector/src/cli.js`**

```js
import { paths } from './paths.js';
import { logLine } from './jsonfile.js';
import { install, uninstall } from './install.js';
import { tick } from './tick.js';
import { statusline } from './statusline.js';
import { show } from './show.js';

const HELP = `watcherator: measures how many tokens 1% of your AI subscription limit buys

  install      set up (status line wrapper + background task every 5 minutes)
  show         show exactly what was sent
  uninstall    remove everything (--keep-data keeps ~/.watcherator)
  tick         one collection pass (the background task runs this)
  statusline   used by Claude Code's status line (not for humans)`;

export async function main(args, { p = paths() } = {}) {
  const [cmd, ...rest] = args;
  switch (cmd) {
    case 'install': {
      const { tools } = install({ p });
      console.log(`Watcherator is on. Watching: ${tools.map((t) => t.planKey).join(', ')}`);
      const r = await tick({ p }).catch((e) => ({ error: e.message }));
      if (r.error) console.log(`First pass failed (will retry in 5 minutes): ${r.error}`);
      else console.log(`First pass: ${r.queued} samples found, ${r.sent} sent.`);
      console.log('See what is sent any time with: npx watcherator show');
      return;
    }
    case 'uninstall':
      uninstall({ p, keepData: rest.includes('--keep-data') });
      console.log('Watcherator removed.');
      return;
    case 'tick':
      try {
        await tick({ p });
      } catch (e) {
        logLine(p, `tick failed: ${e.stack || e.message}`);
        throw e;
      }
      return;
    case 'statusline':
      await statusline({ p });
      return;
    case 'show':
      show({ p });
      return;
    default:
      console.log(HELP);
  }
}
```

- [ ] **Step 6: Write `collector/bin/watcherator.js`**

```js
#!/usr/bin/env node
import { main } from '../src/cli.js';

main(process.argv.slice(2)).catch((e) => {
  console.error(e.message);
  process.exit(1);
});
```

- [ ] **Step 7: Run the whole collector suite**

Run: `cd collector && node --test`
Expected: PASS, all test files

- [ ] **Step 8: Commit**

```bash
git add collector
git commit -m "feat(collector): install, uninstall, show and CLI"
```

---

## Part B — Server

### Task 12: Server skeleton, schema, Wrangler

**Files:**
- Create: `server/package.json`, `server/wrangler.toml`, `server/schema.sql`

- [ ] **Step 1: Create `server/package.json`**

```json
{
  "name": "watcherator-server",
  "private": true,
  "type": "module",
  "scripts": {
    "test": "node --test",
    "dev": "wrangler dev --test-scheduled",
    "deploy": "wrangler deploy"
  }
}
```

- [ ] **Step 2: Install Wrangler**

Run: `cd server && npm install --save-dev wrangler@latest`
Expected: `node_modules/wrangler` is created and `devDependencies.wrangler` is added.

- [ ] **Step 3: Create `server/wrangler.toml`**

```toml
name = "watcherator"
main = "src/index.js"
compatibility_date = "2026-11-01"

[[d1_databases]]
binding = "DB"
database_name = "watcherator"
# Replaced with the real id in Task 21.
database_id = "00000000-0000-0000-0000-000000000000"

[triggers]
crons = ["0 * * * *"]
```

If `wrangler dev` later says the compatibility date is newer than its runtime, set it to the date that message names.

- [ ] **Step 4: Create `server/schema.sql`**

```sql
CREATE TABLE IF NOT EXISTS samples (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  install_id TEXT NOT NULL,
  ip_hash TEXT NOT NULL,
  received_at INTEGER NOT NULL,
  collector_version TEXT NOT NULL,
  tool TEXT NOT NULL,
  plan_key TEXT NOT NULL,
  win TEXT NOT NULL,
  pct_from INTEGER NOT NULL,
  started_at INTEGER NOT NULL,
  ended_at INTEGER NOT NULL,
  tokens TEXT NOT NULL,
  UNIQUE (install_id, tool, win, ended_at)
);
CREATE INDEX IF NOT EXISTS samples_install_received ON samples (install_id, received_at);
CREATE INDEX IF NOT EXISTS samples_ip_received ON samples (ip_hash, received_at);
CREATE INDEX IF NOT EXISTS samples_ended ON samples (ended_at);

CREATE TABLE IF NOT EXISTS daily (
  tool TEXT NOT NULL,
  plan_key TEXT NOT NULL,
  win TEXT NOT NULL,
  model TEXT NOT NULL,
  day TEXT NOT NULL,
  input REAL, output REAL, cache_write REAL, cache_read REAL, weighted REAL,
  installs INTEGER NOT NULL,
  samples INTEGER NOT NULL,
  PRIMARY KEY (tool, plan_key, win, model, day)
);

CREATE TABLE IF NOT EXISTS alerts (
  tool TEXT NOT NULL,
  plan_key TEXT NOT NULL,
  win TEXT NOT NULL,
  model TEXT NOT NULL,
  direction TEXT NOT NULL,
  change_pct REAL NOT NULL,
  since_day TEXT NOT NULL,
  reporters INTEGER NOT NULL,
  last_seen_day TEXT NOT NULL,
  active INTEGER NOT NULL,
  PRIMARY KEY (tool, plan_key, win, model)
);
```

- [ ] **Step 5: Create the local database**

Run: `cd server && npx wrangler d1 execute watcherator --local --file schema.sql`
Expected: output lists the executed statements without errors.

- [ ] **Step 6: Commit**

```bash
git add server/package.json server/package-lock.json server/wrangler.toml server/schema.sql
git commit -m "chore(server): Worker skeleton and D1 schema"
```

### Task 13: Stats, weights, validation

**Files:**
- Create: `server/src/stats.js`, `server/src/weights.js`, `server/src/validate.js`
- Test: `server/test/validate.test.js`, `server/test/stats.test.js`

- [ ] **Step 1: Write the failing tests**

`server/test/stats.test.js`:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { median } from '../src/stats.js';
import { weighted } from '../src/weights.js';

test('median', () => {
  assert.equal(median([]), null);
  assert.equal(median([5]), 5);
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([4, 1, 2, 3]), 2.5);
});

test('weighted score', () => {
  assert.equal(weighted({ input: 100, output: 10, cache_write: 40, cache_read: 1000 }), 10 + 20 + 10 + 20);
});
```

`server/test/validate.test.js`:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateBatch } from '../src/validate.js';

const NOW = Date.parse('2026-12-11T12:00:00Z');
const sample = (over = {}) => ({
  install_id: '11111111-2222-4333-8444-555555555555',
  collector_version: '0.1.0',
  tool: 'claude',
  plan_key: 'claude/max_5x',
  window: '5h',
  pct_from: 8,
  pct_to: 9,
  started_at: NOW - 3600000,
  ended_at: NOW - 60000,
  tokens: { 'claude-opus-5-5': { input: 10, output: 3500, cache_write: 0, cache_read: 2000 } },
  ...over,
});

test('accepts a good batch and normalises window -> win', () => {
  const r = validateBatch({ samples: [sample()] }, NOW);
  assert.equal(r.ok, true);
  assert.equal(r.value[0].win, '5h');
  assert.equal(r.value[0].window, undefined);
});

const bad = [
  ['no samples', {}],
  ['empty', { samples: [] }],
  ['too many', { samples: Array(51).fill(sample()) }],
  ['bad id', { samples: [sample({ install_id: 'x' })] }],
  ['bad tool', { samples: [sample({ tool: 'gemini', plan_key: 'gemini/pro' })] }],
  ['plan of other tool', { samples: [sample({ plan_key: 'codex/plus' })] }],
  ['bad window', { samples: [sample({ window: '1d' })] }],
  ['step not 1', { samples: [sample({ pct_to: 10 })] }],
  ['future', { samples: [sample({ ended_at: NOW + 3600000 })] }],
  ['too old', { samples: [sample({ started_at: NOW - 10 * 86400000 })] }],
  ['negative tokens', { samples: [sample({ tokens: { m: { input: -1, output: 5, cache_write: 0, cache_read: 0 } } })] }],
  ['zero output', { samples: [sample({ tokens: { m: { input: 1, output: 0, cache_write: 0, cache_read: 0 } } })] }],
  ['bad model name', { samples: [sample({ tokens: { 'a|b': { input: 1, output: 5, cache_write: 0, cache_read: 0 } } })] }],
  ['two installs', { samples: [sample(), sample({ install_id: '99999999-2222-4333-8444-555555555555' })] }],
];
for (const [name, body] of bad) {
  test(`rejects: ${name}`, () => assert.equal(validateBatch(body, NOW).ok, false));
}
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd server && node --test test/stats.test.js test/validate.test.js`
Expected: FAIL, modules not found

- [ ] **Step 3: Write `server/src/stats.js`**

```js
export function median(xs) {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}
```

- [ ] **Step 4: Write `server/src/weights.js`**

```js
// Relative cost of each token type compared with one output token (Anthropic API price ratios).
export const WEIGHTS = { input: 0.2, output: 1, cache_write: 0.25, cache_read: 0.02 };

export function weighted(t) {
  return t.input * WEIGHTS.input + t.output * WEIGHTS.output + t.cache_write * WEIGHTS.cache_write + t.cache_read * WEIGHTS.cache_read;
}
```

- [ ] **Step 5: Write `server/src/validate.js`**

```js
const TOOLS = new Set(['claude', 'codex']);
const WINDOWS = new Set(['5h', '7d']);
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const PLAN = /^[a-z0-9_]+\/[a-z0-9_.-]{1,40}$/;
const MODEL = /^[A-Za-z0-9._:\-[\]]{1,64}$/;
const FIELDS = ['input', 'output', 'cache_write', 'cache_read'];
const DAY = 86400000;
const MAX_TOKENS = 1e10;

const fail = (error) => ({ ok: false, error });
const isInt = (n, min, max) => Number.isInteger(n) && n >= min && n <= max;

export function validateSample(s, now) {
  if (!s || typeof s !== 'object') return fail('sample must be an object');
  if (!ID.test(s.install_id ?? '')) return fail('bad install_id');
  if (typeof s.collector_version !== 'string' || !s.collector_version || s.collector_version.length > 20) return fail('bad collector_version');
  if (!TOOLS.has(s.tool)) return fail('unknown tool');
  if (!PLAN.test(s.plan_key ?? '') || !s.plan_key.startsWith(`${s.tool}/`)) return fail('bad plan_key');
  if (!WINDOWS.has(s.window)) return fail('bad window');
  if (!isInt(s.pct_from, 0, 99) || s.pct_to !== s.pct_from + 1) return fail('pct step must be exactly 1');
  if (!isInt(s.started_at, now - 9 * DAY, now + 5 * 60000)) return fail('bad started_at');
  if (!isInt(s.ended_at, s.started_at + 1, now + 5 * 60000)) return fail('bad ended_at');
  const models = s.tokens && typeof s.tokens === 'object' ? Object.entries(s.tokens) : [];
  if (models.length < 1 || models.length > 10) return fail('tokens must have 1-10 models');
  const tokens = {};
  let output = 0;
  for (const [model, t] of models) {
    if (!MODEL.test(model)) return fail('bad model name');
    if (!t || !FIELDS.every((f) => isInt(t[f], 0, MAX_TOKENS))) return fail('bad token counts');
    tokens[model] = Object.fromEntries(FIELDS.map((f) => [f, t[f]]));
    output += t.output;
  }
  if (output < 1) return fail('no output tokens');
  return {
    ok: true,
    value: {
      install_id: s.install_id,
      collector_version: s.collector_version,
      tool: s.tool,
      plan_key: s.plan_key,
      win: s.window,
      pct_from: s.pct_from,
      started_at: s.started_at,
      ended_at: s.ended_at,
      tokens,
    },
  };
}

export function validateBatch(body, now) {
  if (!body || !Array.isArray(body.samples) || body.samples.length < 1 || body.samples.length > 50) {
    return fail('samples must be an array of 1-50 items');
  }
  const value = [];
  for (const s of body.samples) {
    const r = validateSample(s, now);
    if (!r.ok) return r;
    value.push(r.value);
  }
  if (new Set(value.map((v) => v.install_id)).size !== 1) return fail('one install per request');
  return { ok: true, value };
}
```

- [ ] **Step 6: Run tests to verify they pass**

Run: `cd server && node --test test/stats.test.js test/validate.test.js`
Expected: PASS (17 tests)

- [ ] **Step 7: Commit**

```bash
git add server/src server/test
git commit -m "feat(server): median, weight score, sample validation"
```

### Task 14: Daily aggregation

**Files:**
- Create: `server/src/aggregate.js`
- Test: `server/test/aggregate.test.js`

- [ ] **Step 1: Write the failing test**

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dominantModel, aggregateDaily, dayOf } from '../src/aggregate.js';

const T = (output, cache_read = 0) => ({ input: 0, output, cache_write: 0, cache_read });
const row = (install_id, day, tokens, over = {}) => ({
  install_id, tool: 'claude', plan_key: 'claude/max_5x', win: '5h', ended_at: Date.parse(`${day}T12:00:00Z`), tokens, ...over,
});

test('dominantModel needs 90% of the weight', () => {
  assert.equal(dominantModel({ a: T(95), b: T(5) }), 'a');
  assert.equal(dominantModel({ a: T(60), b: T(40) }), null);
});

test('dayOf is the UTC date', () => {
  assert.equal(dayOf(Date.parse('2026-12-11T23:59:00Z')), '2026-12-11');
});

test('per-install median first, then median across installs', () => {
  const rows = [
    row('i1', '2026-12-10', { m: T(1000) }),
    row('i1', '2026-12-10', { m: T(1000) }),
    row('i1', '2026-12-10', { m: T(1000) }),
    row('i2', '2026-12-10', { m: T(3000) }),
    row('i3', '2026-12-10', { m: T(5000) }),
    row('i3', '2026-12-10', { a: T(50), b: T(50) }), // mixed: ignored
  ];
  const [d] = aggregateDaily(rows);
  assert.deepEqual(
    { model: d.model, day: d.day, output: d.output, weighted: d.weighted, installs: d.installs, samples: d.samples },
    { model: 'm', day: '2026-12-10', output: 3000, weighted: 3000, installs: 3, samples: 5 },
  );
});

test('separate series per plan, window, model and day', () => {
  const rows = [
    row('i1', '2026-12-10', { m: T(1) }),
    row('i1', '2026-12-11', { m: T(1) }),
    row('i1', '2026-12-11', { m: T(1) }, { win: '7d' }),
    row('i1', '2026-12-11', { m: T(1) }, { plan_key: 'claude/pro' }),
  ];
  assert.equal(aggregateDaily(rows).length, 4);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd server && node --test test/aggregate.test.js`
Expected: FAIL, module not found

- [ ] **Step 3: Write the implementation**

```js
import { median } from './stats.js';
import { weighted } from './weights.js';

export const FIELDS = ['input', 'output', 'cache_write', 'cache_read'];

export const dayOf = (ms) => new Date(ms).toISOString().slice(0, 10);

export function dominantModel(tokens, share = 0.9) {
  let total = 0;
  let best = null;
  let bestWeight = -1;
  for (const [model, t] of Object.entries(tokens)) {
    const w = weighted(t);
    total += w;
    if (w > bestWeight) {
      best = model;
      bestWeight = w;
    }
  }
  return total > 0 && bestWeight / total >= share ? best : null;
}

export const seriesKey = (r, model) => [r.tool, r.plan_key, r.win, model].join('|');

// rows carry _model (their dominant model). Each install counts once: its own median first.
export function combine(rows) {
  const byInstall = new Map();
  for (const r of rows) {
    if (!byInstall.has(r.install_id)) byInstall.set(r.install_id, []);
    byInstall.get(r.install_id).push(r.tokens[r._model]);
  }
  const perInstall = [...byInstall.values()].map((list) => {
    const o = { weighted: median(list.map(weighted)) };
    for (const f of FIELDS) o[f] = median(list.map((t) => t[f]));
    return o;
  });
  const out = { installs: perInstall.length, samples: rows.length };
  for (const f of [...FIELDS, 'weighted']) out[f] = median(perInstall.map((x) => x[f]));
  return out;
}

export function withDominantModel(rows) {
  return rows.flatMap((r) => {
    const model = dominantModel(r.tokens);
    return model ? [{ ...r, _model: model }] : [];
  });
}

export function aggregateDaily(rows) {
  const groups = new Map();
  for (const r of withDominantModel(rows)) {
    const key = `${seriesKey(r, r._model)}|${dayOf(r.ended_at)}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(r);
  }
  return [...groups.entries()].map(([key, list]) => {
    const [tool, plan_key, win, model, day] = key.split('|');
    return { tool, plan_key, win, model, day, ...combine(list) };
  });
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd server && node --test test/aggregate.test.js`
Expected: PASS (4 tests)

- [ ] **Step 5: Commit**

```bash
git add server/src/aggregate.js server/test/aggregate.test.js
git commit -m "feat(server): daily per-install medians"
```

### Task 15: Change detection (alerts)

**Files:**
- Create: `server/src/alerts.js`
- Test: `server/test/alerts.test.js`

- [ ] **Step 1: Write the failing test**

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { detectAlerts } from '../src/alerts.js';

const NOW = Date.parse('2026-12-20T12:00:00Z');
const DAY = 86400000;
const rows = (installs, daysAgo, output) =>
  Array.from({ length: installs }, (_, i) => ({
    install_id: `i${i}`, tool: 'claude', plan_key: 'claude/max_5x', win: '5h',
    ended_at: NOW - daysAgo * DAY, tokens: { m: { input: 0, output, cache_write: 0, cache_read: 0 } },
  }));

test('raises an alert when the recent median drops more than 15%', () => {
  const data = [...rows(6, 10, 10000), ...rows(6, 1, 7800)];
  assert.deepEqual(detectAlerts(data, NOW), [
    { tool: 'claude', plan_key: 'claude/max_5x', win: '5h', model: 'm', direction: 'smaller', change_pct: -22, reporters: 6, since_day: '2026-12-17' },
  ]);
});

test('no alert for small moves', () => {
  assert.deepEqual(detectAlerts([...rows(6, 10, 10000), ...rows(6, 1, 9000)], NOW), []);
});

test('no alert with fewer than 5 installs on either side', () => {
  assert.deepEqual(detectAlerts([...rows(4, 10, 10000), ...rows(6, 1, 5000)], NOW), []);
});

test('bigger limits are reported too', () => {
  const [a] = detectAlerts([...rows(5, 10, 10000), ...rows(5, 1, 13000)], NOW);
  assert.equal(a.direction, 'bigger');
  assert.equal(a.change_pct, 30);
});

test('ignores data older than 17 days', () => {
  assert.deepEqual(detectAlerts([...rows(6, 30, 10000), ...rows(6, 1, 5000)], NOW), []);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd server && node --test test/alerts.test.js`
Expected: FAIL, module not found

- [ ] **Step 3: Write the implementation**

```js
import { combine, withDominantModel, seriesKey, dayOf } from './aggregate.js';

const DAY = 86400000;

export function detectAlerts(rows, now, { threshold = 0.15, minInstalls = 5, recentDays = 3, baseDays = 14 } = {}) {
  const recentStart = now - recentDays * DAY;
  const baseStart = recentStart - baseDays * DAY;
  const series = new Map();
  for (const r of withDominantModel(rows)) {
    if (r.ended_at < baseStart || r.ended_at > now) continue;
    const key = seriesKey(r, r._model);
    if (!series.has(key)) series.set(key, { recent: [], base: [] });
    series.get(key)[r.ended_at >= recentStart ? 'recent' : 'base'].push(r);
  }
  const alerts = [];
  for (const [key, s] of series) {
    const recent = combine(s.recent);
    const base = combine(s.base);
    if (recent.installs < minInstalls || base.installs < minInstalls || !base.weighted) continue;
    const change = recent.weighted / base.weighted - 1;
    if (Math.abs(change) < threshold) continue;
    const [tool, plan_key, win, model] = key.split('|');
    alerts.push({
      tool, plan_key, win, model,
      direction: change < 0 ? 'smaller' : 'bigger',
      change_pct: Math.round(change * 1000) / 10,
      reporters: Math.min(recent.installs, base.installs),
      since_day: dayOf(recentStart),
    });
  }
  return alerts;
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd server && node --test test/alerts.test.js`
Expected: PASS (5 tests)

- [ ] **Step 5: Commit**

```bash
git add server/src/alerts.js server/test/alerts.test.js
git commit -m "feat(server): limit change detection"
```

### Task 16: Summary model, HTML page, About page, RSS

**Files:**
- Create: `server/src/summary.js`, `server/src/page.js`
- Test: `server/test/page.test.js`

- [ ] **Step 1: Write the failing test**

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildSummary } from '../src/summary.js';
import { renderPage, renderAbout, renderFeed, planName, fmt, alertText } from '../src/page.js';

const d = (day, weighted, over = {}) => ({
  tool: 'claude', plan_key: 'claude/max_5x', win: '5h', model: 'claude-opus-5-5', day,
  input: 10, output: weighted, cache_write: 0, cache_read: 2000, weighted, installs: 7, samples: 20, ...over,
});
const alert = { tool: 'claude', plan_key: 'claude/max_5x', win: '5h', model: 'claude-opus-5-5', direction: 'smaller', change_pct: -22, since_day: '2026-12-08', reporters: 31 };

test('buildSummary groups daily rows into cards with history', () => {
  const s = buildSummary([d('2026-12-09', 100), d('2026-12-10', 90), d('2026-12-10', 5, { win: '7d' })], [alert], Date.parse('2026-12-11T00:00:00Z'));
  assert.equal(s.cards.length, 2);
  assert.equal(s.cards[0].win, '5h');
  assert.equal(s.cards[0].models[0].latest.day, '2026-12-10');
  assert.deepEqual(s.cards[0].models[0].history.map((h) => h.weighted), [100, 90]);
  assert.equal(s.alerts.length, 1);
});

test('helpers', () => {
  assert.equal(planName('claude/max_5x'), 'Max 5x');
  assert.equal(fmt(1234), '1.2k');
  assert.equal(fmt(2_500_000), '2.5M');
  assert.equal(fmt(null), '–');
  assert.equal(alertText(alert), 'Claude Max 5x (claude-opus-5-5): 5-hour limit appears ~22% smaller since 2026-12-08 (31 reporters)');
});

test('page shows the red banner only when an alert is active, and escapes text', () => {
  const withAlert = renderPage(buildSummary([d('2026-12-10', 90)], [alert], Date.now()));
  assert.match(withAlert, /class="banner"/);
  assert.match(withAlert, /22% smaller/);
  const calm = renderPage(buildSummary([d('2026-12-10', 90, { model: '<script>' })], [], Date.now()));
  assert.doesNotMatch(calm, /class="banner"/);
  assert.doesNotMatch(calm, /<script>/);
});

test('empty page says data is still coming in', () => {
  assert.match(renderPage(buildSummary([], [], Date.now())), /No data yet/);
});

test('about page and RSS', () => {
  assert.match(renderAbout(), /median/);
  const rss = renderFeed([alert], 'https://w.test');
  assert.match(rss, /<rss version="2.0">/);
  assert.match(rss, /22% smaller/);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd server && node --test test/page.test.js`
Expected: FAIL, modules not found

- [ ] **Step 3: Write `server/src/summary.js`**

```js
// daily rows must be ordered by day (oldest first)
export function buildSummary(daily, alerts, now) {
  const cards = new Map();
  for (const row of daily) {
    const key = `${row.tool}|${row.plan_key}|${row.win}`;
    if (!cards.has(key)) cards.set(key, { tool: row.tool, plan_key: row.plan_key, win: row.win, models: new Map() });
    const models = cards.get(key).models;
    if (!models.has(row.model)) models.set(row.model, []);
    models.get(row.model).push(row);
  }
  const list = [...cards.values()].map((c) => ({
    tool: c.tool,
    plan_key: c.plan_key,
    win: c.win,
    models: [...c.models.entries()].map(([model, history]) => ({
      model,
      latest: history.at(-1),
      history: history.map((h) => ({ day: h.day, weighted: h.weighted, installs: h.installs })),
    })),
  }));
  list.sort((a, b) => `${a.tool}|${a.plan_key}|${a.win}`.localeCompare(`${b.tool}|${b.plan_key}|${b.win}`));
  return { generated_at: new Date(now).toISOString(), alerts, cards: list };
}
```

- [ ] **Step 4: Write `server/src/page.js`**

```js
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

export const TOOL_NAMES = { claude: 'Claude', codex: 'Codex' };
export const WINDOW_NAMES = { '5h': '5-hour limit', '7d': 'weekly limit' };

export function planName(planKey) {
  const plan = planKey.split('/')[1] ?? planKey;
  return plan.split('_').map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
}

export function fmt(n) {
  if (n == null) return '–';
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)}k`;
  return String(Math.round(n));
}

export function alertText(a) {
  return `${TOOL_NAMES[a.tool] ?? a.tool} ${planName(a.plan_key)} (${a.model}): ${WINDOW_NAMES[a.win]} appears ~${Math.abs(a.change_pct)}% ${a.direction} since ${a.since_day} (${a.reporters} reporters)`;
}

function sparkline(history, w = 260, h = 50) {
  const pts = history.filter((x) => x.weighted != null);
  if (pts.length < 2) return '<p class="muted">Trend appears after two days of data.</p>';
  const vals = pts.map((x) => x.weighted);
  const max = Math.max(...vals);
  const min = Math.min(...vals);
  const span = max - min || 1;
  const points = pts
    .map((x, i) => `${((i / (pts.length - 1)) * w).toFixed(1)},${(h - 4 - ((x.weighted - min) / span) * (h - 8)).toFixed(1)}`)
    .join(' ');
  return `<svg viewBox="0 0 ${w} ${h}" width="100%" height="${h}" role="img" aria-label="90-day trend"><polyline fill="none" stroke="currentColor" stroke-width="2" points="${points}"/></svg>`;
}

const STYLE = `
body{font:16px/1.5 system-ui,sans-serif;margin:0;background:#0f1115;color:#e8e8e8}
main{max-width:1100px;margin:0 auto;padding:24px}
a{color:#8ab4ff}
h1{margin:0 0 4px}
.muted{color:#9aa0a6;font-size:14px}
.banner{background:#c62828;color:#fff;padding:16px 24px;font-size:20px;font-weight:700}
.banner p{margin:4px 0}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(320px,1fr));gap:16px;margin-top:24px}
.card{background:#181b22;border:1px solid #2a2f3a;border-radius:10px;padding:16px}
.card h2{font-size:18px;margin:0 0 8px}
.model{border-top:1px solid #2a2f3a;padding-top:10px;margin-top:10px}
.big{font-size:26px;font-weight:700}
`;

function layout(title, body) {
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title><link rel="alternate" type="application/rss+xml" href="/feed.xml" title="Limit changes"><style>${STYLE}</style></head><body>${body}</body></html>`;
}

function modelBlock(m) {
  const l = m.latest;
  return `<div class="model"><div class="muted">${esc(m.model)}</div>
<div class="big">1% ≈ ${fmt(l.output)} output tokens</div>
<div class="muted">+ ${fmt(l.input)} input · ${fmt(l.cache_write)} cache write · ${fmt(l.cache_read)} cache read</div>
<div class="muted">${esc(l.installs)} reporters on ${esc(l.day)}</div>${sparkline(m.history)}</div>`;
}

export function renderPage(summary) {
  const banner = summary.alerts.length
    ? `<div class="banner">${summary.alerts.map((a) => `<p>⚠ ${esc(alertText(a))}</p>`).join('')}</div>`
    : '';
  const cards = summary.cards.length
    ? summary.cards
        .map((c) => `<section class="card"><h2>${esc(TOOL_NAMES[c.tool] ?? c.tool)} · ${esc(planName(c.plan_key))} · ${esc(WINDOW_NAMES[c.win] ?? c.win)}</h2>${c.models.map(modelBlock).join('')}</section>`)
        .join('')
    : '<p>No data yet. Numbers appear once people install the collector and use their tools.</p>';
  return layout(
    'Watcherator: how big are AI subscription limits?',
    `${banner}<main><h1>Watcherator</h1>
<p class="muted">How many tokens 1% of each AI subscription limit buys, measured by the community. Updated hourly · ${esc(summary.generated_at)}</p>
<p>Join in: <code>npx watcherator install</code> · <a href="/about">How it's measured</a> · <a href="/api/summary.json">JSON</a> · <a href="/feed.xml">RSS</a></p>
<div class="grid">${cards}</div></main>`,
  );
}

export function renderAbout() {
  return layout(
    'Watcherator: how it is measured',
    `<main><h1>How it's measured</h1>
<p>Claude Code and Codex record every message's token counts on your computer and report how much of your plan's 5-hour and weekly limit you have used. Each time that number goes up by exactly one percent, the collector adds up the tokens spent since the previous one-percent step, split by model and type (input, output, cache write, cache read), and sends that sample anonymously.</p>
<p>Samples are dropped when the limit window resets mid-way, when the percentage jumps by two or more, and when almost no tokens were used locally (the percentage was probably used on another device).</p>
<p>The site first takes each install's own median for the day, then the median across installs, so one heavy or dishonest reporter cannot move the number.</p>
<p>To compare over time, each sample gets one weight score: output tokens count fully, input 0.2×, cache writes 0.25×, cache reads 0.02× (API price ratios). A red banner appears when the last 3 days differ from the 14 days before by more than 15%, with at least 5 reporters on each side.</p>
<p><strong>Known bias:</strong> using the same subscription in a browser or phone while coding makes one percent look smaller than it is. The medians soften this, but they cannot remove it.</p>
<p><strong>Privacy:</strong> only token counts, model names, plan name, limit window, times and a random install ID are sent. No prompts, files, project names, emails or keys. Run <code>npx watcherator show</code> to see exactly what was sent.</p>
<p><a href="/">← Back</a></p></main>`,
  );
}

export function renderFeed(alerts, baseUrl) {
  const items = alerts
    .map(
      (a) => `<item><title>${esc(alertText(a))}</title><link>${esc(baseUrl)}/</link><guid isPermaLink="false">${esc([a.tool, a.plan_key, a.win, a.model, a.since_day].join(':'))}</guid><pubDate>${new Date(`${a.since_day}T00:00:00Z`).toUTCString()}</pubDate></item>`,
    )
    .join('');
  return `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>Watcherator: AI subscription limit changes</title><link>${esc(baseUrl)}/</link><description>Community-measured changes in AI subscription usage limits</description>${items}</channel></rss>`;
}
```

- [ ] **Step 5: Run test to verify it passes**

Run: `cd server && node --test test/page.test.js`
Expected: PASS (5 tests)

- [ ] **Step 6: Commit**

```bash
git add server/src/summary.js server/src/page.js server/test/page.test.js
git commit -m "feat(server): public page, about page and RSS"
```

### Task 17: D1 queries and the Worker

**Files:**
- Create: `server/src/db.js`, `server/src/index.js`

These files are thin glue around D1. They are checked end to end against a local D1 in Task 18.

- [ ] **Step 1: Write `server/src/db.js`**

```js
import { aggregateDaily, dayOf } from './aggregate.js';
import { detectAlerts } from './alerts.js';
import { buildSummary } from './summary.js';

const DAY = 86400000;

export async function countSince(db, column, value, since) {
  const sql = {
    install_id: 'SELECT COUNT(*) AS n FROM samples WHERE install_id = ? AND received_at > ?',
    ip_hash: 'SELECT COUNT(*) AS n FROM samples WHERE ip_hash = ? AND received_at > ?',
  }[column];
  const row = await db.prepare(sql).bind(value, since).first();
  return row?.n ?? 0;
}

export async function insertSamples(db, samples, ipHash, now) {
  const stmt = db.prepare(
    `INSERT OR IGNORE INTO samples (install_id, ip_hash, received_at, collector_version, tool, plan_key, win, pct_from, started_at, ended_at, tokens)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  await db.batch(
    samples.map((s) => stmt.bind(s.install_id, ipHash, now, s.collector_version, s.tool, s.plan_key, s.win, s.pct_from, s.started_at, s.ended_at, JSON.stringify(s.tokens))),
  );
}

async function loadRows(db, since) {
  const { results } = await db.prepare('SELECT install_id, tool, plan_key, win, ended_at, tokens FROM samples WHERE ended_at >= ?').bind(since).all();
  return results.map((r) => ({ ...r, tokens: JSON.parse(r.tokens) }));
}

// Hourly: rebuild the last 17 days of daily medians and refresh alerts.
export async function recompute(db, now) {
  const cutoffDay = dayOf(now - 17 * DAY);
  const rows = await loadRows(db, Date.parse(`${cutoffDay}T00:00:00Z`));
  const today = dayOf(now);
  const insertDaily = db.prepare(
    `INSERT INTO daily (tool, plan_key, win, model, day, input, output, cache_write, cache_read, weighted, installs, samples)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const upsertAlert = db.prepare(
    `INSERT INTO alerts (tool, plan_key, win, model, direction, change_pct, since_day, reporters, last_seen_day, active)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
     ON CONFLICT (tool, plan_key, win, model) DO UPDATE SET
       direction = excluded.direction, change_pct = excluded.change_pct, reporters = excluded.reporters,
       last_seen_day = excluded.last_seen_day,
       since_day = CASE WHEN alerts.active = 1 THEN alerts.since_day ELSE excluded.since_day END,
       active = 1`,
  );
  const statements = [db.prepare('DELETE FROM daily WHERE day >= ?').bind(cutoffDay)];
  for (const d of aggregateDaily(rows)) {
    statements.push(insertDaily.bind(d.tool, d.plan_key, d.win, d.model, d.day, d.input, d.output, d.cache_write, d.cache_read, d.weighted, d.installs, d.samples));
  }
  for (const a of detectAlerts(rows, now)) {
    statements.push(upsertAlert.bind(a.tool, a.plan_key, a.win, a.model, a.direction, a.change_pct, a.since_day, a.reporters, today));
  }
  statements.push(db.prepare('UPDATE alerts SET active = 0 WHERE last_seen_day < ?').bind(dayOf(now - 3 * DAY)));
  await db.batch(statements);
}

export async function loadSummary(db, now) {
  const { results: daily } = await db.prepare('SELECT * FROM daily WHERE day >= ? ORDER BY day').bind(dayOf(now - 90 * DAY)).all();
  const { results: alerts } = await db.prepare('SELECT * FROM alerts WHERE active = 1 ORDER BY ABS(change_pct) DESC').all();
  return buildSummary(daily, alerts, now);
}

export async function loadAllAlerts(db) {
  const { results } = await db.prepare('SELECT * FROM alerts ORDER BY since_day DESC LIMIT 50').all();
  return results;
}
```

- [ ] **Step 2: Write `server/src/index.js`**

```js
import { validateBatch } from './validate.js';
import { countSince, insertSamples, recompute, loadSummary, loadAllAlerts } from './db.js';
import { renderPage, renderAbout, renderFeed } from './page.js';

const DAY = 86400000;
const PER_INSTALL_PER_DAY = 300;
const PER_IP_PER_DAY = 2000;

const respond = (body, type, status = 200, cache = 'public, max-age=300') =>
  new Response(body, { status, headers: { 'content-type': type, 'cache-control': cache, 'access-control-allow-origin': '*' } });
const json = (value, status = 200) => respond(JSON.stringify(value), 'application/json; charset=utf-8', status, status === 200 ? 'public, max-age=300' : 'no-store');
const html = (text) => respond(text, 'text/html; charset=utf-8');

async function sha256Hex(text) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 32);
}

async function handleSamples(request, env) {
  const text = await request.text();
  if (text.length > 64 * 1024) return json({ error: 'too large' }, 413);
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    return json({ error: 'invalid JSON' }, 400);
  }
  const now = Date.now();
  const v = validateBatch(body, now);
  if (!v.ok) return json({ error: v.error }, 400);
  const installId = v.value[0].install_id;
  const ipHash = await sha256Hex(`${env.IP_SALT ?? ''}|${request.headers.get('cf-connecting-ip') ?? 'unknown'}`);
  const since = now - DAY;
  if ((await countSince(env.DB, 'install_id', installId, since)) + v.value.length > PER_INSTALL_PER_DAY) return json({ error: 'daily limit reached' }, 429);
  if ((await countSince(env.DB, 'ip_hash', ipHash, since)) + v.value.length > PER_IP_PER_DAY) return json({ error: 'daily limit reached' }, 429);
  await insertSamples(env.DB, v.value, ipHash, now);
  return json({ ok: true, accepted: v.value.length });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const route = `${request.method} ${url.pathname}`;
    try {
      if (route === 'POST /api/samples') return await handleSamples(request, env);
      if (route === 'GET /') return html(renderPage(await loadSummary(env.DB, Date.now())));
      if (route === 'GET /about') return html(renderAbout());
      if (route === 'GET /api/summary.json') return json(await loadSummary(env.DB, Date.now()));
      if (route === 'GET /feed.xml') return respond(renderFeed(await loadAllAlerts(env.DB), url.origin), 'application/rss+xml; charset=utf-8');
      return json({ error: 'not found' }, 404);
    } catch (e) {
      console.error(e);
      return json({ error: 'server error' }, 500);
    }
  },
  async scheduled(_event, env, ctx) {
    ctx.waitUntil(recompute(env.DB, Date.now()));
  },
};
```

- [ ] **Step 3: Run the whole server unit suite**

Run: `cd server && node --test`
Expected: PASS, all test files

- [ ] **Step 4: Commit**

```bash
git add server/src/db.js server/src/index.js
git commit -m "feat(server): Worker routes, D1 storage, hourly recompute"
```

### Task 18: Local end-to-end check of the server

**Files:**
- Create: `server/scripts/seed.mjs`

- [ ] **Step 1: Write `server/scripts/seed.mjs`** (synthetic data: 6 installs, 17 days, limit shrinks by 25% in the last 3 days)

```js
import fs from 'node:fs';

const DAY = 86400000;
const now = Date.now();
const lines = ['DELETE FROM samples;'];
for (let install = 0; install < 6; install++) {
  const id = `00000000-0000-4000-8000-00000000000${install}`;
  for (let daysAgo = 16; daysAgo >= 0; daysAgo--) {
    for (let k = 0; k < 3; k++) {
      const ended = now - daysAgo * DAY - k * 3600000 - install * 60000;
      const output = Math.round((daysAgo < 3 ? 7500 : 10000) * (0.95 + Math.random() * 0.1));
      const tokens = JSON.stringify({ 'claude-opus-5-5': { input: 40, output, cache_write: 20000, cache_read: 900000 } });
      lines.push(
        `INSERT INTO samples (install_id, ip_hash, received_at, collector_version, tool, plan_key, win, pct_from, started_at, ended_at, tokens) VALUES ('${id}', 'seed', ${ended}, 'seed', 'claude', 'claude/max_5x', '5h', ${k + 10}, ${ended - 1800000}, ${ended}, '${tokens}');`,
      );
    }
  }
}
fs.writeFileSync(new URL('../seed.sql', import.meta.url), lines.join('\n') + '\n');
console.log(`wrote ${lines.length - 1} samples to server/seed.sql`);
```

- [ ] **Step 2: Load the seed into the local database**

Run: `cd server && node scripts/seed.mjs && npx wrangler d1 execute watcherator --local --file seed.sql`
Expected: `wrote 306 samples to server/seed.sql`, then Wrangler reports success.

- [ ] **Step 3: Start the Worker locally** (leave it running in the background)

Run: `cd server && npm run dev`
Expected: `Ready on http://localhost:8787`

- [ ] **Step 4: Trigger the hourly job and check the page**

Run:
```bash
curl -s "http://localhost:8787/__scheduled?cron=0+*+*+*+*"
curl -s http://localhost:8787/ | grep -o 'class="banner".\{0,200\}'
curl -s http://localhost:8787/api/summary.json | head -c 400
curl -s http://localhost:8787/feed.xml | head -c 400
```
Expected: the banner contains `Claude Max 5x (claude-opus-5-5): 5-hour limit appears ~2…% smaller` (about 25%; the seed adds ±5% noise); the JSON has one card; the RSS has one `<item>`.

- [ ] **Step 5: Check the sample endpoint, including rejections**

Run:
```bash
NOW=$(node -e "console.log(Date.now())")
curl -s -X POST http://localhost:8787/api/samples -H "content-type: application/json" -d "{\"samples\":[{\"install_id\":\"11111111-2222-4333-8444-555555555555\",\"collector_version\":\"0.1.0\",\"tool\":\"codex\",\"plan_key\":\"codex/plus\",\"window\":\"5h\",\"pct_from\":3,\"pct_to\":4,\"started_at\":$((NOW-3600000)),\"ended_at\":$((NOW-60000)),\"tokens\":{\"gpt-6.1-sol\":{\"input\":19000,\"output\":3800,\"cache_write\":0,\"cache_read\":19000}}}]}"
curl -s -X POST http://localhost:8787/api/samples -H "content-type: application/json" -d '{"samples":[]}'
```
Expected: `{"ok":true,"accepted":1}`, then `{"error":"samples must be an array of 1-50 items"}`.

- [ ] **Step 6: Open the page in a browser and look at it**

Open `http://localhost:8787/` and `http://localhost:8787/about`. Check that the red banner, the card with its sparkline and the About text all display properly.

- [ ] **Step 7: Commit**

```bash
git add server/scripts/seed.mjs
git commit -m "test(server): local seed data for end-to-end checks"
```

### Task 19: Collector against the local server, with real data

- [ ] **Step 1: Install the collector against the local server**

Run (PowerShell, from repo root, with `npm run dev` from Task 18 still running):
```powershell
$env:WATCHERATOR_ENDPOINT = 'http://127.0.0.1:8787'; node collector/bin/watcherator.js install
```
Expected: `Watcherator is on. Watching: claude/max_5x, codex/team`, then a "First pass" line. Codex history from the last 8 days may already produce samples.

- [ ] **Step 2: Check the status line still works and records readings**

Open a new Claude Code session, send a message, and check `~/.watcherator/claude-pct.jsonl` has lines like
`{"ts":…,"window":"5h","pct":…,"resetsAt":…}`. Check the status line looks the same as before.

- [ ] **Step 3: Check the scheduled task exists**

Run: `schtasks /Query /TN Watcherator`
Expected: a task with next run time within 5 minutes. After it runs, `~/.watcherator/watcherator.log` has no `tick failed` lines.

- [ ] **Step 4: Check what was sent**

Run: `node collector/bin/watcherator.js show`
Expected: sample lines with only the allowed fields. Compare a Codex sample's token numbers by hand against the session file for that time range.

- [ ] **Step 5: Uninstall test** (the maintainer reinstalls for real in Task 22)

Run: `node collector/bin/watcherator.js uninstall --keep-data`, then confirm `~/.claude/settings.json` `statusLine` is back to what it was before Step 1 (or absent), and `schtasks /Query /TN Watcherator` reports it does not exist.

---

## Part C — Go live (needs the maintainer for account sign-ups)

### Task 20: GitHub repo (public)

- [ ] **Step 1: Write `README.md` at the repo root**

```markdown
# Watcherator

How many tokens does 1% of your AI subscription limit buy, and is it shrinking?

Watcherator is a tiny collector for **Claude Code** and **Codex** users. Every time your 5-hour or weekly limit goes up by 1%, it counts the tokens you spent for that 1% and sends the numbers, anonymously, to a public page that shows the community median and raises a red banner when limits change.

**Live page:** https://watcherator.SUBDOMAIN.workers.dev

## Join in

    npx watcherator install

Needs Node.js 20+. Works on Windows, macOS and Linux. It adds a small wrapper to your Claude Code status line (your existing one keeps working) and runs every 5 minutes in the background.

    npx watcherator show        # see exactly what was sent
    npx watcherator uninstall   # remove everything

## What is sent

Token counts per model and type, plan name (e.g. `claude/max_5x`), limit window, times, collector version and a random install ID. Never prompts, files, project names, emails or keys.

## How it's measured

See the About page on the live site, or `server/src/page.js` (`renderAbout`).
```

(`SUBDOMAIN` is replaced in Task 22, Step 2.)

- [ ] **Step 2: The maintainer creates a GitHub account (if needed) and installs GitHub CLI**

Run: `winget install --id GitHub.cli -e`, then `gh auth login` (browser sign-in).

- [ ] **Step 3: Create the public repo and push**

```bash
git add README.md
git commit -m "docs: README"
gh repo create watcherator --public --source . --push --description "Community-measured AI subscription limits: how many tokens 1% buys"
```
Expected: the repo URL is printed and the code appears on GitHub.

### Task 21: Cloudflare account and database

- [ ] **Step 1: The maintainer signs up at https://dash.cloudflare.com/sign-up** (free plan, no card needed).
- [ ] **Step 2: Log Wrangler in**

Run: `cd server && npx wrangler login` (browser sign-in)
Expected: `Successfully logged in.`

- [ ] **Step 3: Create the D1 database**

Run: `cd server && npx wrangler d1 create watcherator`
Expected: output contains `database_id = "<uuid>"`. Put that uuid into `server/wrangler.toml` in place of `00000000-0000-0000-0000-000000000000`.

- [ ] **Step 4: Create the tables remotely**

Run: `cd server && npx wrangler d1 execute watcherator --remote --file schema.sql`
Expected: success, no errors.

- [ ] **Step 5: Set the IP-hash salt**

Run: `cd server && node -e "console.log(require('crypto').randomBytes(32).toString('hex'))" | npx wrangler secret put IP_SALT`
Expected: `Success! Uploaded secret IP_SALT`. (If Wrangler says the Worker does not exist yet, run Task 22 Step 1 first, then this.)

- [ ] **Step 6: Commit**

```bash
git add server/wrangler.toml
git commit -m "chore(server): real D1 database id"
```

### Task 22: Deploy and publish

- [ ] **Step 1: Deploy the Worker**

Run: `cd server && npx wrangler deploy`
Expected: prints `https://watcherator.<subdomain>.workers.dev` and `schedule: 0 * * * *`. Open the URL: the page shows "No data yet".

- [ ] **Step 2: Point the collector and README at the live URL**

In `collector/src/constants.js` set `DEFAULT_ENDPOINT` to the printed URL (no trailing slash). In `README.md` replace `https://watcherator.SUBDOMAIN.workers.dev` with the same URL.

- [ ] **Step 3: Run all tests**

Run: `cd collector && node --test && cd ../server && node --test`
Expected: all PASS.

- [ ] **Step 4: Commit and push**

```bash
git add collector/src/constants.js README.md
git commit -m "chore: point collector at the live server"
git push
```

- [ ] **Step 5: The maintainer creates an npm account (https://www.npmjs.com/signup) and logs in**

Run: `npm login`

- [ ] **Step 6: Publish the collector**

Run: `cd collector && npm publish --access public`
Expected: `+ watcherator@0.1.0`.

- [ ] **Step 7: Install for real on the maintainer's PC**

Run: `npx watcherator@latest install`
Expected: `Watching: claude/max_5x, codex/team` and a first pass. Within an hour (next cron) the live page shows the first cards. If not, check `~/.watcherator/watcherator.log`.
