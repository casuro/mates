/**
 * The token breakdown of one OpenRouter call, from the usage object it
 * returns, in the ledger's columns.
 *
 * OpenRouter's `prompt_tokens` is the whole prompt: the part its provider
 * served from cache (`prompt_tokens_details.cached_tokens`) and the part it
 * wrote to cache (`prompt_tokens_details.cache_write_tokens`) are inside it,
 * not beside it. Likewise `completion_tokens` includes
 * `completion_tokens_details.reasoning_tokens`. So `inputTokens` and
 * `outputTokens` are those two totals, as OpenTelemetry's
 * `gen_ai.usage.input_tokens` counts them, and the other three columns say
 * how much of each total was cache or reasoning.
 *
 * A field the provider did not state is left out rather than written as
 * zero: zero is a measurement, absence is not.
 *
 * Kept free of imports so the Next.js routes can use it too. Flue reads
 * the same fields in apps/agents/flue/src/openrouter-cost.ts.
 */
export type OpenRouterUsageTokens = {
  prompt_tokens?: number;
  completion_tokens?: number;
  prompt_tokens_details?: { cached_tokens?: number | null; cache_write_tokens?: number | null } | null;
  completion_tokens_details?: { reasoning_tokens?: number | null } | null;
};

export type LedgerTokens = {
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  reasoningTokens?: number;
};

const count = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;

export function usageTokens(usage: unknown): LedgerTokens {
  if (!usage || typeof usage !== "object") return {};
  const u = usage as OpenRouterUsageTokens;
  const tokens: LedgerTokens = {
    inputTokens: count(u.prompt_tokens),
    outputTokens: count(u.completion_tokens),
    cacheReadTokens: count(u.prompt_tokens_details?.cached_tokens),
    cacheWriteTokens: count(u.prompt_tokens_details?.cache_write_tokens),
    reasoningTokens: count(u.completion_tokens_details?.reasoning_tokens),
  };
  return Object.fromEntries(Object.entries(tokens).filter(([, value]) => value !== undefined)) as LedgerTokens;
}
