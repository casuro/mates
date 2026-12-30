import { v } from "convex/values";
import {
  internalAction,
  internalMutation,
  internalQuery,
  mutation,
  query,
  type MutationCtx,
  type QueryCtx,
} from "../_generated/server";
import { internal } from "../_generated/api";
import { pinnedMeasurement, pinnedMeasurements } from "./benchmarks";
import { requireActiveMember } from "../lib/auth";
import { MODEL_CATALOG } from "../lib/ai/catalog";
import { REGISTRY } from "../lib/ai/registry";
import { DEFAULT_IMAGE_MODEL, enabledImageModels, makesImages } from "../lib/ai/imageModel";
import { ConvexError } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import { resolveSite, type OverrideRow } from "../lib/ai/resolution";
import { readExtraModels } from "../lib/ai/dynamicModels";
import { PUBLIC_MODELS } from "../lib/ai/editionModels";
import { costPerTask } from "../lib/ai/routing";
import { fetchAaModels, type AaModel } from "../lib/ai/artificialAnalysis";

// The model registry, synced from two places.
//
// OpenRouter is the source of truth for what a model is: what it costs,
// what it takes in and gives back, how much context it holds, which
// parameters it accepts. Artificial Analysis is the source for how good
// and how fast it is, and only covers models the catalog pins a slug for.
//
// Everything OpenRouter serves is stored, so adding a model to the
// catalog is a one-line change rather than a research exercise. The
// catalog still decides what we are allowed to call; `inCatalog` marks
// those rows.

const OPENROUTER_MODELS = "https://openrouter.ai/api/v1/models";

/** Convex mutations are transactions; a few hundred rows want chunking. */
const CHUNK = 60;

interface OrModel {
  id: string;
  name?: string;
  description?: string;
  created?: number;
  context_length?: number;
  architecture?: { input_modalities?: string[]; output_modalities?: string[] };
  pricing?: Record<string, string | undefined>;
  top_provider?: { max_completion_tokens?: number | null };
  supported_parameters?: string[];
  reasoning?: { mandatory?: boolean; supported_efforts?: string[] | null };
}

const EFFORTS = ["none", "minimal", "low", "medium", "high", "xhigh", "max"];
/** A model that always thinks refuses "none", whatever else it lists. */
const lowestEffort = ({ reasoning }: OrModel) =>
  EFFORTS.find((effort) => reasoning?.supported_efforts?.includes(effort) && !(effort === "none" && reasoning.mandatory));

const perMillion = (price: string | undefined): number => Number(price ?? 0) * 1_000_000;

/** While nothing was ever read, how long until it is tried again. */
const RETRY_MS = 5 * 60_000;

async function served(): Promise<OrModel[]> {
  const res = await fetch(OPENROUTER_MODELS);
  if (!res.ok) throw new Error(`OpenRouter returned ${res.status}`);
  const models = ((await res.json()) as { data?: OrModel[] }).data ?? [];
  // An empty list is a bad day upstream, not a world without models: the rows we have stay.
  if (!models.length) throw new Error("OpenRouter returned no models");
  return models;
}

export const isEmpty = internalQuery({
  args: {},
  handler: async (ctx): Promise<boolean> => (await ctx.db.query("aiModels").first()) === null,
});

export const sync = internalAction({
  args: {},
  handler: async (ctx) => {
    let models: OrModel[];
    try {
      models = await served();
    } catch (error) {
      // A copy just set up has no models yet, and cannot wait for tomorrow's run.
      if (await ctx.runQuery(internal.ai.models.isEmpty, {})) await ctx.scheduler.runAfter(RETRY_MS, internal.ai.models.sync, {});
      throw error;
    }

    // Measurements are a bonus: a missing key or a bad day upstream leaves
    // the registry with prices and modalities rather than with nothing, and
    // keeps the scores it already had rather than wiping them.
    const measured = await fetchAaModels(process.env.ARTIFICIAL_ANALYSIS_API_KEY);
    const unmeasured = measured.ok ? undefined : measured.reason;
    const aaBySlug = new Map<string, AaModel>(
      measured.ok ? measured.models.map((m) => [m.slug, m]) : [],
    );

    // Artificial Analysis names a model by creator and slug; OpenRouter by
    // "creator/model". The two agree often enough to match on, once the
    // creators that differ are mapped and punctuation is ignored - "glm-5-3"
    // against "glm-5.3". That takes the measured set from the thirteen the
    // catalog pins to everything both services happen to carry.
    const CREATOR: Record<string, string> = {
      alibaba: "qwen", xai: "x-ai", moonshot: "moonshotai", "zhipu-ai": "z-ai",
      mistral: "mistralai", meta: "meta", google: "google", anthropic: "anthropic",
      openai: "openai", deepseek: "deepseek", inception: "inception",
      // The free list names a creator rather than giving its slug.
      kimi: "moonshotai", spacexai: "x-ai",
    };
    const bare = (s: string) => s.replace(/[^a-z0-9]/g, "");
    // A slug may end in a reasoning effort: that row is a variant of the
    // model, not the model. Some names end the same way ("qwen4-max"), so
    // the whole slug is tried as a name before its stem is.
    const EFFORT = /-(low|medium|high|xhigh|max|non-reasoning)$/;
    const EFFORT_RANK: Record<string, number> = {
      "": 0, max: 0, xhigh: 1, high: 2, medium: 3, low: 4, "non-reasoning": 5,
    };
    /** Efforts whose score may stand for the model when its own row has none. */
    const STANDS_IN = new Set(["", "max", "xhigh", "high"]);

    const orIds = new Set(models.map((m) => m.id));
    const orByBareName = new Map<string, string>();
    // The same, within a provider: "amazon/ergo" for amazon/ergo-1.0. A
    // first version's number is dropped too ("ergo-1.0" answers to "ergo"),
    // where no other model of that provider already has the shorter name.
    const orByProviderName = new Map<string, string>();
    for (const m of models) {
      const [provider, name = m.id] = m.id.split("/");
      if (!orByBareName.has(bare(name))) orByBareName.set(bare(name), m.id);
      const key = `${provider}/${bare(name)}`;
      if (!orByProviderName.has(key)) orByProviderName.set(key, m.id);
    }
    for (const m of models) {
      const [provider, name = m.id] = m.id.split("/");
      const first = name.match(/^(.+)-(?:v?1(?:\.0)?)$/);
      if (!first) continue;
      const key = `${provider}/${bare(first[1])}`;
      if (!orByProviderName.has(key)) orByProviderName.set(key, m.id);
    }
    /** The OpenRouter model a name from Artificial Analysis means, if any. */
    const orIdFor = (creator: string, name: string): string | undefined => {
      const provider = CREATOR[creator] ?? creator;
      const direct = `${provider}/${name}`;
      if (orIds.has(direct)) return direct;
      // Artificial Analysis often leads a slug with its maker
      // ("amazon-ergo", "tencent-hy4"); OpenRouter never does.
      const names = [name];
      for (const lead of new Set([creator, provider])) {
        if (lead && name.startsWith(`${lead}-`)) names.push(name.slice(lead.length + 1));
      }
      for (const n of names) {
        const scoped = orByProviderName.get(`${provider}/${bare(n)}`);
        if (scoped) return scoped;
      }
      return orByBareName.get(bare(name));
    };

    // Several rows can point at one model, one per reasoning effort. The
    // one that represents it is the model's own row; when that carries no
    // score, the highest effort that does (never a low one, which would
    // rank the model below what it can do).
    const aaByOrId = new Map<string, { row: AaModel; effort: string }>();
    const standing = (row: AaModel, effort: string): [number, number] => [
      row.intelligence !== undefined && STANDS_IN.has(effort) ? 0 : 1,
      EFFORT_RANK[effort] ?? 9,
    ];
    for (const row of aaBySlug.values()) {
      const effort = row.slug.match(EFFORT)?.[1] ?? "";
      const whole = orIdFor(row.creator, row.slug);
      const orId = whole ?? (effort ? orIdFor(row.creator, row.slug.replace(EFFORT, "")) : undefined);
      if (!orId) continue;
      // A whole slug that names a model is that model, whatever it ends in.
      const as = whole ? "" : effort;
      const held = aaByOrId.get(orId);
      if (!held) {
        aaByOrId.set(orId, { row, effort: as });
        continue;
      }
      const [a, b] = [standing(row, as), standing(held.row, held.effort)];
      if (a[0] < b[0] || (a[0] === b[0] && a[1] < b[1])) aaByOrId.set(orId, { row, effort: as });
    }

    const catalog = new Map(MODEL_CATALOG.map((m) => [m.id, m]));
    const now = Date.now();
    const rows = models.map((m) => {
      const cat = catalog.get(m.id);
      // A catalog pin wins: it was chosen deliberately, and names the exact
      // reasoning effort we mean.
      const aa = (cat?.aaSlug ? aaBySlug.get(cat.aaSlug) : undefined) ?? aaByOrId.get(m.id)?.row;
      const params = m.supported_parameters ?? [];
      return {
        modelId: m.id,
        name: m.name ?? m.id,
        provider: m.id.split("/")[0] ?? "unknown",
        description: m.description?.slice(0, 600),
        contextLength: m.context_length ?? undefined,
        maxCompletionTokens: m.top_provider?.max_completion_tokens ?? undefined,
        inputModalities: m.architecture?.input_modalities ?? ["text"],
        outputModalities: m.architecture?.output_modalities ?? ["text"],
        price1mInput: perMillion(m.pricing?.prompt),
        price1mOutput: perMillion(m.pricing?.completion),
        price1mCacheRead: m.pricing?.input_cache_read
          ? perMillion(m.pricing.input_cache_read)
          : undefined,
        price1mCacheWrite: m.pricing?.input_cache_write
          ? perMillion(m.pricing.input_cache_write)
          : undefined,
        supportsTools: params.includes("tools"),
        supportsReasoning: params.includes("reasoning"),
        lowestEffort: lowestEffort(m),
        supportsStructuredOutputs: params.includes("structured_outputs"),
        releasedAt: m.created ? m.created * 1000 : undefined,
        intelligence: aa?.intelligence,
        codingIndex: aa?.codingIndex,
        mathIndex: aa?.mathIndex,
        outputTokensPerSecond: aa?.outputTokensPerSecond,
        timeToFirstTokenSeconds: aa?.timeToFirstTokenSeconds,
        costPerTask: costPerTask(perMillion(m.pricing?.prompt), perMillion(m.pricing?.completion)),
        aaSlug: aa?.slug,
        inCatalog: cat !== undefined && !cat.router,
        tier: cat?.tier,
        syncedAt: now,
      };
    });

    for (let i = 0; i < rows.length; i += CHUNK) {
      await ctx.runMutation(internal.ai.models.upsert, {
        rows: rows.slice(i, i + CHUNK),
        measured: unmeasured === undefined,
      });
    }
    await ctx.runMutation(internal.ai.models.prune, { before: now });

    // Said in the result rather than logged, like the benchmarks sync: the
    // cron's record carries why the scores were not refreshed.
    return {
      synced: rows.length,
      measured: rows.filter((r) => r.intelligence !== undefined).length,
      inCatalog: rows.filter((r) => r.inCatalog).length,
      ...(unmeasured ? { unmeasured } : {}),
    };
  },
});

const rowValidator = v.object({
  modelId: v.string(),
  name: v.string(),
  provider: v.string(),
  description: v.optional(v.string()),
  contextLength: v.optional(v.number()),
  maxCompletionTokens: v.optional(v.number()),
  inputModalities: v.array(v.string()),
  outputModalities: v.array(v.string()),
  price1mInput: v.number(),
  price1mOutput: v.number(),
  price1mCacheRead: v.optional(v.number()),
  price1mCacheWrite: v.optional(v.number()),
  supportsTools: v.boolean(),
  supportsReasoning: v.boolean(),
  lowestEffort: v.optional(v.string()),
  supportsStructuredOutputs: v.boolean(),
  releasedAt: v.optional(v.number()),
  intelligence: v.optional(v.number()),
  codingIndex: v.optional(v.number()),
  mathIndex: v.optional(v.number()),
  outputTokensPerSecond: v.optional(v.number()),
  timeToFirstTokenSeconds: v.optional(v.number()),
  costPerTask: v.optional(v.number()),
  aaSlug: v.optional(v.string()),
  inCatalog: v.boolean(),
  tier: v.optional(v.string()),
  syncedAt: v.number(),
});

/** What Artificial Analysis says about a model, as opposed to OpenRouter. */
const MEASUREMENTS = [
  "aaSlug",
  "intelligence",
  "codingIndex",
  "mathIndex",
  "outputTokensPerSecond",
  "timeToFirstTokenSeconds",
] as const;
type Measurements = Partial<Pick<Doc<"aiModels">, (typeof MEASUREMENTS)[number]>>;

const measurementsOf = (row: Measurements | null | undefined): Measurements => {
  const out: Measurements = {};
  if (!row) return out;
  for (const field of MEASUREMENTS) {
    const value = row[field];
    if (value !== undefined) Object.assign(out, { [field]: value });
  }
  return out;
};

/**
 * Writes one sync's rows. With `measured` false the sync could not reach
 * the source of scores, so its rows carry no scores: a model keeps the ones
 * it had, or takes the pinned one, rather than losing them.
 */
export const upsert = internalMutation({
  args: { rows: v.array(rowValidator), measured: v.optional(v.boolean()) },
  handler: async (ctx, { rows, measured = true }) => {
    for (const row of rows) {
      const existing = await ctx.db
        .query("aiModels")
        .withIndex("by_model", (q) => q.eq("modelId", row.modelId))
        .first();
      let next = row;
      if (!measured) {
        let kept = measurementsOf(existing);
        if (kept.intelligence === undefined) {
          const benchmark = await pinnedMeasurement(ctx, row.modelId);
          if (benchmark) kept = { ...kept, ...measurementsOf(benchmark) };
        }
        next = { ...row, ...kept };
      }
      if (existing) await ctx.db.replace(existing._id, next);
      else await ctx.db.insert("aiModels", next);
    }
  },
});

/** Models OpenRouter has stopped listing: dropped rather than left stale. */
export const prune = internalMutation({
  args: { before: v.number() },
  handler: async (ctx, { before }) => {
    const stale = await ctx.db
      .query("aiModels")
      .filter((q) => q.lt(q.field("syncedAt"), before))
      .take(200);
    for (const row of stale) await ctx.db.delete(row._id);
    return { removed: stale.length };
  },
});

/** The catalog's models, strongest first, for the registry page. */
export const list = query({
  args: { all: v.optional(v.boolean()) },
  handler: async (ctx, { all }) => {
    if (!PUBLIC_MODELS && !(await ctx.auth.getUserIdentity())) throw new ConvexError("Unauthorized");
    const rows = all
      ? await ctx.db.query("aiModels").collect()
      : await ctx.db
          .query("aiModels")
          .withIndex("by_catalog", (q) => q.eq("inCatalog", true))
          .collect();
    // Where a measurement of a model is pinned (benchmarks.ts) it
    // is surer than what this table's own sync matched by name.
    const pinned = await pinnedMeasurements(ctx);
    for (const [i, row] of rows.entries()) {
      const bench = pinned.get(row.modelId);
      if (!bench) continue;
      rows[i] = {
        ...row,
        intelligence: bench.intelligence,
        outputTokensPerSecond: bench.outputTokensPerSecond ?? row.outputTokensPerSecond,
      };
    }
    return rows.sort((a, b) => {
      // Measured models first and strongest first among them; the rest
      // alphabetically, since nothing distinguishes them here.
      if (a.intelligence !== undefined && b.intelligence !== undefined) {
        return b.intelligence - a.intelligence;
      }
      if (a.intelligence !== undefined) return -1;
      if (b.intelligence !== undefined) return 1;
      return (b.releasedAt ?? 0) - (a.releasedAt ?? 0) || a.name.localeCompare(b.name);
    });
  },
});

/**
 * The models this organization actually runs on: every registry site
 * resolved, by default or by override. A model nobody has pointed a task
 * at is in the catalog but not in use, and the registry says which is
 * which rather than leaving a reader to guess.
 */
export const inUse = query({
  args: { organizationId: v.id("organizations") },
  handler: async (ctx, { organizationId }) => {
    await requireActiveMember(ctx, organizationId);
    const rows = await ctx.db
      .query("orgModelOverrides")
      .withIndex("by_org", (q) => q.eq("organizationId", organizationId))
      .collect();
    const overrides: OverrideRow[] = rows.map((r) => ({ key: r.key, model: r.model }));
    const extras = await readExtraModels(ctx, organizationId);

    const bySite = new Map<string, number>();
    for (const group of REGISTRY) {
      for (const site of group.sites) {
        const { model } = resolveSite(site.key, overrides, extras);
        bySite.set(model, (bySite.get(model) ?? 0) + 1);
      }
    }
    return Object.fromEntries(bySite);
  },
});

async function requireOrgAdmin(
  ctx: QueryCtx | MutationCtx,
  organizationId: Id<"organizations">,
): Promise<void> {
  const identity = await ctx.auth.getUserIdentity();
  if (!identity) throw new ConvexError("Unauthorized");
  const user = await ctx.db
    .query("users")
    .withIndex("by_clerk_id", (q) => q.eq("clerkId", identity.subject))
    .first();
  if (!user) throw new ConvexError("Unauthorized");
  const membership = await ctx.db
    .query("memberships")
    .withIndex("by_org_user", (q) => q.eq("orgId", organizationId).eq("userId", user._id))
    .unique();
  if (
    !membership ||
    membership.status !== "active" ||
    (membership.role !== "admin" && membership.role !== "owner")
  ) {
    throw new ConvexError("Only organization admins can change AI models");
  }
}

/**
 * The models this organization allows, as overrides on the default. The
 * default is the catalog: everything in it is available unless someone
 * turned it off, and nothing outside it is.
 */
export const access = query({
  args: { organizationId: v.id("organizations") },
  handler: async (ctx, { organizationId }) => {
    await requireActiveMember(ctx, organizationId);
    const rows = await ctx.db
      .query("orgModelAccess")
      .withIndex("by_org", (q) => q.eq("organizationId", organizationId))
      .collect();
    // One picture model is on from the start, for every account
    // (lib/ai/imageModel.ts): mates make pictures with it.
    const start: Record<string, boolean> = { [DEFAULT_IMAGE_MODEL]: true };
    return { ...start, ...Object.fromEntries(rows.map((r) => [r.modelId, r.enabled])) };
  },
});

export const setEnabled = mutation({
  args: {
    organizationId: v.id("organizations"),
    modelId: v.string(),
    enabled: v.boolean(),
  },
  handler: async (ctx, { organizationId, modelId, enabled }) => {
    await requireOrgAdmin(ctx, organizationId);

    // Anything the registry carries, which is everything OpenRouter
    // serves. A model enabled from outside the catalog is described from
    // its registry row (lib/ai/dynamicModels.ts) and checked against a
    // site's requirements exactly as a catalog model is.
    const known = await ctx.db
      .query("aiModels")
      .withIndex("by_model", (q) => q.eq("modelId", modelId))
      .first();
    if (!known) throw new ConvexError("That model is not in the registry");
    if (MODEL_CATALOG.some((m) => m.id === modelId && m.router)) {
      throw new ConvexError("The router is not a model to enable");
    }
    // Mates make pictures with the picture models that are on, so the
    // last one stays on.
    if (!enabled && makesImages(known) && (await enabledImageModels(ctx, organizationId, modelId)).length === 0) {
      throw new ConvexError("Keep one picture model on: mates make pictures with it. Turn another on first.");
    }
    const existing = await ctx.db
      .query("orgModelAccess")
      .withIndex("by_org_model", (q) =>
        q.eq("organizationId", organizationId).eq("modelId", modelId),
      )
      .first();
    if (existing) await ctx.db.patch(existing._id, { enabled, updatedAt: Date.now() });
    else await ctx.db.insert("orgModelAccess", { organizationId, modelId, enabled, updatedAt: Date.now() });
  },
});
