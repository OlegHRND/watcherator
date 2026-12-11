// Relative cost of each token type compared with one output token (Anthropic API price ratios).
export const WEIGHTS = { input: 0.2, output: 1, cache_write: 0.25, cache_read: 0.02 };

export function weighted(t) {
  return t.input * WEIGHTS.input + t.output * WEIGHTS.output + t.cache_write * WEIGHTS.cache_write + t.cache_read * WEIGHTS.cache_read;
}
