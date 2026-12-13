import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { DEFAULT_ENDPOINT } from './constants.js';
import { readJson, writeJson } from './jsonfile.js';
import { detectTools } from './detect.js';
import { scheduleActions, unscheduleActions, applyActions } from './schedule.js';
import { setupVsCode, teardownVsCode, cleanOldLaunchers, vscodePresent, HINT, NOT_FOUND } from './vscode-setup.js';

const PKG_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const isOurs = (statusLine) => typeof statusLine?.command === 'string' && statusLine.command.includes('watcherator');

export function wrapClaudeStatusLine(p, bin, previousOriginal) {
  const file = path.join(p.claudeDir, 'settings.json');
  let settings = {};
  if (fs.existsSync(file)) {
    try {
      settings = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    } catch {
      throw new Error('~/.claude/settings.json is not valid JSON; fix it and run install again');
    }
    // keep the first backup: it holds the true original
    const backup = `${file}.watcherator-backup`;
    if (!fs.existsSync(backup)) fs.copyFileSync(file, backup);
  }
  const current = settings.statusLine;
  const original = isOurs(current) ? previousOriginal ?? null : current ?? null;
  settings.statusLine = { ...(original ?? {}), type: 'command', command: `node "${bin}" statusline` };
  writeJson(file, settings);
  return original;
}

export function restoreClaudeStatusLine(p, original) {
  const file = path.join(p.claudeDir, 'settings.json');
  const settings = readJson(file, null);
  if (!settings || !isOurs(settings.statusLine)) return;
  if (original) settings.statusLine = original;
  else delete settings.statusLine;
  writeJson(file, settings);
}

function copyApp(p, pkgRoot) {
  const bin = path.join(p.app, 'bin', 'watcherator.js');
  // running from the installed copy: nothing to copy (and removing p.app would delete ourselves)
  if (path.resolve(pkgRoot) === path.resolve(p.app)) return bin;
  fs.rmSync(p.app, { recursive: true, force: true });
  for (const part of ['bin', 'src', 'package.json']) {
    fs.cpSync(path.join(pkgRoot, part), path.join(p.app, part), { recursive: true });
  }
  return bin;
}

// Schedulers on macOS/Linux need a node path that survives upgrades (not Cellar/nvm version folders).
function defaultFindNode() {
  return execFileSync('/bin/sh', ['-c', 'command -v node'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
}

export function pickNode(platform, findNode = defaultFindNode) {
  if (platform === 'darwin' || platform === 'linux') {
    try {
      const found = String(findNode()).trim().split('\n')[0].trim();
      if (found && path.isAbsolute(found)) return found;
    } catch {
      // fall through
    }
  }
  return process.execPath;
}

// enableVsCode: turn on Claude in VS Code capture (install --vscode, after the user accepted its side effects).
// A plain install keeps it on when it already is (an update), and otherwise only prints a hint.
export function install({ p, platform = process.platform, run, endpoint = process.env.WATCHERATOR_ENDPOINT || DEFAULT_ENDPOINT, now = Date.now(), pkgRoot = PKG_ROOT, findNode, enableVsCode = false, vscode: vscodeOpts = {} }) {
  const tools = detectTools(p, { platform });
  if (!tools.length) throw new Error('No supported AI tools found. Watcherator works with Claude Code and Codex.');
  fs.mkdirSync(p.root, { recursive: true });
  const config = readJson(p.config, null) ?? { installId: crypto.randomUUID(), installedAt: now, originalStatusLine: null };
  config.endpoint = endpoint;
  const bin = copyApp(p, pkgRoot);
  const node = pickNode(platform, findNode);
  try {
    applyActions(scheduleActions({ platform, p, bin, node, now }), run);
  } catch (e) {
    throw new Error(`could not set up the background task: ${e.message}`);
  }
  if (tools.some((t) => t.tool === 'claude')) {
    config.originalStatusLine = wrapClaudeStatusLine(p, bin, config.originalStatusLine);
  }
  cleanOldLaunchers(p);
  // Claude in VS Code; a failure here never blocks the rest of the install
  let vscode = null;
  const claude = tools.some((t) => t.tool === 'claude');
  if (claude && (enableVsCode || config.vscodeWrapper)) {
    try {
      vscode = setupVsCode({ p, platform, config, node, ...vscodeOpts }) ?? (enableVsCode ? NOT_FOUND : null);
    } catch (e) {
      vscode = `VS Code: skipped (${e.message})`;
    }
  } else if (claude && vscodePresent(p)) {
    vscode = HINT;
  } else if (enableVsCode) {
    vscode = 'VS Code: skipped (Claude Code was not found)';
  }
  writeJson(p.config, config);
  return { config, tools, vscode };
}

// watcherator vscode off: restores the setting and removes the launcher. { ok, lines }
export function vscodeOff({ p }) {
  const config = readJson(p.config, null);
  const r = teardownVsCode({ p, config: config ?? {} });
  if (config && r.ok) writeJson(p.config, config);
  return r;
}

export function uninstall({ p, platform = process.platform, run, keepData = false }) {
  const config = readJson(p.config, null);
  restoreClaudeStatusLine(p, config?.originalStatusLine ?? null);
  let vscode;
  try {
    vscode = teardownVsCode({ p, config: config ?? {}, again: 'npx github:OlegHRND/watcherator uninstall' });
  } catch (e) {
    vscode = { ok: false, lines: [`VS Code: could not restore the setting (${e.message}); run npx github:OlegHRND/watcherator uninstall again`] };
  }
  applyActions(unscheduleActions({ platform, p }), run);
  // the launcher must stay while the VS Code setting may still point to it
  if (!keepData && vscode.ok) removeRoot(p);
  else if (config && vscode.ok) writeJson(p.config, config);
  return vscode.lines;
}

// A launcher exe still used by open VS Code chats cannot be deleted: remove everything else.
function removeRoot(p) {
  try {
    fs.rmSync(p.root, { recursive: true, force: true });
    return;
  } catch {
    // fall through
  }
  for (const name of fs.readdirSync(p.root)) {
    try {
      fs.rmSync(path.join(p.root, name), { recursive: true, force: true });
    } catch {
      // locked
    }
  }
}
