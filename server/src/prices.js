// Public pay-as-you-go API prices in USD per million tokens, to show what the tokens 1% of a subscription
// buys would cost on the API. Standard tier, global routing, no batch discount.
// Claude: cache writes at the 1-hour rate (what Claude Code uses). OpenAI does not bill cache writes
// separately, so they count as normal input there.
// Sources (checked 2026-12-16): https://platform.claude.com/docs/en/about-claude/pricing
//                                https://developers.openai.com/api/docs/pricing
export const PRICES_AS_OF = '2026-12-16';
export const PRICE_SOURCES = {
  claude: 'https://platform.claude.com/docs/en/about-claude/pricing',
  codex: 'https://developers.openai.com/api/docs/pricing',
};

const claude = (input, cacheWrite1h, cacheRead, output) => ({ input, cache_write: cacheWrite1h, cache_read: cacheRead, output });
const openai = (input, cachedInput, output) => ({ input, cache_write: input, cache_read: cachedInput, output });

export const PRICES = {
  'claude-fable-5-2': claude(8, 16, 0.2, 40),
  'claude-fable-5-1': claude(10, 20, 0.25, 50),
  'claude-fable-5': claude(10, 20, 1, 50),
  'claude-opus-5-5': claude(4, 8, 0.2, 20),
  'claude-opus-5': claude(5, 10, 0.5, 25),
  'claude-opus-4-8': claude(5, 10, 0.5, 25),
  'claude-opus-4-7': claude(5, 10, 0.5, 25),
  'claude-opus-4-6': claude(5, 10, 0.5, 25),
  'claude-opus-4-5': claude(5, 10, 0.5, 25),
  'claude-sonnet-5-5': claude(2, 4, 0.1, 10),
  'claude-sonnet-5': claude(2, 4, 0.2, 10),
  'claude-sonnet-4-6': claude(3, 6, 0.3, 15),
  'claude-sonnet-4-5': claude(3, 6, 0.3, 15),
  // Haiku 5.5: the rate for prompts up to 100k tokens
  'claude-haiku-5-5': claude(0.1, 0.2, 0.01, 0.5),
  'claude-haiku-4-5': claude(1, 2, 0.1, 5),
  'gpt-6.3-astra': openai(8, 0.4, 40),
  'gpt-6.2-astra': openai(8, 0.4, 40),
  'gpt-6-astra': openai(10, 1, 50),
  'gpt-6.2-sol': openai(2, 0.1, 10),
  'gpt-6.1-sol': openai(2, 0.1, 10),
  'gpt-6-sol': openai(2, 0.2, 10),
  'gpt-6.1-terra': openai(1, 0.05, 5),
  'gpt-5.6-sol': openai(5, 0.5, 30),
  'gpt-5.6-terra': openai(2, 0.2, 12),
  'gpt-5.6-luna': openai(0.2, 0.02, 1.2),
  'gpt-6-luna': openai(0.1, 0.01, 0.5),
  'gpt-5.5': openai(5, 0.5, 30),
  'gpt-5.4': openai(2.5, 0.25, 15),
  'gpt-5.4-mini': openai(0.75, 0.075, 4.5),
  'gpt-5.3-codex': openai(1.75, 0.175, 14),
  'gpt-5.2': openai(1.75, 0.175, 14),
  'gpt-5.1': openai(1.25, 0.125, 10),
};

// Model names may carry a date or a context suffix (claude-opus-4-5-20251101, claude-opus-5-5[1m]).
export function priceOf(model) {
  const name = String(model).toLowerCase().replace(/\[.*\]$/, '').replace(/-\d{8}$/, '');
  return Object.hasOwn(PRICES, name) ? PRICES[name] : null;
}

// USD for one set of tokens ({input, output, cache_write, cache_read}), split by type; null when the
// model has no public price.
export function costOf(model, tokens) {
  const p = priceOf(model);
  if (!p) return null;
  const part = (k) => ((Number(tokens[k]) || 0) * p[k]) / 1e6;
  const out = { input: part('input'), output: part('output'), cache_write: part('cache_write'), cache_read: part('cache_read') };
  out.total = out.input + out.output + out.cache_write + out.cache_read;
  return out;
}
