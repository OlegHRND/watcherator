import { spawnSync } from 'node:child_process';
import { readJson, writeJson, appendJsonl } from './jsonfile.js';
import { levelOf, levelChanged, isStaleDrop } from './store.js';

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
    // another session's stale lower value: a real drop only happens on a reset (unknown resets count as one)
    if (last[window] && isStaleDrop(last[window].level, last[window].resetsAt, level, resetsAt)) continue;
    appendJsonl(p.claudePct, { ts: now, window, pct: x.used_percentage, resetsAt });
    last[window] = { level, resetsAt };
    written++;
  }
  if (written) writeJson(p.claudePctLast, last);
  return written;
}

// Claude Code runs status line commands through bash on Windows (Git Bash) and sh elsewhere.
export function runOriginal(command, input, platform = process.platform, spawn = spawnSync) {
  const opts = { input, encoding: 'utf8', timeout: 3000, windowsHide: true };
  let r = spawn(platform === 'win32' ? 'bash' : '/bin/sh', ['-c', command], opts);
  // only when bash is missing; never re-run a command that timed out
  if (platform === 'win32' && r.error?.code === 'ENOENT') r = spawn(command, { ...opts, shell: true });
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
