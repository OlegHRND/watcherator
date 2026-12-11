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

test('writeJson can write compact JSON', () => {
  const f = path.join(tmp(), 'a.json');
  writeJson(f, { a: [1, 2] }, { pretty: false });
  assert.equal(fs.readFileSync(f, 'utf8'), '{"a":[1,2]}\n');
});
