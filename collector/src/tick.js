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
  for (const file of listJsonl(path.join(p.codexDir, 'sessions'), { since: now - KEEP_MS })) {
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
