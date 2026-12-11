import os from 'node:os';
import path from 'node:path';

function vscodeUserDir(env, home, platform) {
  if (platform === 'win32') return path.join(env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'Code', 'User');
  if (platform === 'darwin') return path.join(home, 'Library', 'Application Support', 'Code', 'User');
  return path.join(home, '.config', 'Code', 'User');
}

export function paths(env = process.env, platform = process.platform) {
  const home = env.WATCHERATOR_USER_HOME || os.homedir();
  const root = env.WATCHERATOR_HOME || path.join(home, '.watcherator');
  return {
    home,
    root,
    claudeDir: env.WATCHERATOR_CLAUDE_DIR || env.CLAUDE_CONFIG_DIR || path.join(home, '.claude'),
    codexDir: env.CODEX_HOME || path.join(home, '.codex'),
    config: path.join(root, 'config.json'),
    state: path.join(root, 'state.json'),
    claudePct: path.join(root, 'claude-pct.jsonl'),
    claudePctLast: path.join(root, 'claude-pct-last.json'),
    // written by the Claude launcher that VS Code runs (claude-wrapper.exe / claude-wrapper)
    claudeEvents: path.join(root, 'claude-events.jsonl'),
    claudeEventsOld: path.join(root, 'claude-events.old.jsonl'),
    wrapperExe: path.join(root, 'claude-wrapper.exe'),
    wrapperScript: path.join(root, 'claude-wrapper'),
    wrapperNext: path.join(root, 'claude-wrapper.next'),
    vscodeSettings: env.WATCHERATOR_VSCODE_SETTINGS || path.join(vscodeUserDir(env, home, platform), 'settings.json'),
    vscodeExtDir: env.WATCHERATOR_VSCODE_EXT_DIR || path.join(home, '.vscode', 'extensions'),
    queue: path.join(root, 'queue.jsonl'),
    sent: path.join(root, 'sent.jsonl'),
    log: path.join(root, 'watcherator.log'),
    lock: path.join(root, 'tick.lock'),
    app: path.join(root, 'app'),
  };
}
