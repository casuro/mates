/**
 * Which of a model's hosts serves a call.
 *
 * OpenRouter serves an open-weight model from many hosts at different
 * prices: GLM 5.3 Flash from $0.036 to $0.225 per million input tokens on
 * 2026-12-03. Left alone it spreads calls across the healthy ones, weighted
 * toward the cheaper. Background work nobody watches live (scoring,
 * generated content) declares `hosts: "cheapest"` on
 * its registry site and is sent to the cheapest host instead, but never to
 * one running the weights below 8 bits: the cheapest GLM and Kimi hosts
 * serve fp4 weights, a quality risk. "unknown" is what first-party APIs
 * (Anthropic, OpenAI, Google, Moonshot's own) report, so it stays allowed.
 *
 * A model with one host, or one price on every host (Claude, GPT, Gemini,
 * Grok), costs the same either way.
 *
 * The Flue agents send the same preferences (apps/agents/flue/src/hosts.ts);
 * keep the two lists equal (tests/cheapest-hosts.test.mjs checks).
 */

/** How a call's host is chosen. Absent means OpenRouter's default routing. */
export type HostChoice = "cheapest";

/**
 * Quantizations a cheapest-routed call may run on: 8 bits and up, in
 * OpenRouter's spelling. int8 is left out with the 4- and 6-bit formats
 * (int4, fp4, mxfp4, nvfp4, fp6): the decision was "never below fp8".
 */
export const FP8_OR_BETTER = ["fp8", "mxfp8", "fp16", "bf16", "fp32", "unknown"] as const;

/**
 * Models sent to their cheapest host with no quantization floor. Kimi K3:
 * its hosts at fp8 or better cost about 17x more on input than its fp4
 * ones, which made the floor ~50% dearer than default routing (2026-12-03).
 */
export const NO_QUANTIZATION_FLOOR: readonly string[] = ["moonshotai/kimi-k3"];

/**
 * OpenRouter's `provider` request field for a call to `model`: the
 * cheapest host at fp8 or better (any host, for a model on
 * NO_QUANTIZATION_FLOOR), or undefined for default routing.
 */
export function hostPreferences(
  hosts: HostChoice | undefined,
  model: string,
): Record<string, unknown> | undefined {
  if (hosts !== "cheapest") return undefined;
  return NO_QUANTIZATION_FLOOR.includes(model)
    ? { sort: "price" }
    : { sort: "price", quantizations: [...FP8_OR_BETTER] };
}

/**
 * Whether a refused call should go again on default routing: OpenRouter
 * answers 404 when no host meets the preferences, which for a model served
 * only below fp8 means every call. Such a model ran on those hosts before
 * cheapest routing, so it keeps running on them rather than failing.
 */
export function retryOnDefaultHosts(status: number, sentPreferences: boolean): boolean {
  return sentPreferences && status === 404;
}
