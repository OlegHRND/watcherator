import fs from 'node:fs';
import path from 'node:path';

export const MAX_READ_BYTES = 32 * 1024 * 1024;

// Reads at most maxBytes per call; if more is waiting, the next call continues where this one stopped.
export function readNewLines(file, offset = 0, maxBytes = MAX_READ_BYTES) {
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
    const buf = Buffer.alloc(Math.min(size - offset, maxBytes));
    fs.readSync(fd, buf, 0, buf.length, offset);
    const lastNewline = buf.lastIndexOf(0x0a);
    if (lastNewline === -1) {
      // a line longer than the chunk can never complete: skip the chunk
      if (size - offset > maxBytes) return { lines: [], offset: offset + buf.length };
      return { lines: [], offset };
    }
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
