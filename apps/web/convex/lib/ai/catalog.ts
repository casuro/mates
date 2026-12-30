/**
 * Curated catalog of models the platform is allowed to use.
 *
 * Every model an organization can select must appear here. Free-text slugs are
 * deliberately not supported: an unreviewed slug that does not exist upstream
 * fails at call time, in a background job, where nobody sees it. A curated list
 * also lets the settings UI show provider, tier, and cost without a network
 * round trip.
 *
 * All ids are OpenRouter slugs. The provider is the slug prefix, so adding a
 * provider is just adding rows here.
 *
 * A model OpenRouter stops serving is removed, not kept: every call to it
 * fails ("no provider serves this model anymore"), and with its row gone an
 * override or pin naming it falls back to the site's default instead. Check
 * with GET https://openrouter.ai/api/v1/models/<id>/endpoints (no key): an
 * empty list means nothing serves it. Removed on 2026-12-03, all with no
 * endpoints left: google/gemini-2.5-flash, google/gemini-2.5-pro,
 * inception/mercury-2.5, openai/gpt-3.5-turbo.
 */

import { EDITION_MODELS, OFFERS_ROUTER } from "./editionModels";

export type Provider =
  | "openai"
  | "anthropic"
  | "google"
  | "z-ai"
  | "x-ai"
  | "moonshotai"
  | "qwen"
  | "meta"
  | "casuro";

/**
 * Capability a call site can require. A model missing a required capability is
 * not offered for that site, and is rejected if someone tries to set it.
 */
export type Capability = "json" | "vision" | "tools" | "long_context";

/**
 * Rough capability class, used to stop high-stakes tasks (scoring a candidate)
 * from being pointed at a cheap model. `frontier` is the flagship tier,
 * `standard` the mid tier, `economy` the small/fast tier.
 */
export type Tier = "frontier" | "standard" | "economy";

export interface CatalogModel {
  id: string;
  label: string;
  provider: Provider;
  tier: Tier;
  capabilities: Capability[];
  /** USD per 1M tokens, for display in the admin UI. */
  costPer1MInput: number;
  costPer1MOutput: number;
  /** Legacy models stay callable for continuity but are hidden from pickers. */
  deprecated?: boolean;
  /**
   * "off": the model reasons by default and has to be told not to. Mercury
   * 2.5 left reasoning on answered a one-line JSON prompt wrongly three
   * times out of three and no faster than GPT-4o mini; with it off it was
   * right every time in 0.4-0.6s. aiComplete sends the flag.
   */
  reasoning?: "off";
  /**
   * The model's slug on artificialanalysis.ai, where a benchmarked score
   * and measured prices come from (convex/ai/benchmarks.ts). Pinned rather
   * than matched by name: their catalog carries a row per reasoning effort
   * and per dated preview, and fuzzy matching lands on the wrong one.
   * Absent means unmeasured, which keeps a model out of the router.
   */
  aaSlug?: string;
  /**
   * Not a model but a choice of one: every call is routed to a real model
   * the organization allows (convex/lib/ai/routable.ts). Offered wherever
   * a model is picked: a mate, an app's builder, and every registry site.
   */
  router?: boolean;
  /**
   * Not one of its maker's current models (./newestModels.ts), where all of
   * OpenRouter's are offered: a picker lists it only once it is searched for.
   */
  older?: true;
}

/** Casuro's own: a choice, not a model. In the catalog where the edition has a router. */
export const ROUTER_MODEL: CatalogModel = {
  id: "casuro/auto",
  label: "Mates Auto",
  provider: "casuro",
  tier: "frontier",
  // What the router guarantees rather than what any one model has: it
  // only ever picks a candidate that covers the turn in front of it.
  capabilities: ["json", "vision", "tools", "long_context"],
  // Varies by turn; the benchmarks table carries what each choice costs.
  costPer1MInput: 0,
  costPer1MOutput: 0,
  router: true,
};

export const MODEL_CATALOG: CatalogModel[] = [
  ...(OFFERS_ROUTER ? [ROUTER_MODEL] : []),
  ...EDITION_MODELS,

  // --- Z.ai ---
  {
    id: "z-ai/glm-5.3-flash",
    label: "GLM 5.3 Flash",
    provider: "z-ai",
    tier: "economy",
    capabilities: ["json", "vision", "tools", "long_context"],
    aaSlug: "glm-5-3-flash",
    costPer1MInput: 0.075,
    costPer1MOutput: 0.25,
  },

  {
    id: "google/gemini-3.7-flash",
    label: "Gemini 3.7 Flash",
    provider: "google",
    tier: "standard",
    capabilities: ["json", "vision", "tools", "long_context"],
    aaSlug: "gemini-3-7-flash",
    costPer1MInput: 0.75,
    costPer1MOutput: 3.75,
  },
  {
    id: "openai/gpt-5.6-sol",
    label: "GPT-5.6 Sol",
    provider: "openai",
    tier: "frontier",
    capabilities: ["json", "vision", "tools", "long_context"],
    aaSlug: "gpt-5-6-sol",
    costPer1MInput: 2,
    costPer1MOutput: 10,
  },
  {
    id: "x-ai/grok-4.6",
    label: "Grok 4.6",
    provider: "x-ai",
    tier: "frontier",
    capabilities: ["json", "vision", "tools", "long_context"],
    aaSlug: "grok-4-6",
    costPer1MInput: 2,
    costPer1MOutput: 6,
  },
  {
    id: "moonshotai/kimi-k3",
    label: "Kimi K3",
    provider: "moonshotai",
    tier: "frontier",
    capabilities: ["json", "vision", "tools", "long_context"],
    aaSlug: "kimi-k3",
    costPer1MInput: 3,
    costPer1MOutput: 15,
  },
  {
    id: "qwen/qwen3.8-2.4t-a95b",
    label: "Qwen 3.8 2.4T",
    provider: "qwen",
    tier: "frontier",
    capabilities: ["json", "tools", "long_context"],
    aaSlug: "qwen3-8-2-4t-a95b",
    costPer1MInput: 2,
    costPer1MOutput: 6,
  },
  {
    id: "meta/muse-spark-1.2",
    label: "Muse Spark 1.2",
    provider: "meta",
    tier: "standard",
    capabilities: ["json", "vision", "tools", "long_context"],
    aaSlug: "muse-spark-1-2",
    costPer1MInput: 1.25,
    costPer1MOutput: 4.25,
  },

  // --- Anthropic ---
  {
    id: "anthropic/claude-opus-5",
    label: "Claude Opus 5",
    provider: "anthropic",
    tier: "frontier",
    capabilities: ["json", "vision", "tools", "long_context"],
    aaSlug: "claude-opus-5",
    costPer1MInput: 5,
    costPer1MOutput: 25,
  },
  {
    id: "anthropic/claude-sonnet-4.6",
    label: "Claude Sonnet 4.6",
    provider: "anthropic",
    tier: "frontier",
    capabilities: ["json", "vision", "tools", "long_context"],
    aaSlug: "claude-sonnet-4-6-adaptive",
    costPer1MInput: 3,
    costPer1MOutput: 15,
  },
  {
    id: "anthropic/claude-haiku-4.5",
    label: "Claude Haiku 4.5",
    provider: "anthropic",
    tier: "economy",
    capabilities: ["json", "vision", "tools"],
    costPer1MInput: 1,
    costPer1MOutput: 5,
  },

  // --- OpenAI ---
  {
    id: "openai/gpt-4o",
    label: "GPT-4o",
    provider: "openai",
    tier: "standard",
    capabilities: ["json", "vision", "tools"],
    costPer1MInput: 2.5,
    costPer1MOutput: 10,
  },
  {
    id: "openai/gpt-4o-mini",
    label: "GPT-4o mini",
    provider: "openai",
    tier: "economy",
    capabilities: ["json", "vision", "tools"],
    aaSlug: "gpt-4o-mini",
    costPer1MInput: 0.15,
    costPer1MOutput: 0.6,
  },

];

const BY_ID = new Map(MODEL_CATALOG.map((m) => [m.id, m]));

export function getCatalogModel(id: string): CatalogModel | undefined {
  return BY_ID.get(id);
}

const TIER_RANK: Record<Tier, number> = {
  economy: 0,
  standard: 1,
  frontier: 2,
};

export function meetsMinimumTier(model: CatalogModel, minimum: Tier): boolean {
  return TIER_RANK[model.tier] >= TIER_RANK[minimum];
}

export function hasCapabilities(
  model: CatalogModel,
  required: Capability[]
): boolean {
  return required.every((c) => model.capabilities.includes(c));
}

/**
 * Models an admin may select for a site, given its constraints. Deprecated
 * models are excluded: existing defaults may point at them, but nobody should
 * be able to newly opt in.
 */
export function selectableModels(
  required: Capability[],
  minimumTier: Tier
): CatalogModel[] {
  // The router is offered wherever a model is: a site set to it picks a
  // model per call from what the organization allows (lib/ai/routable.ts).
  return MODEL_CATALOG.filter(
    (m) =>
      !m.deprecated &&
      hasCapabilities(m, required) &&
      meetsMinimumTier(m, minimumTier)
  );
}

/** Whether this id names a router rather than a model. */
export function isRouter(id: string): boolean {
  return MODEL_CATALOG.some((m) => m.id === id && m.router === true);
}
