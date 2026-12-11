import { test } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { scheduleActions, unscheduleActions, applyActions } from '../src/schedule.js';

const p = { root: '/h/.watcherator', home: '/h' };

const winP = { root: 'C:\\h\\.watcherator', home: 'C:\\h' };
const NOW = new Date(2026, 11, 11, 9, 5, 7).getTime();
const winActions = (over = {}) => scheduleActions({ platform: 'win32', p: winP, bin: 'C:\\w\\bin\\watcherator.js', node: 'C:\\node.exe', now: NOW, ...over });
const tag = (xmlText, name) => xmlText.match(new RegExp(`<${name}>([^<]*)</${name}>`))?.[1];

test('windows: hidden VBS launcher, task XML, and schtasks /XML', () => {
  const a = winActions();
  assert.equal(a[0].type, 'write');
  assert.match(a[0].content, /"""C:\\node\.exe"" ""C:\\w\\bin\\watcherator\.js"" tick", 0, False/);
  assert.equal(a[1].type, 'write');
  assert.equal(a[1].file, path.join(winP.root, 'task.xml'));
  assert.deepEqual(a[2], { type: 'exec', cmd: 'schtasks', args: ['/Create', '/F', '/TN', 'Watcherator', '/XML', a[1].file] });
});

test('windows task XML: every 5 minutes on battery too, one instance, 10 minute limit, wscript action', () => {
  const x = winActions()[1].content;
  assert.match(x, /^\uFEFF<\?xml version="1\.0" encoding="UTF-16"\?>/);
  assert.match(x, /<Task version="1\.2" xmlns="http:\/\/schemas\.microsoft\.com\/windows\/2004\/02\/mit\/task">/);
  assert.match(x, /<TimeTrigger>\s*<Repetition>\s*<Interval>PT5M<\/Interval>\s*<StopAtDurationEnd>false<\/StopAtDurationEnd>\s*<\/Repetition>/);
  assert.doesNotMatch(x, /<Duration>/);
  assert.equal(tag(x, 'StartBoundary'), '2026-12-11T09:05:07');
  assert.equal(tag(x, 'DisallowStartIfOnBatteries'), 'false');
  assert.equal(tag(x, 'StopIfGoingOnBatteries'), 'false');
  assert.equal(tag(x, 'MultipleInstancesPolicy'), 'IgnoreNew');
  assert.equal(tag(x, 'ExecutionTimeLimit'), 'PT10M');
  assert.equal(tag(x, 'LogonType'), 'InteractiveToken');
  assert.equal(tag(x, 'RunLevel'), 'LeastPrivilege');
  assert.equal(tag(x, 'Command'), 'wscript.exe');
  assert.equal(tag(x, 'Arguments'), '"C:\\h\\.watcherator\\tick-hidden.vbs"');
});

test('windows task XML escapes the paths and is well-formed', () => {
  const p2 = { root: 'C:\\Users\\A&B <x>\\.watcherator', home: 'C:\\Users\\A&B <x>' };
  const [, task] = scheduleActions({ platform: 'win32', p: p2, bin: 'C:\\w\\bin\\watcherator.js', node: 'C:\\node.exe', now: NOW });
  assert.equal(tag(task.content, 'Arguments'), '"C:\\Users\\A&amp;B &lt;x&gt;\\.watcherator\\tick-hidden.vbs"');
  assert.deepEqual(wellFormed(task.content), []);
});

test('windows task XML file is UTF-16LE with a BOM and parses as XML', { skip: process.platform !== 'win32' }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wtr-'));
  const p2 = { root: path.join(dir, 'A&B'), home: dir };
  const actions = scheduleActions({ platform: 'win32', p: p2, bin: 'C:\\w\\bin\\watcherator.js', node: 'C:\\node.exe', now: NOW });
  applyActions(actions.filter((a) => a.type === 'write'), () => {});
  const buf = fs.readFileSync(actions[1].file);
  assert.deepEqual([...buf.subarray(0, 2)], [0xff, 0xfe]);
  // parse with .NET's XML reader (no task is registered)
  const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    `$x = New-Object System.Xml.XmlDocument; $x.Load($env:WTR_XML); $ns = New-Object System.Xml.XmlNamespaceManager($x.NameTable); $ns.AddNamespace('t', 'http://schemas.microsoft.com/windows/2004/02/mit/task'); $x.SelectSingleNode('//t:Exec/t:Arguments', $ns).InnerText`],
  { encoding: 'utf8', env: { ...process.env, WTR_XML: actions[1].file } });
  assert.equal(out.trim(), `"${path.join(p2.root, 'tick-hidden.vbs')}"`);
});

// Tiny well-formedness check: tags balance and every & starts an entity.
function wellFormed(text) {
  const problems = [];
  const body = text.replace(/^\uFEFF<\?xml[^>]*\?>/, '');
  if (/&(?!(amp|lt|gt|quot|apos);)/.test(body)) problems.push('bare &');
  const stack = [];
  for (const [, close, name, self] of body.matchAll(/<(\/?)([A-Za-z][\w:.-]*)[^>]*?(\/?)>/g)) {
    if (self) continue;
    if (!close) stack.push(name);
    else if (stack.pop() !== name) problems.push(`unbalanced ${name}`);
  }
  if (stack.length) problems.push(`unclosed ${stack.join(',')}`);
  const text2 = body.replace(/<[^>]*>/g, '');
  if (/[<>]/.test(text2)) problems.push('stray angle bracket');
  return problems;
}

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

test('windows VBS launcher is written as UTF-16LE with a BOM', () => {
  const a = scheduleActions({ platform: 'win32', p, bin: 'C:\\w\\bin\\watcherator.js', node: 'C:\\node.exe' });
  assert.equal(a[0].encoding, 'utf16le');
  assert.ok(a[0].content.startsWith('\uFEFF'));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wtr-'));
  const file = path.join(dir, 'Zoë', 'x.vbs');
  applyActions([{ ...a[0], file, content: '\uFEFFé' }], () => {});
  const buf = fs.readFileSync(file);
  assert.deepEqual([...buf.subarray(0, 2)], [0xff, 0xfe]);
  assert.equal(buf.subarray(2).toString('utf16le'), 'é');
});

test('systemd ExecStart escapes percent signs', () => {
  const a = scheduleActions({ platform: 'linux', p, bin: '/w/100%/bin/watcherator.js', node: '/usr/bin/node' });
  assert.match(a[0].content, /ExecStart="\/usr\/bin\/node" "\/w\/100%%\/bin\/watcherator\.js" tick/);
});
