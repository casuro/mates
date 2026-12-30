// Which of a model's hosts serves an agent's turn.
// OpenRouter serves an open-weight model from many hosts at
// different prices and by default spreads turns across the healthy ones.
// An agent whose work nobody watches live declares `hosts: "cheapest"`
// where it picks its model (openRouterModel in ./models.ts); its turns then
// go to the model's cheapest host, never to one running the weights below 8 bits. Agents
// people watch (mates, the app builder) keep the default.
//
// The choice rides on the model id as a ":cheapest" variant, registered
// beside every model in ./providers.ts, so it survives everything that
// passes a model specifier around. The variant is Casuro's, not
// OpenRouter's: the fetch wrapper (./openrouter-cost.ts) turns it back into
// the model's own id and OpenRouter's `provider` field on the way out.
//
// Casuro's backend sends the same preferences for its background registry
// sites (apps/web/convex/lib/ai/hosts.ts); keep the two lists equal
// (tests/cheapest-hosts.test.mjs checks).

/** How a turn's host is chosen. Absent means OpenRouter's default routing. */
export type HostChoice = "cheapest";

/**
 * Quantizations a cheapest-routed turn may run on: 8 bits and up, in
 * OpenRouter's spelling. "unknown" is what first-party APIs report.
 */
export const FP8_OR_BETTER = ["fp8", "mxfp8", "fp16", "bf16", "fp32", "unknown"] as const;

/**
 * Models sent to their cheapest host with no quantization floor. Kimi K3:
 * its hosts at fp8 or better cost about 17x more on input than its fp4
 * ones, which made the floor ~50% dearer than default routing (2026-12-03).
 */
export const NO_QUANTIZATION_FLOOR: readonly string[] = ["moonshotai/kimi-k3"];

export const CHEAPEST_VARIANT = ":cheapest";

/** A model specifier with the host choice on it. */
export function hostedModel(specifier: string, hosts: HostChoice | undefined): string {
  if (hosts !== "cheapest" || specifier.endsWith(CHEAPEST_VARIANT)) return specifier;
  return `${specifier}${CHEAPEST_VARIANT}`;
}

/** A model's own id from a specifier: no "openrouter/" prefix, no host variant. */
export function baseModelId(specifier: string): string {
  return specifier.replace(/^openrouter\//, "").replace(/:cheapest$/, "");
}

/**
 * Rewrites an outgoing chat completions body that names a ":cheapest"
 * variant: the model's own id, and OpenRouter's `provider` field asking for
 * the cheapest host at fp8 or better (any host, for a model on
 * NO_QUANTIZATION_FLOOR). True when the body was changed.
 */
export function cheapestRequest(body: Record<string, unknown>): boolean {
  if (typeof body.model !== "string" || !body.model.endsWith(CHEAPEST_VARIANT)) return false;
  const model = body.model.slice(0, -CHEAPEST_VARIANT.length);
  body.model = model;
  body.provider = NO_QUANTIZATION_FLOOR.includes(model)
    ? { sort: "price" }
    : { sort: "price", quantizations: [...FP8_OR_BETTER] };
  return true;
}

/**
 * Whether a refused turn should go again on default routing: OpenRouter
 * answers 404 when no host meets the preferences, which for a model served
 * only below fp8 means every turn. Such a model ran on those hosts before
 * cheapest routing, so it keeps running on them rather than failing.
 */
export function retryOnDefaultHosts(status: number, sentPreferences: boolean): boolean {
  return sentPreferences && status === 404;
}
