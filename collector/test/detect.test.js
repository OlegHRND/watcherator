import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { claudePlanKey, codexPlanKey, detectTools } from '../src/detect.js';
import { paths } from '../src/paths.js';

const jwt = (payload) =>
  ['e30', Buffer.from(JSON.stringify(payload)).toString('base64url'), 'sig'].join('.');

test('claudePlanKey prefers the rate limit tier', () => {
  const creds = { claudeAiOauth: { accessToken: 'SECRET', subscriptionType: 'team', rateLimitTier: 'default_claude_max_5x' } };
  assert.equal(claudePlanKey(creds), 'claude/max_5x');
});

test('claudePlanKey falls back to subscription type, null when unknown', () => {
  assert.equal(claudePlanKey({ claudeAiOauth: { subscriptionType: 'Pro' } }), 'claude/pro');
  assert.equal(claudePlanKey({}), null);
  assert.equal(claudePlanKey(null), null);
});

test('claudePlanKey uses the subscription type for non-Max tiers', () => {
  assert.equal(claudePlanKey({ claudeAiOauth: { subscriptionType: 'pro', rateLimitTier: 'default_claude_ai' } }), 'claude/pro');
});

test('codexPlanKey reads chatgpt_plan_type from the id token', () => {
  const auth = { tokens: { id_token: jwt({ 'https://api.openai.com/auth': { chatgpt_plan_type: 'plus' } }) } };
  assert.equal(codexPlanKey(auth), 'codex/plus');
  assert.equal(codexPlanKey({ tokens: { id_token: 'not-a-jwt' } }), null);
});

test('detectTools finds both tools from their folders', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wtr-'));
  const p = paths({ WATCHERATOR_USER_HOME: home });
  fs.mkdirSync(path.join(p.claudeDir, 'projects'), { recursive: true });
  fs.writeFileSync(path.join(p.claudeDir, '.credentials.json'), JSON.stringify({ claudeAiOauth: { rateLimitTier: 'default_claude_max_20x' } }));
  fs.mkdirSync(path.join(p.codexDir, 'sessions'), { recursive: true });
  fs.writeFileSync(path.join(p.codexDir, 'auth.json'), JSON.stringify({ tokens: { id_token: jwt({ 'https://api.openai.com/auth': { chatgpt_plan_type: 'pro' } }) } }));
  assert.deepEqual(detectTools(p, { platform: 'linux' }), [
    { tool: 'claude', planKey: 'claude/max_20x' },
    { tool: 'codex', planKey: 'codex/pro' },
  ]);
});

test('detectTools returns nothing on an empty machine', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wtr-'));
  assert.deepEqual(detectTools(paths({ WATCHERATOR_USER_HOME: home }), { platform: 'linux' }), []);
});
