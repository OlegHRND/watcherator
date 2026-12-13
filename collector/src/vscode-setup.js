// Claude in VS Code: the extension never runs the status line, so Watcherator puts its own launcher in the
// extension's claudeCode.claudeProcessWrapper setting. The launcher runs Claude unchanged and copies its
// rate_limit_event lines to claude-events.jsonl (read by tick).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { readWrapperSetting, setWrapperSetting, restoreWrapperSetting, KEY } from './vscode.js';
import { cscPath, compileLauncher, sourceHash, LAUNCHER_SOURCE } from './launcher.js';

export const ON = 'VS Code: Claude limit readings on (takes effect in new Claude chats)';
const skipped = (why) => `VS Code: skipped (${why})`;
// Shown before turning capture on (install --vscode) and in the help.
export const DISCLOSURE = `Turning this on changes how the Claude extension behaves while it is on:
- new chats start in 'default' permission mode (your configured default mode is ignored)
- Claude can't read your VS Code terminal output
- you can't delete old chat sessions
- closing VS Code ends chats abruptly
These are the extension's own rules for any process wrapper. Turn it off any time with: npx github:OlegHRND/watcherator vscode off`;
export const HINT = "Claude in VS Code: run 'npx github:OlegHRND/watcherator install --vscode' to also measure it (see the side effects first)";
export const NOT_FOUND = skipped('VS Code with the Claude extension was not found');
export const CANNOT_RUN = 'the launcher could not run on this PC (maybe blocked by security software)';
const isLocked = (e) => ['EBUSY', 'EPERM', 'EACCES'].includes(e?.code);

export function claudeExtensionInstalled(p) {
  try {
    return fs.readdirSync(p.vscodeExtDir).some((n) => n.toLowerCase().startsWith('anthropic.claude-code-'));
  } catch {
    return false;
  }
}

// VS Code with the Claude extension: its user settings folder exists and the extension is installed.
export const vscodePresent = (p) => fs.existsSync(path.dirname(p.vscodeSettings)) && claudeExtensionInstalled(p);

const samePath = (a, b) => {
  try {
    return path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
  } catch {
    return false;
  }
};

// Our launcher, in any spelling: the recorded value, this install's launcher files, or the usual location.
const isOurs = (value, config, p) =>
  typeof value === 'string' && value.trim() !== '' &&
  (value === config.vscodeWrapper || samePath(value, p.wrapperExe) || samePath(value, p.wrapperScript) ||
    /[\\/]\.watcherator[\\/]claude-wrapper(\.exe)?$/i.test(value.trim()));

function readNext(p) {
  try {
    return fs.readFileSync(p.wrapperNext, 'utf8').split(/\r?\n/)[0].trim() || null;
  } catch {
    return null;
  }
}

// The user's own wrapper that ours replaced (null: none). Never our own launcher. When config.json lost it
// (originalVsCodeWrapper missing), claude-wrapper.next still holds it.
function originalWrapper(p, config) {
  const recorded = config.originalVsCodeWrapper !== undefined ? config.originalVsCodeWrapper : readNext(p);
  return typeof recorded === 'string' && !isOurs(recorded, config, p) ? recorded : null;
}

const shQuote = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

// The macOS/Linux launcher. Plain sh, so a node upgrade (new Cellar/nvm folder) never breaks it: it tries the
// node found at install, then node on PATH, then the usual places. Without node, or without our app folder
// (mid-reinstall, deleted), it runs Claude directly: no capture, but Claude always works.
export function posixLauncherScript({ app, root, node }) {
  return `#!/bin/sh
# Watcherator launcher for Claude in VS Code (setting claudeCode.claudeProcessWrapper).
app=${shQuote(app)}
root=${shQuote(root)}
node=${shQuote(node)}
if [ -f "$app/src/claude-wrapper.js" ]; then
  if [ ! -x "$node" ]; then
    node=$(command -v node 2>/dev/null) || node=
  fi
  if [ -z "$node" ]; then
    for n in /opt/homebrew/bin/node /usr/local/bin/node /usr/bin/node; do
      if [ -x "$n" ]; then node=$n; break; fi
    done
  fi
  if [ -n "$node" ]; then exec "$node" "$app/src/claude-wrapper.js" "$root" "$@"; fi
fi
exec "$@"
`;
}

// Builds the exe (Windows) or writes the script (macOS/Linux). Returns { file, note }.
function placeLauncher({ p, platform, config, node, csc, compile, rename }) {
  if (platform !== 'win32') {
    fs.writeFileSync(p.wrapperScript, posixLauncherScript({ app: p.app, root: p.root, node }));
    fs.chmodSync(p.wrapperScript, 0o755);
    return { file: p.wrapperScript };
  }
  if (!csc) throw new Error('csc.exe, the compiler that comes with Windows, was not found');
  const installed = path.join(p.app, 'src', 'win', 'claude-wrapper.cs');
  const source = fs.existsSync(installed) ? installed : LAUNCHER_SOURCE;
  const hash = sourceHash(source);
  if (fs.existsSync(p.wrapperExe) && config.vscodeWrapperHash === hash) return { file: p.wrapperExe };
  const tmp = path.join(p.root, `claude-wrapper.${process.pid}.tmp.exe`);
  try {
    compile(tmp, { csc, source });
    try {
      rename(tmp, p.wrapperExe);
    } catch (e) {
      // running chats keep the old exe open: Windows still lets it be renamed, so move it aside
      if (!isLocked(e) || !fs.existsSync(p.wrapperExe)) throw e;
      if (!replaceInUse(p, tmp, rename)) return { file: p.wrapperExe, note: 'restart VS Code to finish updating the Claude launcher' };
    }
  } finally {
    fs.rmSync(tmp, { force: true });
  }
  config.vscodeWrapperHash = hash;
  return { file: p.wrapperExe };
}

// Moves the running exe to claude-wrapper.old-<ms>.exe (removed by a later install or tick) and puts the new
// one in its place. False when that is not possible either.
function replaceInUse(p, tmp, rename) {
  const aside = path.join(p.root, `claude-wrapper.old-${Date.now()}.exe`);
  try {
    rename(p.wrapperExe, aside);
  } catch {
    return false;
  }
  try {
    rename(tmp, p.wrapperExe);
    return true;
  } catch {
    try {
      rename(aside, p.wrapperExe);
    } catch {
      // nothing more to try; the next install builds it again
    }
    return false;
  }
}

// Deletes launchers moved aside by an update once no chat uses them. Failures (still running) are ignored.
export function cleanOldLaunchers(p) {
  let names = [];
  try {
    names = fs.readdirSync(p.root);
  } catch {
    return;
  }
  for (const name of names) {
    if (!/^claude-wrapper\.old-\d+\.exe$/.test(name)) continue;
    try {
      fs.rmSync(path.join(p.root, name), { force: true });
    } catch {
      // still in use
    }
  }
}

// Runs the launcher the way the extension does, with node standing in for Claude: <launcher> <node> -e ...
// It reads claude-wrapper.next, so a previous wrapper in the chain is checked too. ok only when the output is
// exactly "ok" and the exit code 0, within the timeout. Run from a temp folder.
export function smokeTest(file, { node = process.execPath, timeout = 10000 } = {}) {
  let cwd;
  try {
    cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'watcherator-smoke-'));
    const env = { ...process.env };
    delete env.WATCHERATOR_WRAPPED;
    const r = spawnSync(file, [node, '-e', "process.stdout.write('ok')"], { cwd, env, timeout, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    return { ok: !r.error && r.status === 0 && String(r.stdout) === 'ok' };
  } catch {
    return { ok: false };
  } finally {
    if (cwd) fs.rmSync(cwd, { recursive: true, force: true });
  }
}

// Returns the line for the install output, or null when VS Code with the Claude extension is not here.
// Updates config (vscodeWrapper, originalVsCodeWrapper, vscodeWrapperHash) only on success.
export function setupVsCode({ p, platform = process.platform, config, node = process.execPath, csc = cscPath(), compile = compileLauncher, rename = fs.renameSync, smoke = smokeTest }) {
  if (!vscodePresent(p)) return null;
  const current = readWrapperSetting(p.vscodeSettings);
  if (!current.ok) return skipped('VS Code settings.json could not be read, so it was left alone');
  let launcher;
  try {
    launcher = placeLauncher({ p, platform, config, node, csc, compile, rename });
  } catch (e) {
    return skipped(e.message);
  }
  const original = isOurs(current.value, config, p)
    ? originalWrapper(p, config)
    : typeof current.value === 'string' && current.value.trim() ? current.value : null;
  fs.writeFileSync(p.wrapperNext, original ?? '');
  if (!smoke(launcher.file).ok) {
    // a launcher that was on and no longer runs would break Claude in VS Code: turn it off
    if (isOurs(current.value, config, p)) teardownVsCode({ p, config });
    return skipped(CANNOT_RUN);
  }
  const set = setWrapperSetting(p.vscodeSettings, launcher.file);
  if (!set.ok) return skipped(`${set.reason}, so it was left alone`);
  config.vscodeWrapper = launcher.file;
  config.originalVsCodeWrapper = original;
  delete config.vscodeAutoOff;
  return launcher.note ? `${ON}; ${launcher.note}` : ON;
}

// Turns VS Code capture off: restores the setting (or removes the entry) while it holds our launcher, in any
// spelling and even when config.json is gone, then deletes the launcher files. When settings.json cannot be
// read or edited, nothing is deleted and the user is told how to fix it by hand (ok: false); config is then
// left as it was. On success the VS Code fields are removed from config. again: the command to run afterwards.
export function teardownVsCode({ p, config, again = 'npx github:OlegHRND/watcherator vscode off' }) {
  const lines = [];
  const files = [p.wrapperNext, p.wrapperScript, p.wrapperExe];
  const current = readWrapperSetting(p.vscodeSettings);
  const original = originalWrapper(p, config);
  const byHand = () => {
    const back = original ? ` (or set it back to ${JSON.stringify(original)})` : '';
    return `VS Code settings.json could not be read, so Watcherator left it and its Claude launcher in place. To fix it by hand, remove the line "${KEY}" from ${p.vscodeSettings}${back}, then run: ${again}`;
  };
  if (!current.ok) {
    if (config.vscodeWrapper || files.some((file) => fs.existsSync(file))) return { ok: false, lines: [byHand()] };
  } else if (isOurs(current.value, config, p)) {
    const r = restoreWrapperSetting(p.vscodeSettings, original, current.value);
    if (!r.ok) return { ok: false, lines: [byHand()] };
  }
  for (const file of files) {
    try {
      fs.rmSync(file, { force: true });
    } catch (e) {
      if (file === p.wrapperExe && isLocked(e)) lines.push(`The Claude launcher is still used by open VS Code chats; it was left at ${file} (harmless, it is no longer used).`);
    }
  }
  cleanOldLaunchers(p);
  delete config.vscodeWrapper;
  delete config.originalVsCodeWrapper;
  delete config.vscodeWrapperHash;
  return { ok: true, lines };
}

// Each tick: when capture is on, check that the launcher still runs (security software may quarantine it
// later). If it does not, even on a second try, restore the original setting and mark capture off.
export function checkVsCode({ p, config, now = Date.now(), smoke = smokeTest, log = () => {} }) {
  cleanOldLaunchers(p);
  if (!config.vscodeWrapper) return { changed: false };
  if (smoke(config.vscodeWrapper).ok || smoke(config.vscodeWrapper).ok) return { changed: false };
  const r = teardownVsCode({ p, config, again: 'npx github:OlegHRND/watcherator vscode off' });
  if (!r.ok) {
    log(`VS Code launcher could not run; ${r.lines.join(' ')}`);
    return { changed: false };
  }
  config.vscodeAutoOff = { at: now };
  log(`VS Code capture turned off: ${CANNOT_RUN}; the original claudeCode.claudeProcessWrapper setting was restored`);
  return { changed: true };
}

// For show: is capture on, and when did the last VS Code reading arrive.
export function vscodeStatus(p, config) {
  const on = !!config.vscodeWrapper && readWrapperSetting(p.vscodeSettings).value === config.vscodeWrapper;
  let lastTs = null;
  for (const file of [p.claudeEvents, p.claudeEventsOld]) {
    lastTs = lastLineTs(file);
    if (lastTs != null) break;
  }
  return { on, lastTs };
}

function lastLineTs(file) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size;
    const len = Math.min(size, 64 * 1024);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, size - len);
    const lines = buf.toString('utf8').split('\n').filter(Boolean).reverse();
    for (const line of lines) {
      const m = line.match(/^\{"ts":(\d+),/);
      if (m) return Number(m[1]);
    }
  } catch {
    // no file
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
  return null;
}
