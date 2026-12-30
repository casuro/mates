import type { QueryCtx, MutationCtx } from "../../_generated/server";
import type { Doc, Id } from "../../_generated/dataModel";
import { MODEL_CATALOG, getCatalogModel, type CatalogModel, type Capability, type Tier } from "./catalog";
import { DEFAULT_MODEL, OFFERS_ALL_MODELS } from "./editionModels";
import { newestOfFamilies } from "./newestModels";

// Models an organization enabled that the hand-written catalog does not
// carry. The registry is the source of truth for what every model on
// OpenRouter can do (convex/ai/models.ts), so a row there is enough to
// describe one: capabilities come from the parameters it accepts and the
// modalities it takes, and the tier from how it scores.
//
// Derived rather than declared, which is the trade: the catalog's entries
// were read by a person, these were not. That is why the platform's own
// defaults still point at catalog models, and why a site's requirements
// are checked against these exactly as they are against the rest.

export interface RegistryRow {
  modelId: string;
  name: string;
  provider: string;
  inputModalities: string[];
  price1mInput: number;
  price1mOutput: number;
  supportsTools: boolean;
  supportsStructuredOutputs: boolean;
  contextLength?: number;
  intelligence?: number;
}

/** Enough context to hold a transcript and a rubric without truncating. */
const LONG_CONTEXT = 200_000;

/**
 * Where an unmeasured model lands. Without a score there is nothing to
 * rank it by, and "economy" is the reading that keeps it away from the
 * work that demands a frontier model.
 */
function tierFor(intelligence: number | undefined): Tier {
  if (intelligence === undefined) return "economy";
  if (intelligence >= 44) return "frontier";
  if (intelligence >= 30) return "standard";
  return "economy";
}

export function toCatalogModel(row: RegistryRow): CatalogModel {
  const capabilities: Capability[] = [];
  // Every chat model can be asked for JSON; structured output support is
  // what makes it reliable, and that is what the flag records.
  if (row.supportsStructuredOutputs) capabilities.push("json");
  if (row.inputModalities.includes("image")) capabilities.push("vision");
  if (row.supportsTools) capabilities.push("tools");
  if ((row.contextLength ?? 0) >= LONG_CONTEXT) capabilities.push("long_context");

  return {
    id: row.modelId,
    label: row.name.includes(":")
      ? row.name.slice(row.name.indexOf(":") + 1).trim()
      : row.name,
    // The catalog's Provider union only names the houses it carries; an
    // enabled model can come from anywhere OpenRouter serves.
    provider: row.provider as CatalogModel["provider"],
    tier: tierFor(row.intelligence),
    capabilities,
    costPer1MInput: row.price1mInput,
    costPer1MOutput: row.price1mOutput,
  };
}

/** Prices and answers of its own come at another time (":batch"), or it only points at another model ("~anthropic/...", "openrouter/auto"). */
const NOT_A_MODEL = /^~|^openrouter\/|:batch$/;

/** Whether an edition that offers all of OpenRouter's models offers this one before anyone touches its switch: it can use tools, and answers in words. */
export function isOffered(row: Pick<Doc<"aiModels">, "modelId" | "supportsTools" | "outputModalities">): boolean {
  return row.supportsTools && row.outputModalities.includes("text") && !row.outputModalities.includes("audio") && !NOT_A_MODEL.test(row.modelId);
}

/** Whether a model is on where no switch of its own was ever touched. */
export const startsOn = (row: Pick<Doc<"aiModels">, "modelId" | "supportsTools" | "outputModalities" | "inCatalog">): boolean =>
  row.inCatalog || (OFFERS_ALL_MODELS && isOffered(row));

/**
 * Every model of the registry that is on: `access` holds the switches that
 * were touched. The default comes first. The makers of the catalog come first, in its order, then the
 * others by name; within a maker the newest first. What is not its maker's
 * newest is marked `older`.
 */
export function offeredModels(rows: Doc<"aiModels">[], access: ReadonlyMap<string, boolean>): CatalogModel[] {
  const on = rows.filter((row) => access.get(row.modelId) ?? startsOn(row));
  const newest = new Set(newestOfFamilies(on.filter((row) => row.outputModalities.join() === "text")).map((row) => row.modelId));
  const makers = [...new Set(MODEL_CATALOG.map((m) => m.provider as string))];
  const place = (row: Doc<"aiModels">) => (makers.includes(row.provider) ? makers.indexOf(row.provider) : makers.length);
  return on
    // The default heads the list: what offers models without one chosen takes the first.
    .sort((a, b) => Number(b.modelId === DEFAULT_MODEL) - Number(a.modelId === DEFAULT_MODEL) || place(a) - place(b) || a.provider.localeCompare(b.provider) || (b.releasedAt ?? 0) - (a.releasedAt ?? 0) || a.modelId.localeCompare(b.modelId))
    .map((row) => {
      const model = getCatalogModel(row.modelId) ?? toCatalogModel(row);
      return newest.has(row.modelId) ? model : { ...model, older: true as const };
    });
}

async function readAccess(ctx: QueryCtx | MutationCtx, organizationId: Id<"organizations">): Promise<Map<string, boolean>> {
  const rows = await ctx.db
    .query("orgModelAccess")
    .withIndex("by_org", (q) => q.eq("organizationId", organizationId))
    .collect();
  return new Map(rows.map((row) => [row.modelId, row.enabled]));
}

/**
 * The models this organization may run that the catalog does not carry,
 * keyed by id: what an admin enabled, and, where the edition offers all of
 * them, every other one nobody switched off. `only`: just these, for a
 * caller that has their names.
 */
export async function readExtraModels(
  ctx: QueryCtx | MutationCtx,
  organizationId: Id<"organizations">,
  only?: string[],
): Promise<Map<string, CatalogModel>> {
  if (OFFERS_ALL_MODELS) {
    const switches = await readAccess(ctx, organizationId);
    const rows = only
      ? (await Promise.all([...new Set(only)].map((id) => ctx.db.query("aiModels").withIndex("by_model", (q) => q.eq("modelId", id)).first()))).filter((row) => row !== null)
      : await ctx.db.query("aiModels").collect();
    return new Map(offeredModels(rows, switches).filter((m) => !getCatalogModel(m.id)).map((m) => [m.id, m]));
  }
  const access = await ctx.db
    .query("orgModelAccess")
    .withIndex("by_org", (q) => q.eq("organizationId", organizationId))
    .collect();
  const wanted = access.filter((a) => a.enabled);
  if (wanted.length === 0) return new Map();

  const extras = new Map<string, CatalogModel>();
  for (const row of wanted) {
    const model = await ctx.db
      .query("aiModels")
      .withIndex("by_model", (q) => q.eq("modelId", row.modelId))
      .first();
    // Enabled but no longer served: leaving it out is what makes a task
    // pointed at it fall back rather than fail.
    if (!model || model.inCatalog) continue;
    extras.set(model.modelId, toCatalogModel(model));
  }
  return extras;
}

/**
 * The models this organization may run: every catalog model unless an
 * admin turned it off, plus whatever they enabled from the wider registry.
 * Routers and deprecated models are not in it - the first is a choice over
 * this list rather than a member of it, the second is kept only so old
 * settings still resolve. The pure half is separate so it can be tested
 * without a database.
 */
export function allowedModels(
  disabled: ReadonlySet<string>,
  extras: Iterable<CatalogModel>,
  base: readonly CatalogModel[] = defaultModels(),
  enabled: ReadonlySet<string> = new Set(),
): CatalogModel[] {
  const fromBase = base.filter((m) => !disabled.has(m.id));
  // A catalog model outside the base is allowed only when a row says so,
  // like a model from the wider registry.
  const inBase = new Set(base.map((m) => m.id));
  const fromCatalog = MODEL_CATALOG.filter(
    (m) => !m.router && !m.deprecated && !inBase.has(m.id) && enabled.has(m.id),
  );
  return [...fromBase, ...fromCatalog, ...extras];
}

/** What an organization allows before anyone touches the switches: the whole catalog. */
export function defaultModels(): CatalogModel[] {
  return MODEL_CATALOG.filter((m) => !m.router && !m.deprecated);
}

export async function readAllowedModels(
  ctx: QueryCtx | MutationCtx,
  organizationId: Id<"organizations">,
): Promise<CatalogModel[]> {
  if (OFFERS_ALL_MODELS) {
    const switches = await readAccess(ctx, organizationId);
    const rows = await ctx.db.query("aiModels").collect();
    // Before the first sync, and only then, the catalog stands in.
    return rows.length > 0 ? offeredModels(rows, switches) : defaultModels().filter((m) => switches.get(m.id) !== false);
  }
  const access = await ctx.db
    .query("orgModelAccess")
    .withIndex("by_org", (q) => q.eq("organizationId", organizationId))
    .collect();
  const disabled = new Set(access.filter((a) => !a.enabled).map((a) => a.modelId));
  const enabled = new Set(access.filter((a) => a.enabled).map((a) => a.modelId));
  const extras = await readExtraModels(ctx, organizationId);
  return allowedModels(disabled, extras.values(), defaultModels(), enabled);
}

/**
 * What the flue runtime needs to call a model it has never heard of. Its
 * OpenRouter provider fails fast on an id outside pi-ai's built-in catalog
 * (apps/agents/flue/src/providers.ts), so a mate's seed carries this for every
 * model the turn may run on and the runtime registers the ones it lacks.
 * Read straight off the registry row: OpenRouter is the source of truth
 * for what a model is, and this is that row with the fields flue reads.
 */
export interface ModelSpec {
  id: string;
  name: string;
  contextLength?: number;
  maxCompletionTokens?: number;
  inputModalities: string[];
  supportsReasoning: boolean;
  price1mInput: number;
  price1mOutput: number;
  price1mCacheRead?: number;
  price1mCacheWrite?: number;
  /**
   * The model can put pictures in its own reply. The flue runtime then
   * asks for them and keeps what it draws (apps/agents/flue
   * src/drawn-images.ts).
   */
  drawsImages?: true;
}

export function toModelSpec(row: Doc<"aiModels">): ModelSpec {
  return {
    id: row.modelId,
    name: row.name,
    ...(row.contextLength !== undefined ? { contextLength: row.contextLength } : {}),
    ...(row.maxCompletionTokens !== undefined
      ? { maxCompletionTokens: row.maxCompletionTokens }
      : {}),
    inputModalities: row.inputModalities,
    supportsReasoning: row.supportsReasoning,
    price1mInput: row.price1mInput,
    price1mOutput: row.price1mOutput,
    ...(row.price1mCacheRead !== undefined ? { price1mCacheRead: row.price1mCacheRead } : {}),
    ...(row.price1mCacheWrite !== undefined ? { price1mCacheWrite: row.price1mCacheWrite } : {}),
    ...(row.outputModalities.includes("image") ? { drawsImages: true as const } : {}),
  };
}
