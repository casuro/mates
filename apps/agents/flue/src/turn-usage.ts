import type { ModelCall } from "./openrouter-cost";

/** pi-ai's usage for one turn, as Flue's `turn` event carries it. */
export interface PiUsage {
  input?: number;
  output?: number;
  cacheRead?: number;
  cacheWrite?: number;
  totalTokens?: number;
  /** pi-ai fills this on the completions API; Flue's type leaves it out. */
  reasoning?: number;
  cost?: { total?: number };
}

/** What the ledger is sent for one turn (apps/web/convex/ai/flueCosts.ts `record`). */
export interface TurnUsage {
  /** The whole prompt, cache reads and writes included. */
  input?: number;
  /** The whole completion, reasoning included. */
  output?: number;
  totalTokens?: number;
  cacheRead?: number;
  cacheWrite?: number;
  reasoning?: number;
  costUsd?: number;
  costIsProviderReported: boolean;
}

/**
 * One turn's tokens and cost in the ledger's terms.
 * OpenRouter's own usage when the fetch wrapper caught this
 * generation (./openrouter-cost.ts), since it is what we were billed for;
 * else pi-ai's, with its cache counts added back into the prompt: pi-ai's
 * `input` is the prompt less what the cache read and wrote, so a Claude
 * turn, nearly all cache, reached the ledger as a prompt of one token.
 */
export function turnUsage(usage: PiUsage | undefined, billed: ModelCall | undefined): TurnUsage | undefined {
  if (billed) {
    return {
      input: billed.promptTokens,
      output: billed.completionTokens,
      totalTokens: billed.promptTokens + billed.completionTokens,
      cacheRead: billed.cachedTokens,
      cacheWrite: billed.cacheWriteTokens,
      reasoning: billed.reasoningTokens,
      costUsd: billed.cost,
      costIsProviderReported: true,
    };
  }
  if (!usage) return undefined;
  const prompt =
    usage.input === undefined ? undefined : usage.input + (usage.cacheRead ?? 0) + (usage.cacheWrite ?? 0);
  return {
    input: prompt,
    output: usage.output,
    totalTokens: usage.totalTokens,
    cacheRead: usage.cacheRead,
    cacheWrite: usage.cacheWrite,
    reasoning: usage.reasoning,
    // pi-ai prices from a table that holds zeros for the models we
    // register ourselves, so this is only ever an estimate.
    costUsd: usage.cost?.total,
    costIsProviderReported: false,
  };
}
