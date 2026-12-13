# Watcherator — Design

Date: 2026-12-10
Status: approved in brainstorming, awaiting spec review

## Goal

Make changes to AI subscription usage limits publicly visible. Anyone can install a small collector on
their PC. It measures how many tokens one percent (1%) of their subscription limit buys and sends anonymous
samples to one shared public site, which shows the community median per tool, plan, window and model and
raises a loud alert when it moves.

## Scope

In scope (v1):
- Tools: **Claude Code** and **Codex CLI**, auto-detected. Other tools (Cursor, Gemini, Copilot) are out of
  scope until they expose a usage percentage locally.
- Windows: the 5-hour window and the weekly window of each tool.
- Platforms: Windows, macOS, Linux (Node.js 20+, which Claude Code / Codex users already have).
- Everything built from scratch: new public GitHub repo, new Cloudflare account, all on free tiers.

Out of scope (v1): GitHub sign-in / verified reporters, other tools, notifications by email.

## Measurement

"1%" is reported as a **token breakdown by model and token type** (not a single total, not dollars):

```
{ model -> { input, output, cache_write, cache_read } }
```

A **sample** is the tokens spent between two moments: when a tool's usage percentage for one window
moves from N to N+1.

### Data sources (verified on a real machine)

| Tool | Token counts | Usage percentage | Plan label |
|---|---|---|---|
| Claude Code | `~/.claude/projects/**/*.jsonl`, `message.usage` per assistant message | status line input JSON: `rate_limits.five_hour.used_percentage`, `rate_limits.seven_day.used_percentage`; in VS Code: `rate_limit_event` lines on Claude's stdout (`unifiedWindows.*.utilization`), captured by the launcher | `~/.claude/.credentials.json`: `subscriptionType`, `rateLimitTier` (e.g. `default_claude_max_5x`) |
| Codex CLI | `~/.codex/sessions/**/*.jsonl`, `token_count` events (`last_token_usage`, or deltas of cumulative `total_token_usage`); model from `turn_context` | same files: `rate_limits.primary` (300 min) and `rate_limits.secondary` (10080 min) `used_percent` | `~/.codex/auth.json`: `id_token` claim `chatgpt_plan_type` |

From the credential files the collector reads only the plan fields above. It never reads, stores or sends
access tokens.

Plan key reported:
- Claude: a Max limit tier becomes `claude/max_Nx` (from `rateLimitTier`, e.g. `default_claude_max_5x` →
  `claude/max_5x`); every other tier uses the subscription type (e.g. `claude/pro`, `claude/team`). A Team seat
  with a Max tier therefore reports `claude/max_Nx` and is pooled with that tier.
- Codex: `codex/` + `chatgpt_plan_type` (e.g. `codex/plus`, `codex/team`).

Only plan keys on the server's allowlist are collected; the collector carries a copy of the list
(`collector/src/supported.js`). Other plans are skipped, and `install` / `show` print
"Not supported yet: codex/go (your numbers are not sent)".

### Sample rules

A **crossing** is the first reading at whole level L after a reading at level L-1 in the same window.
A sample is the tokens spent between two consecutive crossings (L to L+1). It is kept only when all of these hold:
- both crossings were exact +1 steps (jumps of 2+ are dropped);
- the window did not reset in between (same `resets_at`, ±300 s);
- the local token total in the interval is above a minimum (default: 1,000 output tokens). Below that, the
  rise was most likely caused by usage the collector cannot see (web/mobile app) and the sample is dropped.

Known bias: usage on other devices or the web app makes "1%" look smaller. The median across installs and
the minimum filter reduce it; the About page states it openly.

## Architecture

```
collector/   Node CLI, published to npm as `watcherator`
server/      Cloudflare Worker + D1 schema + public page
docs/        method page source + this spec
```

### Collector (on each PC)

Commands:
- `npx github:OlegHRND/watcherator install` — detects tools, reads plan labels, creates a random install ID
  (`~/.watcherator/config.json`), wraps the Claude status line, registers a background task every 5 minutes
  (Windows Task Scheduler from an XML task that also runs on battery / macOS launchd / Linux systemd user unit).
- `watcherator tick` — one pass, run by the background task every 5 minutes: read new log lines, update percentage readings,
  build samples, send queued samples.
- `npx github:OlegHRND/watcherator install --vscode` — the same, and also turns on Claude in VS Code capture (opt-in, see below).
- `watcherator vscode off` — turns Claude in VS Code capture off again.
- `watcherator show` — prints exactly what was sent and what is queued.
- `watcherator uninstall` — restores the original status line command, turns VS Code capture off, removes the
  background task, leaves `~/.watcherator` only if `--keep-data`.

Units:
- **detect**: which tools exist and their plan keys.
- **claude-statusline**: wrapper command. Reads the status line JSON from stdin, appends
  `{ts, window, pct, resetsAt}` to `~/.watcherator/claude-pct.jsonl` whenever the whole-number level changes, then runs the
  user's original status line command with the same stdin and prints its output. Any error → just run the
  original. Must add no noticeable delay (append-only write, no network).
- **Claude in VS Code** (`claude-wrapper`, `vscode`, `vscode-setup`): the VS Code extension never runs the
  status line, so Watcherator can put a launcher in its user setting `claudeCode.claudeProcessWrapper`. This is
  **opt-in**: a plain `install` never touches VS Code and only prints one hint line ("Claude in VS Code: run
  'npx github:OlegHRND/watcherator install --vscode' to also measure it (see the side effects first)") when VS Code's user
  settings folder and an `anthropic.claude-code-*` extension exist. `install --vscode` first prints the side
  effects and needs a typed "yes" (interactive terminal) or `--yes`. The side effects are the extension's own
  rules for any process wrapper, not ours:
  - new chats start in 'default' permission mode (the configured default mode is ignored);
  - Claude can't read the VS Code terminal output;
  - old chat sessions can't be deleted;
  - closing VS Code ends chats abruptly.

  `watcherator vscode off` (also run by `uninstall`) turns it off. A plain reinstall (update) keeps capture on
  when it already is. The help text (`watcherator` with no command) carries the same side-effects text.

  The extension starts `<launcher> <bundledClaudePath> <args...>` without a shell. The launcher runs Claude
  unchanged (or the user's previous wrapper, kept in `~/.watcherator/claude-wrapper.next`, with the same
  arguments): stdin and stderr are inherited, stdout bytes are forwarded as they arrive. Each stdout line
  holding `"type":"rate_limit_event"` is also appended as `{"ts":<ms>,"event":<line>}` to
  `~/.watcherator/claude-events.jsonl` (append-only writes, so launchers of parallel chats never overwrite each
  other), unless its `unifiedWindows` part equals the last one written; lines over 1 MiB are skipped; capture
  errors are ignored. `tick` reads that file incrementally: `unifiedWindows.five_hour` / `seven_day`
  `utilization` (a fraction) × 100 become `5h` / `7d` readings, de-duplicated by level, with another chat's
  stale lower level skipped. Once fully read and over 5 MiB the file is renamed to `claude-events.old.jsonl`.
  - No loops: the launcher ignores a `claude-wrapper.next` that names the launcher itself, sets
    `WATCHERATOR_WRAPPED=1` for its child and skips `claude-wrapper.next` when that variable is already set.
    Setup never records our own launcher as the previous wrapper; when `config.json` is lost it takes the
    previous wrapper back from `claude-wrapper.next`.
  - Smoke test: before writing the setting, setup runs `<launcher> <node> -e "process.stdout.write('ok')"` (10 s
    timeout, from a temp folder, through `claude-wrapper.next`, so a previous wrapper is checked too). Only an
    output of exactly `ok` with exit code 0 lets it write the setting; otherwise it is skipped with "the launcher
    could not run on this PC (maybe blocked by security software)".
  - Auto-off: every `tick` repeats the smoke test while capture is on (security software may quarantine the
    launcher later). If it fails twice, the original setting is restored (as in `vscode off`), a line goes to
    `watcherator.log`, and capture is marked off in config; `show` then says it was turned off automatically.
  - Windows: a small C# program (`src/win/claude-wrapper.cs`) compiled at install with the .NET Framework 4
    `csc.exe` that ships with Windows into `~/.watcherator/claude-wrapper.exe` (the extension needs a real
    exe). After starting Claude it puts only Claude in a Job Object with kill-on-close and silent breakaway:
    if the launcher dies, Claude dies with it, but what Claude starts (apps, dev servers via `start`) is not in
    the job and lives on, as without the launcher. If csc is missing the feature is skipped. A launcher still
    used by running chats is renamed aside to `claude-wrapper.old-<ms>.exe` (Windows allows renaming a running
    exe) and the new one moved in; leftovers are deleted by later installs and ticks.
  - macOS/Linux: an executable `#!/bin/sh` script `~/.watcherator/claude-wrapper` (no versioned node in the
    shebang). It tries the node recorded at install, then `command -v node`, then `/opt/homebrew/bin/node`,
    `/usr/local/bin/node`, `/usr/bin/node`, and runs `src/claude-wrapper.js`, which forwards
    SIGTERM/SIGINT/SIGHUP and exits like Claude. Without node, or without `~/.watcherator/app` (mid-reinstall,
    deleted), it runs Claude directly with all arguments: no capture, but Claude never breaks.
  - The setting is edited at text level, keeping comments and formatting, and written atomically (temp file in
    the same folder, then rename; a symlinked settings.json keeps its link); a first-time backup
    `settings.json.watcherator-backup` is kept; a file that cannot be parsed is left alone and the feature is
    skipped. Turning off restores the previous value (or removes the entry) and deletes the launcher files; it
    also recognises our launcher by path when `config.json` is gone (previous value from `claude-wrapper.next`,
    else the entry is removed). If settings.json cannot be read at that moment, the launcher files and
    `~/.watcherator` are kept and the user is told to remove the line `"claudeCode.claudeProcessWrapper"` from
    settings.json by hand and run the command again. `show` prints whether capture is on and when the last
    VS Code reading arrived. A failure here never blocks the rest of `install`.
- **readers**: `claude-reader`, `codex-reader`. Incremental (remember file offsets), turn log lines into
  `{ts, model, input, output, cache_write, cache_read}` events and `{ts, window, pct, resets_at}` readings.
  Unknown line shapes are skipped with a warning count.
- **sampler**: pure function: readings + token events → samples (applies the sample rules).
- **sender**: local queue `~/.watcherator/queue.jsonl`, POSTs to the server, retries with backoff, keeps a
  `sent.jsonl` log for `show`.

Payload sent per sample (nothing else):
```
{ install_id, collector_version, tool, plan_key, window, pct_from, pct_to,
  started_at, ended_at, tokens: { model: { input, output, cache_write, cache_read } } }
```
Events whose model name does not fit the tool's model pattern (same patterns as the server) are dropped
before samples are built: unknown model names never leave the PC and their tokens do not count.
Never sent: prompts, file or project names, emails, credentials, IP-derived data beyond what HTTP carries.
The server stores a salted hash of the sender's network (the IPv4 address, or the IPv6 /64 prefix), used only
for rate limits and for requiring several different networks before a card or alert appears; the raw IP is
never stored. The About page says this, and that the collector version is sent.

### Server (Cloudflare Worker + D1, free tier)

- `POST /api/samples` (batches of 1–50 from one install): strict validation with allowlists for tools, plan
  keys and model names (per tool). Samples are judged one by one: valid ones are stored and the reply is
  `200 { ok, accepted, rejected: [{ index, error }] }`. 400 only for a malformed body (not JSON, no samples
  array, more than 50, mixed install IDs) or when every sample is invalid. Rate limits (300 samples/day per
  install, 1,000/day per network, 20 installs per network per 7 days) count accepted samples only.
- Storage is incremental so the cron never scans all samples: each POST inserts the samples (with the
  dominant model's numbers precomputed) and upserts `install_daily`, one row per install, series and UTC day
  holding that install's own daily medians. Every day whose `install_daily` rows changed is marked in
  `dirty_days`.
- Hourly cron: rebuilds `daily` (median across installs per `(tool, plan_key, window, model, day)`) for
  yesterday, today and every dirty day, then clears the dirty days it handled, so late samples (up to 9 days
  old) reach the page. A day is published only with at least 3 installs from at least 2 distinct networks.
  The cron then refreshes alerts, writes the public summary into a one-row `snapshot` table (page views read
  only that row), and prunes rate-limit bookkeeping and samples older than 90 days. D1 batches are kept at
  ≤ 50 statements.
- Weight score per sample, used for the trend chart and alerts: `output + 0.2·input + 0.25·cache_write +
  0.02·cache_read` (API price ratios). Only samples where one model has ≥ 90% of the weight are used, so a
  series is tool + plan + window + model.
- Change detection: compare the median of the last 3 days with the 14 days before. Alert when it moves
  more than 15% and both periods have at least 5 distinct installs on 5 distinct networks. Alerts are stored with their start date
  and cleared when the condition no longer holds for 3 days.
- Public page (same Worker): cards per tool + plan + window, each with today's "1% ≈" breakdown, a 90-day
  chart and reporter count. A red banner across the top for each active alert, e.g. "Claude Max 5x: 5-hour
  limit appears ~22% smaller since Dec 8 (31 reporters)". An About page explains the method and its biases.
- Public feeds: `GET /api/summary.json` and `GET /feed.xml` (RSS of alerts).

## Error handling

- Offline / server down → samples stay queued, retried later; nothing lost.
- Log format changes → unknown lines skipped and counted; the collector keeps running.
- The status line wrapper must never break or slow Claude Code: on any failure it falls back to the
  original command's output.
- Server rejects bad samples one by one: a batch with some bad samples is still stored (200 with
  `rejected`, which the sender logs in one line with the count and the first error). The sender drops a batch
  after a 400 (logged) and retries on 429 and 5xx.

## Testing

- Collector: unit tests with recorded log fixtures for both tools: a clean 1% step, a window reset, a 2%
  jump, a step with too few local tokens, unknown line shapes, status line wrapper fallback.
- Server: tests for validation, rate limits, median aggregation, alert detection, run with a local D1
  (Wrangler / Miniflare).
- One end-to-end run with real data from the author's machine before launch.

## Setup from scratch (part of the plan)

GitHub account/repo (public), Cloudflare account, Wrangler login, D1 database creation, Worker deploy,
npm account and first publish of `watcherator` (name availability checked first).
