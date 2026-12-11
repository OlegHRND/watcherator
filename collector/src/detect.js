import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { readJson } from './jsonfile.js';

function findKey(obj, key) {
  if (!obj || typeof obj !== 'object') return undefined;
  if (Object.hasOwn(obj, key)) return obj[key];
  for (const value of Object.values(obj)) {
    const found = findKey(value, key);
    if (found !== undefined) return found;
  }
  return undefined;
}

const clean = (s) => String(s).toLowerCase().replace(/[^a-z0-9_.-]/g, '_').slice(0, 40);

// Only plan labels are read. Tokens in these objects are never stored or sent.
export function claudePlanKey(creds) {
  // Max tiers carry the multiplier (default_claude_max_5x -> max_5x); other tiers (e.g. default_claude_ai for Pro)
  // say nothing useful, so the subscription type is used for them.
  const tier = findKey(creds, 'rateLimitTier');
  const max = typeof tier === 'string' && tier.match(/max_\d+x/);
  if (max) return 'claude/' + max[0];
  const sub = findKey(creds, 'subscriptionType');
  if (typeof sub === 'string' && sub) return 'claude/' + clean(sub);
  return null;
}

export function decodeJwtPayload(jwt) {
  try {
    return JSON.parse(Buffer.from(String(jwt).split('.')[1], 'base64url').toString('utf8'));
  } catch {
    return null;
  }
}

export function codexPlanKey(auth) {
  const payload = decodeJwtPayload(auth?.tokens?.id_token ?? '');
  const plan = payload?.['https://api.openai.com/auth']?.chatgpt_plan_type;
  return typeof plan === 'string' && plan ? 'codex/' + clean(plan) : null;
}

function readClaudeCreds(p, platform) {
  const fromFile = readJson(path.join(p.claudeDir, '.credentials.json'), null);
  if (fromFile || platform !== 'darwin') return fromFile;
  try {
    const out = execFileSync('security', ['find-generic-password', '-s', 'Claude Code-credentials', '-w'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return JSON.parse(out);
  } catch {
    return null;
  }
}

export function detectTools(p, { platform = process.platform } = {}) {
  const tools = [];
  if (fs.existsSync(path.join(p.claudeDir, 'projects'))) {
    const planKey = claudePlanKey(readClaudeCreds(p, platform));
    if (planKey) tools.push({ tool: 'claude', planKey });
  }
  if (fs.existsSync(path.join(p.codexDir, 'sessions'))) {
    const planKey = codexPlanKey(readJson(path.join(p.codexDir, 'auth.json'), null));
    if (planKey) tools.push({ tool: 'codex', planKey });
  }
  return tools;
}
