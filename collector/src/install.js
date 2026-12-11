import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { DEFAULT_ENDPOINT } from './constants.js';
import { readJson, writeJson } from './jsonfile.js';
import { detectTools } from './detect.js';
import { scheduleActions, unscheduleActions, applyActions } from './schedule.js';

const PKG_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const isOurs = (statusLine) => typeof statusLine?.command === 'string' && statusLine.command.includes('watcherator');

export function wrapClaudeStatusLine(p, bin, previousOriginal) {
  const file = path.join(p.claudeDir, 'settings.json');
  const settings = readJson(file, {});
  if (fs.existsSync(file)) fs.copyFileSync(file, `${file}.watcherator-backup`);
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

function copyApp(p) {
  fs.rmSync(p.app, { recursive: true, force: true });
  for (const part of ['bin', 'src', 'package.json']) {
    fs.cpSync(path.join(PKG_ROOT, part), path.join(p.app, part), { recursive: true });
  }
  return path.join(p.app, 'bin', 'watcherator.js');
}

export function install({ p, platform = process.platform, run, endpoint = process.env.WATCHERATOR_ENDPOINT || DEFAULT_ENDPOINT, now = Date.now() }) {
  const tools = detectTools(p, { platform });
  if (!tools.length) throw new Error('No supported AI tools found. Watcherator works with Claude Code and Codex.');
  fs.mkdirSync(p.root, { recursive: true });
  const config = readJson(p.config, null) ?? { installId: crypto.randomUUID(), installedAt: now, originalStatusLine: null };
  config.endpoint = endpoint;
  const bin = copyApp(p);
  if (tools.some((t) => t.tool === 'claude')) {
    config.originalStatusLine = wrapClaudeStatusLine(p, bin, config.originalStatusLine);
  }
  writeJson(p.config, config);
  applyActions(scheduleActions({ platform, p, bin }), run);
  return { config, tools };
}

export function uninstall({ p, platform = process.platform, run, keepData = false }) {
  const config = readJson(p.config, {});
  restoreClaudeStatusLine(p, config.originalStatusLine ?? null);
  applyActions(unscheduleActions({ platform, p }), run);
  if (!keepData) fs.rmSync(p.root, { recursive: true, force: true });
}
