// The program VS Code's Claude extension starts instead of Claude (setting claudeCode.claudeProcessWrapper),
// on macOS and Linux; Windows uses win/claude-wrapper.cs. It runs Claude unchanged and copies each
// rate_limit_event line of its output to claude-events.jsonl. A headless run that keeps no session file
// (--no-session-persistence) leaves no transcript, so for it the per-model token totals of its final result
// line ("modelUsage", numbers only, never the answer) are appended too. Capture code must never break Claude.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const MAX_LINE = 1024 * 1024;
const MARK = '"type":"rate_limit_event"';
const RESULT_MARK = '"type":"result"';
export const NO_TRANSCRIPT_FLAG = '--no-session-persistence';
const SIGNALS = ['SIGTERM', 'SIGINT', 'SIGHUP'];

const realOrResolved = (file) => {
  try {
    return fs.realpathSync(file);
  } catch {
    return path.resolve(file);
  }
};
const samePath = (a, b) => realOrResolved(a).toLowerCase() === realOrResolved(b).toLowerCase();

// What to run: the user's previous wrapper (first line of claude-wrapper.next) with all args, or the bundled
// Claude. The previous wrapper is skipped when it is our own launcher, or when we already run inside our own
// chain (WATCHERATOR_WRAPPED is set), so the launcher can never start itself over and over.
export function chainTarget(dir, argv, env = process.env) {
  let next = '';
  if (!env.WATCHERATOR_WRAPPED) {
    try {
      next = fs.readFileSync(path.join(dir, 'claude-wrapper.next'), 'utf8').split(/\r?\n/)[0].trim();
    } catch {
      // no previous wrapper
    }
    if (next && ['claude-wrapper', 'claude-wrapper.exe'].some((n) => samePath(next, path.join(dir, n)))) next = '';
  }
  return next ? { cmd: next, args: argv } : { cmd: argv[0], args: argv.slice(1) };
}

// The text that tells two events apart (not their uuid/session id).
export function eventKey(line) {
  const a = line.indexOf('"unifiedWindows"');
  const b = a === -1 ? -1 : line.indexOf('"uuid"', a);
  return b === -1 ? line : line.slice(a, b);
}

// Returns push(chunk): collects lines (up to maxLine bytes; longer ones are dropped) and appends each new
// rate_limit_event to file as {"ts":..,"event":<line>}. With usage, a result line's modelUsage is appended
// as {"ts":..,"modelUsage":{..}}.
export function createCapture(file, { now = Date.now, maxLine = MAX_LINE, usage = false } = {}) {
  let parts = [];
  let len = 0;
  let over = false;
  let lastKey = null;
  const check = (buf) => {
    try {
      const line = buf.toString('utf8').replace(/\r$/, '');
      if (usage && line.includes(RESULT_MARK)) {
        const mu = JSON.parse(line)?.modelUsage;
        if (mu && typeof mu === 'object') fs.appendFileSync(file, `{"ts":${now()},"modelUsage":${JSON.stringify(mu)}}\n`);
        return;
      }
      if (!line.includes(MARK)) return;
      const key = eventKey(line);
      if (key === lastKey) return;
      fs.appendFileSync(file, `{"ts":${now()},"event":${line}}\n`);
      lastKey = key;
    } catch {
      // ignore
    }
  };
  return (chunk) => {
    try {
      let start = 0;
      for (;;) {
        const nl = chunk.indexOf(0x0a, start);
        const end = nl === -1 ? chunk.length : nl;
        if (!over && end > start) {
          if (len + end - start > maxLine) {
            over = true;
            parts = [];
            len = 0;
          } else {
            parts.push(chunk.subarray(start, end));
            len += end - start;
          }
        }
        if (nl === -1) return;
        if (!over && len) check(Buffer.concat(parts, len));
        parts = [];
        len = 0;
        over = false;
        start = nl + 1;
      }
    } catch {
      // ignore
    }
  };
}

export function run({ argv, dir, stdout = process.stdout, stderr = process.stderr, spawnImpl = spawn }) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (r) => {
      if (settled) return;
      settled = true;
      for (const [sig, fn] of handlers) process.off(sig, fn);
      resolve(r);
    };
    const handlers = [];
    const { cmd, args } = chainTarget(dir, argv);
    if (!cmd) {
      stderr.write('claude-wrapper: no program to run\n');
      return done({ code: 1, signal: null });
    }
    let child;
    try {
      child = spawnImpl(cmd, args, { stdio: ['inherit', 'pipe', 'inherit'], env: { ...process.env, WATCHERATOR_WRAPPED: '1' } });
    } catch (e) {
      stderr.write(`claude-wrapper: could not start ${cmd}: ${e.message}\n`);
      return done({ code: 1, signal: null });
    }
    child.on('error', (e) => {
      stderr.write(`claude-wrapper: could not start ${cmd}: ${e.message}\n`);
      done({ code: 1, signal: null });
    });
    const capture = createCapture(path.join(dir, 'claude-events.jsonl'), { usage: argv.includes(NO_TRANSCRIPT_FLAG) });
    child.stdout.on('data', (chunk) => {
      // forward first, then look at it
      if (!stdout.write(chunk)) {
        child.stdout.pause();
        stdout.once('drain', () => child.stdout.resume());
      }
      capture(chunk);
    });
    for (const sig of SIGNALS) {
      const fn = () => {
        try {
          child.kill(sig);
        } catch {
          // already gone
        }
      };
      try {
        process.on(sig, fn);
        handlers.push([sig, fn]);
      } catch {
        // signal not supported here
      }
    }
    child.on('close', (code, signal) => done({ code, signal }));
    // a grandchild may keep the pipe open after Claude exits: give the last bytes a moment, then stop
    child.on('exit', (code, signal) => setTimeout(() => done({ code, signal }), 2000));
  });
}

export async function main({ argv = process.argv.slice(2), dir } = {}) {
  process.stdout.on('error', () => {});
  const { code, signal } = await run({ argv, dir });
  // let the last bytes reach the pipe before exiting
  process.stdout.write('', () => {
    if (signal) {
      try {
        process.kill(process.pid, signal);
      } catch {
        // fall through
      }
    }
    process.exit(signal ? 128 + (os.constants.signals[signal] ?? 1) : code ?? 1);
  });
}

// Run by the launcher script ~/.watcherator/claude-wrapper as: node claude-wrapper.js <dir> <bundledClaude> <args...>
const self = fileURLToPath(import.meta.url);
const isMain = () => {
  try {
    return !!process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(self);
  } catch {
    return false;
  }
};
if (isMain()) main({ argv: process.argv.slice(3), dir: process.argv[2] });
