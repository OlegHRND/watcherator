import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SUPPORTED_PLANS, MODEL, isSupportedPlan, describeTools } from '../src/supported.js';

test('plan allowlist mirrors the server', () => {
  for (const k of ['claude/pro', 'claude/max_5x', 'claude/max_20x', 'codex/plus', 'codex/edu']) assert.ok(isSupportedPlan(k), k);
  for (const k of ['codex/go', 'claude/ultra', 'claude/max_5x.x', '', undefined]) assert.ok(!isSupportedPlan(k), String(k));
  assert.equal(SUPPORTED_PLANS.size, 13);
});

test('model regexes mirror the server', () => {
  assert.ok(MODEL.claude.test('claude-opus-5-5'));
  assert.ok(!MODEL.claude.test('gpt-5'));
  for (const m of ['gpt-5.1-codex', 'codex-mini-latest', 'o3']) assert.ok(MODEL.codex.test(m), m);
  assert.ok(!MODEL.codex.test('claude-opus-5-5'));
});

test('describeTools lists watched plans and the ones not supported yet', () => {
  assert.deepEqual(describeTools([{ tool: 'claude', planKey: 'claude/pro' }, { tool: 'codex', planKey: 'codex/go' }]), [
    'Watching: claude/pro',
    'Not supported yet: codex/go (your numbers are not sent)',
  ]);
  assert.deepEqual(describeTools([]), ['Watching: no tools found']);
});
