// Casuro's model registry hands agents catalog ids ("anthropic/claude-opus-5");
// Flue wants provider-qualified specifiers. Every agent runs through
// OpenRouter (providers.ts registers the catalog there).

import { hostedModel, type HostChoice } from "./hosts";

/**
 * The specifier for a model. An agent whose work nobody watches live asks
 * for `hosts: "cheapest"`: its turns go to the model's cheapest host at fp8
 * or better (./hosts.ts).
 */
export function openRouterModel(slug: string, options: { hosts?: HostChoice } = {}): string {
  const spec = slug.startsWith("openrouter/") ? slug : `openrouter/${slug}`;
  return hostedModel(spec, options.hosts);
}
