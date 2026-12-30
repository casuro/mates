/**
 * What one OpenRouter call cost us, from the usage object it returns.
 *
 * On a call OpenRouter serves from its own capacity, `cost` is the whole
 * bill. On a call it sends with one of our own provider keys (BYOK,
 * `is_byok: true`), `cost` is only OpenRouter's fee - zero inside the
 * monthly allowance - and the provider bills us the rest directly, which
 * OpenRouter states as `cost_details.upstream_inference_cost`. The ledger
 * and the credit meter need both (measured on 2026-12-04: a Claude Haiku
 * call on our Anthropic key came back `cost: 0`, upstream $0.000034).
 *
 * Kept free of imports so the Next.js routes can use it too. Flue keeps a
 * twin in apps/agents/flue/src/openrouter-cost.ts, since its image is
 * built from its own folder alone.
 */
export type OpenRouterUsageCost = {
  cost?: number;
  is_byok?: boolean;
  cost_details?: { upstream_inference_cost?: number | null } | null;
};

export function billedCost(usage: unknown): number | undefined {
  if (!usage || typeof usage !== "object") return undefined;
  const u = usage as OpenRouterUsageCost;
  if (typeof u.cost !== "number") return undefined;
  if (u.is_byok !== true) return u.cost;
  const upstream = u.cost_details?.upstream_inference_cost;
  return u.cost + (typeof upstream === "number" ? upstream : 0);
}
