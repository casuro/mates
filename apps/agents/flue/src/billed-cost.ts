// What one OpenRouter call cost us, from the usage object it returns.
// Twin of apps/web/convex/lib/ai/billedCost.ts (this image is built from
// apps/agents/flue alone); kept free of imports so the router can use it
// without loading the fetch wrapper in ./openrouter-cost.ts.

/** The cost fields of OpenRouter's usage object. */
export type OpenRouterUsageCost = {
  cost?: number;
  is_byok?: boolean;
  cost_details?: { upstream_inference_cost?: number | null } | null;
};

/**
 * On a call OpenRouter serves from its own capacity, `cost` is the whole
 * bill. On one it sends with our own provider key (BYOK, `is_byok: true`),
 * `cost` is only OpenRouter's fee - zero inside the monthly allowance - and
 * the provider bills us the rest directly, stated as
 * `cost_details.upstream_inference_cost`. The bill is both.
 */
export function billedCost(usage: unknown): number | undefined {
  if (!usage || typeof usage !== "object") return undefined;
  const u = usage as OpenRouterUsageCost;
  if (typeof u.cost !== "number") return undefined;
  if (u.is_byok !== true) return u.cost;
  const upstream = u.cost_details?.upstream_inference_cost;
  return u.cost + (typeof upstream === "number" ? upstream : 0);
}
