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
