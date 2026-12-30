import { v } from "convex/values";
import type { Doc } from "../_generated/dataModel";
import { internalAction, internalMutation, query, type MutationCtx, type QueryCtx } from "../_generated/server";
import { internal } from "../_generated/api";
import { MODEL_CATALOG } from "../lib/ai/catalog";
import { costPerTask } from "../lib/ai/routing";
import { fetchAaModels } from "../lib/ai/artificialAnalysis";

// What each model scores and costs, from artificialanalysis.ai.
//
// They publish one row per model per reasoning effort, so the catalog pins
// the exact slug it means (CatalogModel.aaSlug) and this only ever reads
// those. A model without a pin stays unmeasured, which keeps it out of the
// router rather than guessing a score for it.
//
// Refreshed weekly by cron; prices and scores both move as providers ship.

// What we are actually billed. Catalog ids are OpenRouter slugs, so this
// needs no pinning; it is public and needs no key.
const OPENROUTER_MODELS = "https://openrouter.ai/api/v1/models";

export const sync = internalAction({
  args: {},
  handler: async (ctx) => {
    const key = process.env.ARTIFICIAL_ANALYSIS_API_KEY;
    // Said in the result rather than logged: whoever runs this by hand
    // sees it, and the cron's record carries it.
    if (!key) return { synced: 0, skipped: 0, reason: "ARTIFICIAL_ANALYSIS_API_KEY is not set" };
    const aa = await fetchAaModels(key);
    if (!aa.ok) throw new Error(aa.reason);
    const bySlug = new Map(aa.models.map((m) => [m.slug, m]));

    const orRes = await fetch(OPENROUTER_MODELS);
    const orBody = orRes.ok
      ? ((await orRes.json()) as {
          data?: { id: string; pricing?: { prompt?: string; completion?: string } }[];
        })
      : { data: [] };
    const orById = new Map(
      (orBody.data ?? []).map((m) => [
        m.id,
        {
          input: Number(m.pricing?.prompt ?? 0) * 1_000_000,
          output: Number(m.pricing?.completion ?? 0) * 1_000_000,
        },
      ]),
    );

    const rows: {
      modelId: string;
      aaSlug: string;
      intelligence: number;
      orPrice1mInput?: number;
      orPrice1mOutput?: number;
      codingIndex?: number;
      mathIndex?: number;
      price1mInput: number;
      price1mOutput: number;
      price1mBlended: number;
      costPerTask: number;
      outputTokensPerSecond?: number;
      timeToFirstTokenSeconds?: number;
      fetchedAt: number;
    }[] = [];
    let skipped = 0;
    // The pins Artificial Analysis gave no score or price for this time.
    // Their rows keep the last score they had, which goes stale quietly:
    // since the legacy endpoint was retired (2026-11-04) a key that is not
    // Pro reads the free list, and that list scores only some models.
    const unscored: string[] = [];

    for (const model of MODEL_CATALOG) {
      if (!model.aaSlug) continue;
      const found = bySlug.get(model.aaSlug);
      const intelligence = found?.intelligence;
      const input = found?.price1mInput;
      const output = found?.price1mOutput;
      // A row with no score or no price cannot be ranked, and a stale row
      // beats a wrong one: leave whatever is already stored alone.
      if (
        !found ||
        intelligence === undefined ||
        input === undefined ||
        output === undefined
      ) {
        skipped += 1;
        unscored.push(model.aaSlug);
        continue;
      }
      const orPrice = orById.get(model.id);
      rows.push({
        modelId: model.id,
        aaSlug: model.aaSlug,
        intelligence,
        ...(orPrice ? { orPrice1mInput: orPrice.input, orPrice1mOutput: orPrice.output } : {}),
        ...(found.codingIndex !== undefined ? { codingIndex: found.codingIndex } : {}),
        ...(found.mathIndex !== undefined ? { mathIndex: found.mathIndex } : {}),
        price1mInput: input,
        price1mOutput: output,
        price1mBlended: found.price1mBlended ?? (input * 3 + output) / 4,
        costPerTask: costPerTask(input, output),
        ...(found.outputTokensPerSecond !== undefined
          ? { outputTokensPerSecond: found.outputTokensPerSecond }
          : {}),
        ...(found.timeToFirstTokenSeconds !== undefined
          ? { timeToFirstTokenSeconds: found.timeToFirstTokenSeconds }
          : {}),
        fetchedAt: Date.now(),
      });
    }

    await ctx.runMutation(internal.ai.benchmarks.replace, { rows });
    if (unscored.length > 0) {
      // eslint-disable-next-line no-console -- the cron's log is where a score that stopped moving is looked for
      console.warn(
        `[benchmarks] ${unscored.length} pinned models kept their old score, Artificial Analysis gave none: ${unscored.join(", ")}`,
      );
    }
    return { synced: rows.length, skipped, unscored };
  },
});

export const replace = internalMutation({
  args: {
    rows: v.array(
      v.object({
        modelId: v.string(),
        aaSlug: v.string(),
        intelligence: v.number(),
        orPrice1mInput: v.optional(v.number()),
        orPrice1mOutput: v.optional(v.number()),
        codingIndex: v.optional(v.number()),
        mathIndex: v.optional(v.number()),
        price1mInput: v.number(),
        price1mOutput: v.number(),
        price1mBlended: v.number(),
        costPerTask: v.number(),
        outputTokensPerSecond: v.optional(v.number()),
        timeToFirstTokenSeconds: v.optional(v.number()),
        fetchedAt: v.number(),
      }),
    ),
  },
  handler: async (ctx, { rows }) => {
    for (const row of rows) {
      const existing = await ctx.db
        .query("modelBenchmarks")
        .withIndex("by_model", (q) => q.eq("modelId", row.modelId))
        .first();
      if (existing) await ctx.db.patch(existing._id, row);
      else await ctx.db.insert("modelBenchmarks", row);
    }
  },
});

/** Every measured model, strongest first. Public: the settings UI shows it. */
export const list = query({
  args: {},
  handler: async (ctx) => {
    const rows = await ctx.db.query("modelBenchmarks").collect();
    return rows.sort((a, b) => b.intelligence - a.intelligence);
  },
});

/** A model measured by a pinned Artificial Analysis row (ai/benchmarks.ts). */
export type PinnedMeasurement = Doc<"modelBenchmarks">;

/** A model's pinned measurement, for the registry (ai/models.ts). */
export async function pinnedMeasurement(ctx: QueryCtx | MutationCtx, modelId: string): Promise<PinnedMeasurement | null> {
  return await ctx.db
    .query("modelBenchmarks")
    .withIndex("by_model", (q) => q.eq("modelId", modelId))
    .first();
}

export async function pinnedMeasurements(ctx: QueryCtx): Promise<Map<string, PinnedMeasurement>> {
  return new Map((await ctx.db.query("modelBenchmarks").collect()).map((b) => [b.modelId, b]));
}
