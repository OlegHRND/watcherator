import fs from 'node:fs';
import path from 'node:path';
import { KEEP_MS, VERSION } from './constants.js';
import { readJson, writeJson, appendJsonl, logLine } from './jsonfile.js';
import { detectTools } from './detect.js';
import { readNewLines, listJsonl } from './tail.js';
import { parseClaudeLine, parseReadingLine, parseClaudeEventLine, parseClaudeUsageLine } from './claude-reader.js';
import { parseCodexLine } from './codex-reader.js';
import { mergeEvents, prune, levelOf, levelChanged, isStaleDrop } from './store.js';
import { buildSamples } from './sampler.js';
import { filterLow } from './outside.js';
import { flush } from './sender.js';
import { isSupportedPlan, modelFits } from './supported.js';
import { checkVsCode, smokeTest } from './vscode-setup.js';

const LOCK_MAX_AGE_MS = 10 * 60 * 1000;
export const EVENTS_ROTATE_BYTES = 5 * 1024 * 1024;

// Readings the launcher captured. Each running chat writes its own events, so a lower level in the same
// window is another chat's stale value: skipped like in the status line. Token totals of headless runs
// without a transcript come from the same file.
function ingestClaudeEvents(p, state, data, rotateBytes) {
  const entry = state.files[p.claudeEvents] ?? { offset: 0, last: {} };
  const usage = [];
  const take = (lines) => {
    for (const line of lines) {
      usage.push(...parseClaudeUsageLine(line));
      for (const r of parseClaudeEventLine(line)) {
        const level = levelOf(r.pct);
        const prev = entry.last[r.window];
        if (!levelChanged(prev, level, r.resetsAt)) continue;
        if (prev && isStaleDrop(prev.level, prev.resetsAt, level, r.resetsAt)) continue;
        entry.last[r.window] = { level, resetsAt: r.resetsAt };
        data.readings.push(r);
      }
    }
  };
  const read = readNewLines(p.claudeEvents, entry.offset);
  take(read.lines);
  entry.offset = read.offset;
  // keep the file small: once fully read and over the limit, move it aside (a locked file waits for the next tick)
  try {
    if (entry.offset >= rotateBytes && fs.statSync(p.claudeEvents).size === entry.offset) {
      fs.renameSync(p.claudeEvents, p.claudeEventsOld);
      // a line a launcher appended between the check and the rename
      take(readNewLines(p.claudeEventsOld, entry.offset).lines);
      entry.offset = 0;
    }
  } catch {
    // try again next tick
  }
  state.files[p.claudeEvents] = entry;
  data.events = mergeEvents(data.events, usage);
}

function ingestClaude(p, state, data, now, seen, rotateBytes) {
  const incoming = [];
  for (const file of listJsonl(path.join(p.claudeDir, 'projects'), { since: now - KEEP_MS })) {
    seen.add(file);
    const { lines, offset } = readNewLines(file, state.files[file]?.offset ?? 0);
    state.files[file] = { offset };
    for (const line of lines) {
      const e = parseClaudeLine(line);
      if (e) incoming.push(e);
    }
  }
  data.events = mergeEvents(data.events, incoming);
  seen.add(p.claudePct);
  const { lines, offset } = readNewLines(p.claudePct, state.files[p.claudePct]?.offset ?? 0);
  state.files[p.claudePct] = { offset };
  for (const line of lines) {
    const r = parseReadingLine(line);
    if (r) data.readings.push(r);
  }
  ingestClaudeEvents(p, state, data, rotateBytes);
}

function ingestCodex(p, state, data, now, seen) {
  for (const file of listJsonl(path.join(p.codexDir, 'sessions'), { since: now - KEEP_MS })) {
    seen.add(file);
    const entry = state.files[file] ?? { offset: 0, ctx: {} };
    const { lines, offset } = readNewLines(file, entry.offset);
    for (const line of lines) {
      const r = parseCodexLine(line, entry.ctx);
      if (!r) continue;
      if (r.event) data.events.push(r.event);
      for (const reading of r.readings) {
        // de-duplicate within this file only; the sampler sorts all readings by time
        const level = levelOf(reading.pct);
        entry.ctx.last ??= {};
        if (!levelChanged(entry.ctx.last[reading.window], level, reading.resetsAt)) continue;
        entry.ctx.last[reading.window] = { level, resetsAt: reading.resetsAt };
        data.readings.push(reading);
      }
    }
    state.files[file] = { offset, ctx: entry.ctx };
  }
}

// Atomic create; a lock older than LOCK_MAX_AGE_MS is a crashed run and is replaced once.
function acquireLock(p) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      fs.writeFileSync(p.lock, String(process.pid), { flag: 'wx' });
      return true;
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      try {
        if (Date.now() - fs.statSync(p.lock).mtimeMs < LOCK_MAX_AGE_MS) return false;
        fs.rmSync(p.lock, { force: true });
      } catch {
        // vanished meanwhile: try again
      }
    }
  }
  return false;
}

function releaseLock(p) {
  try {
    if (fs.readFileSync(p.lock, 'utf8') === String(process.pid)) fs.rmSync(p.lock, { force: true });
  } catch {
    // already gone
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

export async function tick({ p, now = Date.now(), fetchImpl = fetch, rotateBytes = EVENTS_ROTATE_BYTES, smoke = smokeTest }) {
  const config = readJson(p.config, null);
  if (!config) throw new Error('Watcherator is not installed. Run: npx github:OlegHRND/watcherator install');
  fs.mkdirSync(p.root, { recursive: true });
  if (!acquireLock(p)) return { skipped: true, queued: 0, sent: 0 };
  try {
    try {
      if (checkVsCode({ p, config, now, smoke, log: (m) => logLine(p, m) }).changed) writeJson(p.config, config);
    } catch (e) {
      logLine(p, `VS Code check failed: ${e.message}`);
    }
    const state = readJson(p.state, null) ?? { files: {}, lastEnded: {}, data: {} };
    const queued = [];
    const seen = new Set();
    const scanned = [];
    for (const { tool, planKey } of detectTools(p)) {
      if (!isSupportedPlan(planKey)) continue;
      scanned.push(tool === 'claude' ? path.join(p.claudeDir, 'projects') : path.join(p.codexDir, 'sessions'));
      const data = (state.data[tool] ??= { events: [], readings: [] });
      if (tool === 'claude') ingestClaude(p, state, data, now, seen, rotateBytes);
      else ingestCodex(p, state, data, now, seen);
      data.events = prune(data.events, now);
      data.readings = prune(data.readings, now);
      // models the server would not accept never leave the PC, and their tokens do not count
      const events = data.events.filter((e) => modelFits(tool, e.model));
      for (const window of ['5h', '7d']) {
        const key = `${tool}:${window}`;
        const fresh = buildSamples({
          readings: data.readings.filter((r) => r.window === window),
          events,
        }).filter((s) => s.endedAt > (state.lastEnded[key] ?? 0));
        // far fewer tokens than this install's usual: unseen use probably moved the limit too
        const { kept, dropped } = filterLow(fresh, (state.history ??= {}), `${planKey}:${window}`);
        if (dropped.length) logLine(p, `${key}: ${dropped.length} sample(s) dropped, far below the usual (use elsewhere?)`);
        for (const s of kept) queued.push(toPayload(config, tool, planKey, window, s));
        if (fresh.length) state.lastEnded[key] = fresh.at(-1).endedAt;
      }
    }
    // Forget only files that are gone from a session dir scanned in this tick. Offsets of a tool not
    // detected this time are kept, or its files would be read again from the start later.
    const inScanned = (file) => scanned.some((dir) => file.startsWith(dir + path.sep));
    for (const file of Object.keys(state.files)) if (!seen.has(file) && inScanned(file)) delete state.files[file];
    for (const sample of queued) appendJsonl(p.queue, sample);
    state.lastTickAt = now;
    writeJson(p.state, state, { pretty: false });
    const endpoint = process.env.WATCHERATOR_ENDPOINT || config.endpoint;
    const result = await flush({ p, endpoint, fetchImpl, log: (m) => logLine(p, m) });
    return { queued: queued.length, ...result };
  } finally {
    releaseLock(p);
  }
}
