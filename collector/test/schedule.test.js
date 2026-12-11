import { test } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { scheduleActions, unscheduleActions, applyActions } from '../src/schedule.js';

const p = { root: '/h/.watcherator', home: '/h' };

test('windows: hidden VBS launcher + schtasks every 5 minutes', () => {
  const a = scheduleActions({ platform: 'win32', p, bin: 'C:\\w\\bin\\watcherator.js', node: 'C:\\node.exe' });
  assert.equal(a[0].type, 'write');
  assert.match(a[0].content, /"""C:\\node\.exe"" ""C:\\w\\bin\\watcherator\.js"" tick", 0, False/);
  assert.deepEqual(a[1].args.slice(0, 8), ['/Create', '/F', '/SC', 'MINUTE', '/MO', '5', '/TN', 'Watcherator']);
});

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
