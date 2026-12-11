import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const xml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const systemd = (s) => String(s).replace(/%/g, '%%');
const plistPath = (home) => path.join(home, 'Library', 'LaunchAgents', 'com.watcherator.tick.plist');
const systemdDir = (home) => path.join(home, '.config', 'systemd', 'user');

export function scheduleActions({ platform, p, bin, node = process.execPath }) {
  if (platform === 'win32') {
    const vbs = path.join(p.root, 'tick-hidden.vbs');
    return [
      // Windows Script Host reads ANSI unless the file is UTF-16LE with a BOM
      { type: 'write', file: vbs, encoding: 'utf16le', content: `\uFEFFCreateObject("WScript.Shell").Run """${node}"" ""${bin}"" tick", 0, False\r\n` },
      { type: 'exec', cmd: 'schtasks', args: ['/Create', '/F', '/SC', 'MINUTE', '/MO', '5', '/TN', 'Watcherator', '/TR', `wscript.exe "${vbs}"`] },
    ];
  }
  if (platform === 'darwin') {
    const file = plistPath(p.home);
    const content = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>com.watcherator.tick</string>
  <key>ProgramArguments</key><array><string>${xml(node)}</string><string>${xml(bin)}</string><string>tick</string></array>
  <key>StartInterval</key><integer>300</integer>
  <key>RunAtLoad</key><true/>
</dict></plist>
`;
    return [
      { type: 'write', file, content },
      { type: 'exec', cmd: 'launchctl', args: ['unload', file], ignoreErrors: true },
      { type: 'exec', cmd: 'launchctl', args: ['load', '-w', file] },
    ];
  }
  const dir = systemdDir(p.home);
  return [
    { type: 'write', file: path.join(dir, 'watcherator.service'), content: `[Unit]\nDescription=Watcherator collection pass\n\n[Service]\nType=oneshot\nExecStart="${systemd(node)}" "${systemd(bin)}" tick\n` },
    { type: 'write', file: path.join(dir, 'watcherator.timer'), content: `[Unit]\nDescription=Run Watcherator every 5 minutes\n\n[Timer]\nOnBootSec=2min\nOnUnitActiveSec=5min\n\n[Install]\nWantedBy=timers.target\n` },
    { type: 'exec', cmd: 'systemctl', args: ['--user', 'daemon-reload'] },
    { type: 'exec', cmd: 'systemctl', args: ['--user', 'enable', '--now', 'watcherator.timer'] },
  ];
}

export function unscheduleActions({ platform, p }) {
  if (platform === 'win32') return [{ type: 'exec', cmd: 'schtasks', args: ['/Delete', '/F', '/TN', 'Watcherator'], ignoreErrors: true }];
  if (platform === 'darwin') {
    const file = plistPath(p.home);
    return [
      { type: 'exec', cmd: 'launchctl', args: ['unload', file], ignoreErrors: true },
      { type: 'remove', file },
    ];
  }
  const dir = systemdDir(p.home);
  return [
    { type: 'exec', cmd: 'systemctl', args: ['--user', 'disable', '--now', 'watcherator.timer'], ignoreErrors: true },
    { type: 'remove', file: path.join(dir, 'watcherator.timer') },
    { type: 'remove', file: path.join(dir, 'watcherator.service') },
  ];
}

const defaultRun = (cmd, args) => execFileSync(cmd, args, { stdio: 'ignore', windowsHide: true });

export function applyActions(actions, run = defaultRun) {
  for (const a of actions) {
    if (a.type === 'write') {
      fs.mkdirSync(path.dirname(a.file), { recursive: true });
      fs.writeFileSync(a.file, a.content, a.encoding);
    } else if (a.type === 'remove') {
      fs.rmSync(a.file, { force: true });
    } else {
      try {
        run(a.cmd, a.args);
      } catch (e) {
        if (!a.ignoreErrors) throw e;
      }
    }
  }
}
