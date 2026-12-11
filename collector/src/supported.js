// Mirrors the server's allowlists (server/src/validate.js). A plan outside this list is never sent,
// and events of a model that does not fit its tool never leave the PC.
export const SUPPORTED_PLANS = new Set([
  ...['free', 'pro', 'max_5x', 'max_20x', 'team', 'enterprise'].map((p) => `claude/${p}`),
  ...['free', 'plus', 'pro', 'team', 'business', 'enterprise', 'edu'].map((p) => `codex/${p}`),
]);

export const MODEL = {
  claude: /^claude-[a-z0-9.-]{1,58}$/,
  codex: /^(gpt-|codex|o[0-9])[A-Za-z0-9._-]{0,58}$/,
};

export const isSupportedPlan = (planKey) => SUPPORTED_PLANS.has(planKey);
export const modelFits = (tool, model) => Object.hasOwn(MODEL, tool) && typeof model === 'string' && MODEL[tool].test(model);

// Lines for install and show: the plans watched, then each plan that is found but not supported.
export function describeTools(tools) {
  const watched = tools.filter((t) => isSupportedPlan(t.planKey)).map((t) => t.planKey);
  return [
    `Watching: ${watched.join(', ') || 'no tools found'}`,
    ...tools.filter((t) => !isSupportedPlan(t.planKey)).map((t) => `Not supported yet: ${t.planKey} (your numbers are not sent)`),
  ];
}
