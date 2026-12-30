import type { Doc, Id } from "../../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../../_generated/server";
import { getSite } from "./registry";
import {
  hasCapabilities,
  meetsMinimumTier,
  type Capability,
  type CatalogModel,
  type Tier,
} from "./catalog";
import { readAllowedModels, toModelSpec, type ModelSpec } from "./dynamicModels";
import { routingOrder, type RoutingCandidate } from "./routing";

// What Casuro Auto may choose between, for any surface that runs on it.
//
// A mate was the first thing set to the router; an app's builder and every
// registry site can be now. They all draw from the same pool: the models
// the organization allows (lib/ai/dynamicModels.ts) that carry a measured
// score and price, cut down to what the surface needs - a coding agent
// needs tools. The seed carries the pool so the
// decision costs one model call rather than a database round trip
// inside the turn.

/** What a surface needs of a model; a registry site's own terms. */
export interface RoutingFit {
  requires?: Capability[];
  minimumTier?: Tier;
}

/** The fit a registry site imposes, so a router there chooses only what the site accepts. */
export function siteFit(siteKey: string): RoutingFit {
  const site = getSite(siteKey);
  return site ? { requires: site.requires, minimumTier: site.minimumTier } : {};
}

export interface RoutingSeed {
  /** Every model the turn may run on, described for the runtime (providers.ts). */
  models: ModelSpec[];
  /** The pool, cheapest first, with what each scores and costs. */
  candidates: RoutingCandidate[];
}

/** The registry row for a model, or null when OpenRouter no longer lists it. */
export async function registryRow(
  ctx: QueryCtx | MutationCtx,
  modelId: string,
): Promise<Doc<"aiModels"> | null> {
  return await ctx.db
    .query("aiModels")
    .withIndex("by_model", (q) => q.eq("modelId", modelId))
    .first();
}

/** The runtime descriptions of some pinned models, for a seed that names them. */
export async function modelSpecsFor(
  ctx: QueryCtx | MutationCtx,
  ids: Iterable<string>,
): Promise<ModelSpec[]> {
  const specs: ModelSpec[] = [];
  for (const id of new Set(ids)) {
    const row = await registryRow(ctx, id);
    if (row) specs.push(toModelSpec(row));
  }
  return specs;
}

/**
 * The pool for one organization and one surface. The score comes from the
 * benchmark table where the catalog pins an exact Artificial Analysis row,
 * and from the registry's own measurement for a model enabled beyond the
 * catalog. Unmeasured models are left out rather than guessed at, so a
 * sync that has never run routes nothing and the caller falls back.
 */
export async function routingSeedFor(
  ctx: QueryCtx | MutationCtx,
  organizationId: Id<"organizations">,
  fit: RoutingFit = {},
): Promise<RoutingSeed> {
  const allowed = await readAllowedModels(ctx, organizationId);
  return await routableAmong(ctx, allowed, fit);
}

export async function routableAmong(
  ctx: QueryCtx | MutationCtx,
  allowed: Iterable<CatalogModel>,
  fit: RoutingFit = {},
): Promise<RoutingSeed> {
  const benchmarks = await ctx.db.query("modelBenchmarks").collect();
  const byModel = new Map(benchmarks.map((b) => [b.modelId, b]));
  const models: ModelSpec[] = [];
  const candidates: RoutingCandidate[] = [];
  for (const model of allowed) {
    const row = await registryRow(ctx, model.id);
    if (row) models.push(toModelSpec(row));
    const pinned = byModel.get(model.id);
    const intelligence = pinned?.intelligence ?? row?.intelligence;
    const costPerTask = pinned?.costPerTask ?? row?.costPerTask;
    if (intelligence === undefined || costPerTask === undefined) continue;
    // The registry knows what a model takes better than the catalog's
    // hand-written flags; a turn with a picture is routed on that.
    const sees = row?.inputModalities.includes("image") ?? false;
    const capabilities =
      sees && !model.capabilities.includes("vision") ? [...model.capabilities, "vision" as const] : model.capabilities;
    const fitted = { ...model, capabilities };
    if (fit.requires && !hasCapabilities(fitted, fit.requires)) continue;
    if (fit.minimumTier && !meetsMinimumTier(fitted, fit.minimumTier)) continue;
    candidates.push({
      id: model.id,
      label: model.label,
      intelligence,
      costPerTask,
      capabilities,
      tier: model.tier,
    });
  }
  return { models, candidates: routingOrder(candidates) };
}
