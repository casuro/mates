import { ConvexError } from "convex/values";
import { query } from "../_generated/server";
import type { Doc } from "../_generated/dataModel";
import { pinnedMeasurements } from "./benchmarks";
import { MODEL_CATALOG } from "../lib/ai/catalog";
import { DEFAULT_IMAGE_MODEL } from "../lib/ai/imageModel";
import { startsOn } from "../lib/ai/dynamicModels";
import { OFFERS_ALL_MODELS, PUBLIC_MODELS } from "../lib/ai/editionModels";
import { newestOfFamilies } from "../lib/ai/newestModels";

/**
 * What anyone may read about a model we offer, signed in or not. Named one
 * by one: a column added to `aiModels` stays private until it is added here
 * and to the shape GET /api/models answers in (src/lib/public-models.ts).
 */
const PUBLIC_FIELDS = [
  "modelId",
  "name",
  "provider",
  "description",
  "tier",
  "releasedAt",
  "contextLength",
  "maxCompletionTokens",
  "inputModalities",
  "outputModalities",
  "supportsTools",
  "supportsReasoning",
  "price1mInput",
  "price1mOutput",
  "price1mCacheRead",
  "price1mCacheWrite",
  "outputTokensPerSecond",
  "timeToFirstTokenSeconds",
  "intelligence",
  "codingIndex",
  "mathIndex",
] as const;

type Row = Pick<Doc<"aiModels">, (typeof PUBLIC_FIELDS)[number]>;
/** Casuro Auto has no price, and whether it thinks is its choice's. */
type PerChoice = "price1mInput" | "price1mOutput" | "supportsReasoning";
export type PublicModelRow = Omit<Row, PerChoice> & Partial<Pick<Row, PerChoice>>;

/** The makers whose new models are offered as they come out: the catalog's. */
const MAKERS = new Set<string>(MODEL_CATALOG.filter((m) => !m.router).map((m) => m.provider));

/** Casuro Auto is in the catalog but not in the registry: it is a choice of model, not a model. */
const ROUTERS: PublicModelRow[] = MODEL_CATALOG.filter((m) => m.router).map((m) => ({
  modelId: m.id,
  name: m.label,
  provider: m.provider,
  description: "Picks the model for each turn from the ones your organization allows.",
  tier: m.tier,
  inputModalities: m.capabilities.includes("vision") ? ["text", "image"] : ["text"],
  outputModalities: ["text"],
  supportsTools: m.capabilities.includes("tools"),
}));

/**
 * The models we offer, for the public list at /api/models: Casuro Auto,
 * then by name the catalog's, the picture model everyone starts with, and
 * the newest of each family from the catalog's makers, or every one that is
 * on from the start where the edition offers them all. Nothing at all when
 * the registry has not been read, so that is not taken for a short list.
 */
export const list = query({
  args: {},
  handler: async (ctx): Promise<PublicModelRow[]> => {
    if (!PUBLIC_MODELS && !(await ctx.auth.getUserIdentity())) throw new ConvexError("Unauthorized");
    const rows = await ctx.db.query("aiModels").collect();
    if (!rows.length) return [];
    const current = new Set(
      newestOfFamilies(
        rows.filter((row) => MAKERS.has(row.provider) && row.outputModalities.join() === "text" && row.price1mInput > 0),
      ).map((row) => row.modelId),
    );
    // The pinned benchmark is surer than the score matched by name, as on
    // Settings > Models (ai/models.ts `list`), so both show one number.
    const pinned = await pinnedMeasurements(ctx);
    const offered = rows
      .filter((row) => row.inCatalog || row.modelId === DEFAULT_IMAGE_MODEL || (OFFERS_ALL_MODELS ? startsOn(row) : current.has(row.modelId)))
      .map((row) => {
        const bench = pinned.get(row.modelId);
        const known = bench
          ? {
              ...row,
              intelligence: bench.intelligence,
              outputTokensPerSecond: bench.outputTokensPerSecond ?? row.outputTokensPerSecond,
            }
          : row;
        return Object.fromEntries(PUBLIC_FIELDS.map((field) => [field, known[field]])) as Row;
      })
      .sort((a, b) => a.name.localeCompare(b.name));
    return [...ROUTERS, ...offered];
  },
});
