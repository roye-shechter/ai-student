/**
 * USD per 1M tokens. Values checked on the providers' own pricing pages
 * (Anthropic: platform.claude.com/docs/en/about-claude/pricing, Google:
 * ai.google.dev/gemini-api/docs/pricing, Groq: console.groq.com/docs/models),
 * last verified 2026-10-06 for the 4.6-generation rows below.
 *
 * The 5.5/Gemini-4 rows (added 2026-12) are a mix of confirmed and
 * best-effort numbers:
 *   - claude-sonnet-5-5 / claude-opus-5-5: input/output and cache-read
 *     confirmed from Anthropic's own docs; cache-write isn't published yet,
 *     estimated at the same 1.25x-of-input ratio the 4.6-generation rows
 *     above use (Anthropic's typical cache-write multiplier).
 *   - gemini-4-carbon / gemini-4-neon: read off the user's own Google AI
 *     Studio dashboard — Carbon's rate was shown as a promotional price
 *     "through November 30, 2026", which had just lapsed as of this
 *     change (2026-12-01). Treat both as provisional; re-check
 *     ai.google.dev/gemini-api/docs/pricing before trusting cost reports
 *     that lean heavily on Gemini usage.
 *   - gpt-6.2-astra: deliberately has NO entry — no confirmed per-token
 *     price was found. computeCostUsd() already returns null for an
 *     unpriced model (the admin dashboard shows "—"), which is the honest
 *     outcome here, not a guessed number presented as real.
 */
export type ModelPrice = {
  input: number
  output: number
  cacheRead?: number
  cacheWrite?: number
}

export const MODEL_PRICES: Record<string, ModelPrice> = {
  "claude-sonnet-4-6": { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
  "claude-opus-4-6": { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
  "claude-sonnet-5-5": { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
  "claude-opus-5-5": { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
  "gemini-3.8-flash": { input: 0.75, output: 3.75 },
  "gemini-3.6-flash": { input: 0.75, output: 3.75 },
  "gemini-3.1-flash-lite": { input: 0.25, output: 1.5 },
  "gemini-4-carbon": { input: 2, output: 10 },
  "gemini-4-neon": { input: 3, output: 15 },
  "openai/gpt-oss-120b": { input: 0.15, output: 0.6 },
}

export type TokenUsage = {
  inputTokens: number
  outputTokens: number
  cacheReadTokens?: number
  cacheWriteTokens?: number
}

export function fromAnthropicUsage(usage: {
  input_tokens: number
  output_tokens: number
  cache_read_input_tokens?: number | null
  cache_creation_input_tokens?: number | null
}): TokenUsage {
  return {
    inputTokens: usage.input_tokens,
    outputTokens: usage.output_tokens,
    cacheReadTokens: usage.cache_read_input_tokens ?? 0,
    cacheWriteTokens: usage.cache_creation_input_tokens ?? 0,
  }
}

/** Dollar cost of one call, or null when the model has no configured price. */
export function computeCostUsd(model: string, usage: TokenUsage): number | null {
  const price = MODEL_PRICES[model]
  if (!price) return null
  const cost =
    usage.inputTokens * price.input +
    usage.outputTokens * price.output +
    (usage.cacheReadTokens ?? 0) * (price.cacheRead ?? price.input) +
    (usage.cacheWriteTokens ?? 0) * (price.cacheWrite ?? price.input)
  return cost / 1_000_000
}
