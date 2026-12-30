import { ConvexError, v } from "convex/values";
import { mutation, query } from "../_generated/server";
import type { QueryCtx } from "../_generated/server";
import type { Doc } from "../_generated/dataModel";
import {
  firstRunnable,
  modelOptionsFor,
  modelRejectionReason,
  readAllowedById,
  runnableSiteModel,
  savedModel,
} from "../lib/ai/modelAccess";
import { getCatalogModel, type CatalogModel } from "../lib/ai/catalog";
import { siteFit } from "../lib/ai/routable";
import { requireAppManager } from "./access";
import { builderMate, mateThinking } from "./builderMate";

// The model an app's builder runs on, and how long it thinks. Picked in the
// builder's message box and kept on the app's
// builder session. With nothing picked, the builder runs on what the
// organization's registry gives its site (Settings > Models), and thinks as
// the agent's own default has it.

/** The registry site the builder's turns run and are charged under. */
export const BUILDER_SITE = "apps.builder";

export const thinkingLevel = v.union(
  v.literal("off"),
  v.literal("minimal"),
  v.literal("low"),
  v.literal("medium"),
  v.literal("high"),
);

/**
 * What the builder runs on: the session's pick while the organization still
 * allows it, else the model of the mate it works as, else the registry's
 * model for the site, else the site's default, else Casuro Auto.
 */
export async function builderRunsOn(
  ctx: Pick<QueryCtx, "db">,
  app: Doc<"microApps">,
  session: Doc<"microAppSessions">,
): Promise<string> {
  const allowed = await readAllowedById(ctx as QueryCtx, app.organizationId);
  const overrides = (
    await ctx.db
      .query("orgModelOverrides")
      .withIndex("by_org", (q) => q.eq("organizationId", app.organizationId))
      .take(500)
  ).map((o) => ({ key: o.key, model: o.model }));
  const mate = await builderMate(ctx, session);
  return firstRunnable(allowed, siteFit(BUILDER_SITE), [
    session.builderModel,
    mate?.model && savedModel(mate.model),
    runnableSiteModel(BUILDER_SITE, overrides, allowed),
  ]);
}

/** A model the builder may put a sub-agent on, with what it needs to choose between them. */
export interface AgentModel {
  id: string;
  label: string;
  provider: string;
  tier: CatalogModel["tier"];
  /** USD per 1M tokens. */
  inputPer1M: number;
  outputPer1M: number;
}

const TIER_RANK: Record<CatalogModel["tier"], number> = { frontier: 0, standard: 1, economy: 2 };

/**
 * The models the builder may create sub-agents on (its create_agent tool):
 * every model the organization allows that fits the builder's site, the
 * strongest first (tier, then the dearer, then by id so the order never
 * flips). Catalog models only: a model known only to the organization's
 * registry needs its description sent to the host, which the builder's
 * seed does not carry.
 */
export function agentModels(allowed: Iterable<CatalogModel>, fits: (modelId: string) => boolean): AgentModel[] {
  const list: CatalogModel[] = [];
  for (const model of allowed) {
    if (model.deprecated || model.router || !getCatalogModel(model.id) || !fits(model.id)) continue;
    list.push(model);
  }
  return list
    .sort((a, b) => TIER_RANK[a.tier] - TIER_RANK[b.tier] || b.costPer1MOutput - a.costPer1MOutput || a.id.localeCompare(b.id))
    .map((m) => ({
      id: m.id,
      label: m.label,
      provider: m.provider,
      tier: m.tier,
      inputPer1M: m.costPer1MInput,
      outputPer1M: m.costPer1MOutput,
    }));
}

/** The models this app's builder may put sub-agents on (forAgent). */
export async function builderAgentModels(ctx: Pick<QueryCtx, "db">, app: Doc<"microApps">): Promise<AgentModel[]> {
  const allowed = await readAllowedById(ctx as QueryCtx, app.organizationId);
  const fit = siteFit(BUILDER_SITE);
  return agentModels(allowed.values(), (id) => !modelRejectionReason(allowed, fit, id));
}

/**
 * For the message box: the model picked (or the default it stands on), the
 * thinking level, and the models on offer. Null for anyone who may not
 * manage the app.
 */
export const choice = query({
  args: { appId: v.id("microApps") },
  handler: async (ctx, { appId }) => {
    let app: Doc<"microApps">;
    try {
      ({ app } = await requireAppManager(ctx, appId));
    } catch {
      return null;
    }
    const session = app.sessionId ? await ctx.db.get(app.sessionId) : null;
    if (!session) return null;
    // A saved choice is shown even once it is off, except the router where there is none.
    const saved = session.builderModel;
    const model = saved && savedModel(saved) === saved ? saved : await builderRunsOn(ctx, app, session);
    return {
      model,
      thinkingLevel: session.thinkingLevel ?? mateThinking(await builderMate(ctx, session)) ?? null,
      options: await modelOptionsFor(ctx, await readAllowedById(ctx, app.organizationId), siteFit(BUILDER_SITE), {
        router: { label: "Mates Auto" },
        current: [model],
      }),
    };
  },
});

export const setChoice = mutation({
  args: {
    appId: v.id("microApps"),
    model: v.optional(v.string()),
    thinkingLevel: v.optional(thinkingLevel),
  },
  handler: async (ctx, { appId, model: picked, thinkingLevel: level }) => {
    const model = picked === undefined ? undefined : savedModel(picked);
    const { app } = await requireAppManager(ctx, appId);
    const session = app.sessionId ? await ctx.db.get(app.sessionId) : null;
    if (!session) throw new ConvexError("This app has no builder yet");
    if (model !== undefined) {
      const refusal = modelRejectionReason(
        await readAllowedById(ctx, app.organizationId),
        siteFit(BUILDER_SITE),
        model,
      );
      if (refusal) throw new ConvexError(refusal);
    }
    await ctx.db.patch(session._id, {
      ...(model !== undefined ? { builderModel: model } : {}),
      ...(level !== undefined ? { thinkingLevel: level } : {}),
      updatedAt: Date.now(),
    });
    return null;
  },
});
