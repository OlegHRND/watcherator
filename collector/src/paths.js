import os from 'node:os';
import path from 'node:path';

export function paths(env = process.env) {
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
    queue: path.join(root, 'queue.jsonl'),
    sent: path.join(root, 'sent.jsonl'),
    log: path.join(root, 'watcherator.log'),
    lock: path.join(root, 'tick.lock'),
    app: path.join(root, 'app'),
  };
}
