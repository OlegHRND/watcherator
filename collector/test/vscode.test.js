import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseJsonc, readWrapperSetting, setWrapperSetting, restoreWrapperSetting, KEY } from '../src/vscode.js';

const tmpFile = (text) => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'wtr-vs-')), 'settings.json');
  if (text !== undefined) fs.writeFileSync(file, text);
  return file;
};
const WRAP = 'C:\\Users\\x\\.watcherator\\claude-wrapper.exe';

const JSONC = `{
    // editor
    "editor.fontSize": 14, /* inline "x": 1, */
    "url": "http://example.com/a//b", // not a comment inside the string
    "nested": { "claudeCode.claudeProcessWrapper": "not top level", "list": [1, 2,], },
    "quote": "a \\" // b",
}
`;

test('parseJsonc strips comments and trailing commas, not inside strings', () => {
  const o = parseJsonc(JSONC);
  assert.equal(o['editor.fontSize'], 14);
  assert.equal(o.url, 'http://example.com/a//b');
  assert.deepEqual(o.nested.list, [1, 2]);
  assert.equal(o.quote, 'a " // b');
  assert.equal(parseJsonc('\uFEFF{"a": 1}').a, 1);
  assert.throws(() => parseJsonc('{ "a": '));
});

test('JSONC file: set then restore gives the byte-identical original', () => {
  const file = tmpFile(JSONC);
  const r = setWrapperSetting(file, WRAP);
  assert.equal(r.ok, true);
  assert.equal(r.previous, null);
  const text = fs.readFileSync(file, 'utf8');
  assert.ok(text.startsWith(`{\n    "${KEY}": ${JSON.stringify(WRAP)},\n    // editor`), text);
  assert.equal(readWrapperSetting(file).value, WRAP);
  assert.equal(parseJsonc(text).nested[KEY], 'not top level');
  assert.equal(fs.readFileSync(`${file}.watcherator-backup`, 'utf8'), JSONC);
  restoreWrapperSetting(file, null, WRAP);
  assert.equal(fs.readFileSync(file, 'utf8'), JSONC);
});

test('existing value: set replaces only the value, restore brings it back', () => {
  const before = `{\r\n  "a": true,\r\n  "${KEY}": "D:\\\\tools\\\\mine.exe", // keep\r\n  "b": [1]\r\n}`;
  const file = tmpFile(before);
  const r = setWrapperSetting(file, WRAP);
  assert.equal(r.previous, 'D:\\tools\\mine.exe');
  assert.equal(fs.readFileSync(file, 'utf8'), before.replace('"D:\\\\tools\\\\mine.exe"', JSON.stringify(WRAP)));
  restoreWrapperSetting(file, r.previous, WRAP);
  assert.equal(fs.readFileSync(file, 'utf8'), before);
});

test('empty object and a missing file', () => {
  const file = tmpFile('{}');
  setWrapperSetting(file, WRAP);
  assert.equal(readWrapperSetting(file).value, WRAP);
  restoreWrapperSetting(file, null, WRAP);
  assert.equal(fs.readFileSync(file, 'utf8'), '{}');

  const missing = tmpFile();
  assert.equal(setWrapperSetting(missing, WRAP).ok, true);
  assert.equal(fs.readFileSync(missing, 'utf8'), `{\n  "${KEY}": ${JSON.stringify(WRAP)}\n}\n`);
  restoreWrapperSetting(missing, null, WRAP);
  assert.deepEqual(parseJsonc(fs.readFileSync(missing, 'utf8')), {});
});

test('last entry without a trailing comma is removed cleanly', () => {
  const file = tmpFile(`{"a": 1, "${KEY}": "${WRAP.replace(/\\/g, '\\\\')}"}`);
  restoreWrapperSetting(file, null, WRAP);
  assert.equal(fs.readFileSync(file, 'utf8'), '{"a": 1}');
});

test('an unparseable file is skipped and nothing is written', () => {
  const bad = '{ "a": 1 // no end\n';
  const file = tmpFile(bad);
  const r = setWrapperSetting(file, WRAP);
  assert.equal(r.ok, false);
  assert.match(r.reason, /settings\.json/);
  assert.equal(fs.readFileSync(file, 'utf8'), bad);
  assert.ok(!fs.existsSync(`${file}.watcherator-backup`));
});

test('restore leaves a value the user changed since', () => {
  const file = tmpFile(`{ "${KEY}": "other" }`);
  restoreWrapperSetting(file, null, WRAP);
  assert.equal(readWrapperSetting(file).value, 'other');
});

test('one-line object: set then restore gives the original', () => {
  const before = '{"a": 1}';
  const file = tmpFile(before);
  setWrapperSetting(file, WRAP);
  assert.equal(readWrapperSetting(file).value, WRAP);
  restoreWrapperSetting(file, null, WRAP);
  assert.equal(fs.readFileSync(file, 'utf8'), before);
});

test('settings.json is replaced in one step (temp file + rename), with no temp file left', () => {
  const before = '{"a": 1}';
  const file = tmpFile(before);
  // a hard link still sees the old bytes only if the file was replaced, not rewritten in place
  const link = path.join(path.dirname(file), 'link.json');
  fs.linkSync(file, link);
  setWrapperSetting(file, WRAP);
  assert.equal(readWrapperSetting(file).value, WRAP);
  assert.equal(fs.readFileSync(link, 'utf8'), before);
  assert.deepEqual(fs.readdirSync(path.dirname(file)).sort(), ['link.json', 'settings.json', 'settings.json.watcherator-backup']);
});

test('a symlinked settings.json stays a symlink; its target is updated', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wtr-vs-'));
  const target = path.join(dir, 'dotfiles-settings.json');
  fs.writeFileSync(target, '{"a": 1}');
  const file = path.join(dir, 'settings.json');
  try {
    fs.symlinkSync(target, file, 'file');
  } catch {
    return t.skip('cannot create symlinks here');
  }
  setWrapperSetting(file, WRAP);
  assert.ok(fs.lstatSync(file).isSymbolicLink());
  assert.equal(readWrapperSetting(target).value, WRAP);
});
