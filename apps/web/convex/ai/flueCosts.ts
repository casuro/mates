import { v } from "convex/values";
import { mutation, type MutationCtx } from "../_generated/server";
import type { Id } from "../_generated/dataModel";
import {
  costEventKey,
  settleCostEvent,
  startCostEvent,
  toMicros,
  type CostEventIdentity,
} from "../lib/ai/costLedger";
import { EXTRA_COST_SITES, costSite } from "../lib/ai/costSites";
import { requireServerSecret } from "../lib/serverSecret";
import { parseChannelConversationId, parsePrincipal } from "../lib/mateChannels";
import {
  IMAGE_DAILY_CREDITS,
  WEB_TASK_DAILY_CREDITS,
  heldSpendRefusal,
} from "../billing/credits";

// Every model turn the flue runtime makes, booked to whoever it was for.
//
// A flue conversation id IS the thing it works on: a microAppSessions id
// for an app's builder, a mates id for a mate, `ch:<channelId>:ag:<mateId>`
// for a mate in a channel (paid by the channel's chargeTo). So the owner is
// resolved from the instance rather than passed in, which is what lets one
// recorder serve all three.

interface FlueOwner {
  ownerType: "organization" | "user" | "platform";
  organizationId?: Id<"organizations">;
  userId?: Id<"users">;
  siteKey: string;
  subjectType: string;
  subjectId: string;
}

export async function resolveOwner(
  ctx: MutationCtx,
  instanceId: string,
  agent: string,
): Promise<FlueOwner | null> {
  // A mate in a channel: the turn is the
  // mate's, but its payer pays for it, never the mate's owner for being
  // asked. The payer is the one on the latest wake of this mate in this
  // channel (channelWake.ts payerFor), else the channel's chargeTo, both
  // rows Convex wrote, so nothing Flue or a model says moves the charge.
  const inChannel = parseChannelConversationId(instanceId);
  if (inChannel) {
    const channelId = ctx.db.normalizeId("mateChannels", inChannel.channelId);
    const mateId = ctx.db.normalizeId("mates", inChannel.mateId);
    const channel = channelId ? await ctx.db.get(channelId) : null;
    const mate = mateId ? await ctx.db.get(mateId) : null;
    const wake =
      channel && mate
        ? await ctx.db
            .query("mateChannelWakes")
            .withIndex("by_channel_mate_time", (q) => q.eq("channelId", channel._id).eq("mateId", mate._id))
            .order("desc")
            .first()
        : null;
    const payer = channel ? parsePrincipal(wake?.chargeTo ?? channel.chargeTo) : null;
    const userId = payer?.kind === "user" ? ctx.db.normalizeId("users", payer.userId) : null;
    if (!channel || !mate || !userId || mate.organizationId !== channel.organizationId) return null;
    return {
      ownerType: "organization",
      organizationId: channel.organizationId,
      userId,
      siteKey: "mates.turn",
      subjectType: "mate",
      subjectId: mate._id,
    };
  }

  // A flue instance id is opaque here, so ask Convex which table it belongs
  // to rather than guessing and catching. normalizeId returns null for an id
  // of any other table, which is exactly the test we want.
  // An app's builder (apps/agents/flue/src/agents/micro-app-builder.ts): its
  // conversation id is the microAppSessions id, and the person who created
  // the app pays.
  const appSessionId = ctx.db.normalizeId("microAppSessions", instanceId);
  if (appSessionId) {
    const session = await ctx.db.get(appSessionId);
    if (!session) return null;
    return {
      ownerType: "organization",
      organizationId: session.organizationId,
      userId: session.createdBy,
      siteKey: "apps.builder",
      subjectType: "microApp",
      subjectId: session.appId,
    };
  }

  const mateId = ctx.db.normalizeId("mates", instanceId);
  if (mateId) {
    const mate = await ctx.db.get(mateId);
    if (!mate) return null;
    return {
      ownerType: "organization",
      organizationId: mate.organizationId,
      userId: mate.ownerId,
      siteKey: "mates.turn",
      subjectType: "mate",
      subjectId: instanceId,
    };
  }

  return null;
}

async function identityFor(
  ctx: MutationCtx,
  args: { instanceId: string; turnId: string; agent: string; provider: string; model: string; routed?: boolean },
): Promise<CostEventIdentity | null> {
  const owner = await resolveOwner(ctx, args.instanceId, args.agent);
  if (!owner) return null;
  const site = costSite(owner.siteKey);
  return {
    idempotencyKey: costEventKey(`flue:${args.instanceId}:${args.turnId}`),
    occurredAt: Date.now(),
    ownerType: owner.ownerType,
    ...(owner.organizationId ? { organizationId: owner.organizationId } : {}),
    ...(owner.userId ? { userId: owner.userId } : {}),
    siteKey: owner.siteKey,
    costCategory: site.costCategory,
    recordedBy: "flue",
    provider: args.provider,
    model: args.model,
    unit: "tokens",
    subjectType: owner.subjectType,
    subjectId: owner.subjectId,
    correlationId: args.instanceId,
    ...(args.routed ? { routed: true } : {}),
  };
}

const identityArgs = {
  secret: v.string(),
  instanceId: v.string(),
  turnId: v.string(),
  agent: v.string(),
  provider: v.string(),
  model: v.string(),
  /**
   * The turn runs on the model Casuro Auto picked for it (apps/agents/flue
   * src/routing.ts). Optional: a runtime built before it sends nothing.
   */
  routed: v.optional(v.boolean()),
};

/** Opens the row as soon as flue has chosen a provider and a model. */
export const start = mutation({
  args: identityArgs,
  handler: async (ctx, args) => {
    requireServerSecret(args.secret);
    const identity = await identityFor(ctx, args);
    if (!identity) return null;
    return await startCostEvent(ctx, identity);
  },
});

const usageArgs = v.object({
  /**
   * The whole prompt, cache included (apps/agents/flue src/turn-usage.ts).
   * A runtime built before it sent pi-ai's prompt less the cache here.
   */
  input: v.optional(v.number()),
  /** The whole completion, reasoning included. */
  output: v.optional(v.number()),
  totalTokens: v.optional(v.number()),
  /** How much of the prompt the provider read from and wrote to its cache. */
  cacheRead: v.optional(v.number()),
  cacheWrite: v.optional(v.number()),
  /** How much of the completion was reasoning. */
  reasoning: v.optional(v.number()),
  costUsd: v.optional(v.number()),
  /**
   * True when costUsd is OpenRouter's own figure for the generation
   * rather than pi-ai's price table, which holds zeros for the models we
   * register ourselves. Without it a GLM turn records as free.
   */
  costIsProviderReported: v.optional(v.boolean()),
});

/**
 * Settles the row. Starts it first: a host restart can lose the opening
 * delivery, and a completed turn should be durable either way.
 */
export const record = mutation({
  args: {
    ...identityArgs,
    providerRequestId: v.optional(v.string()),
    usage: v.optional(usageArgs),
    error: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    requireServerSecret(args.secret);
    const identity = await identityFor(ctx, args);
    if (!identity) return null;
    await startCostEvent(ctx, identity);
    return await settleCostEvent(ctx, {
      idempotencyKey: identity.idempotencyKey,
      status: args.error ? "failed" : "completed",
      settledAt: Date.now(),
      inputTokens: args.usage?.input,
      outputTokens: args.usage?.output,
      cacheReadTokens: args.usage?.cacheRead,
      cacheWriteTokens: args.usage?.cacheWrite,
      reasoningTokens: args.usage?.reasoning,
      quantity: args.usage?.totalTokens,
      costMicros:
        args.usage?.costUsd === undefined ? undefined : toMicros(args.usage.costUsd),
      costStatus: args.error
        ? "unknown"
        : args.usage?.costUsd === undefined
          ? "unavailable"
          : args.usage.costIsProviderReported
            ? "provider_reported"
            : "estimated",
      providerRequestId: args.providerRequestId,
      error: args.error,
    });
  },
});

/**
 * One routing decision: an agent on Casuro Auto asked Jev which model should
 * take this turn (apps/agents/flue/src/routing.ts). The owner is resolved from
 * the instance the way a turn's is, so the question is billed beside the
 * turn it decided: a mate's under its own routing site, anyone else's
 * under the site of the turn itself, as a request rather than tokens.
 * `mateId` is the older spelling of `instanceId`, kept for a runtime
 * built before anything but a mate could route.
 */
export const recordRouting = mutation({
  args: {
    secret: v.string(),
    instanceId: v.optional(v.string()),
    mateId: v.optional(v.string()),
    agent: v.optional(v.string()),
    turnId: v.string(),
    model: v.string(),
    costUsd: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    requireServerSecret(args.secret);
    const instanceId = args.instanceId ?? args.mateId;
    if (!instanceId) return null;
    const owner = await resolveOwner(ctx, instanceId, args.agent ?? "lead");
    if (!owner) return null;
    const siteKey = owner.subjectType === "mate" ? "mates.route" : owner.siteKey;
    const site = costSite(siteKey);
    const identity: CostEventIdentity = {
      idempotencyKey: costEventKey(`flue-route:${instanceId}:${args.turnId}`),
      occurredAt: Date.now(),
      ownerType: owner.ownerType,
      ...(owner.organizationId ? { organizationId: owner.organizationId } : {}),
      ...(owner.userId ? { userId: owner.userId } : {}),
      siteKey,
      costCategory: site.costCategory,
      recordedBy: "flue",
      provider: "openrouter",
      model: args.model,
      // A decision, not a completion: tokens are the wrong unit for it.
      unit: "requests",
      subjectType: owner.subjectType,
      subjectId: owner.subjectId,
      correlationId: instanceId,
      routed: true,
    };
    await startCostEvent(ctx, identity);
    return await settleCostEvent(ctx, {
      idempotencyKey: identity.idempotencyKey,
      status: "completed",
      settledAt: Date.now(),
      quantity: 1,
      costMicros: args.costUsd === undefined ? undefined : toMicros(args.costUsd),
      costStatus: args.costUsd === undefined ? "unavailable" : "provider_reported",
    });
  },
});

/** The ledger identity of a flue tool's call: one row per call, under the instance's owner. */
function toolCallIdentity(
  owner: FlueOwner,
  args: { instanceId: string; callId: string; siteKey: string; provider: string; model: string; unit: string },
): CostEventIdentity {
  return {
    idempotencyKey: costEventKey(`flue-tool:${args.instanceId}:${args.callId}`),
    occurredAt: Date.now(),
    ownerType: owner.ownerType,
    ...(owner.organizationId ? { organizationId: owner.organizationId } : {}),
    ...(owner.userId ? { userId: owner.userId } : {}),
    siteKey: args.siteKey,
    costCategory: costSite(args.siteKey).costCategory,
    recordedBy: "flue",
    provider: args.provider,
    model: args.model,
    unit: args.unit,
    subjectType: owner.subjectType,
    subjectId: owner.subjectId,
    correlationId: args.instanceId,
  };
}

const toolCallArgs = {
  secret: v.string(),
  instanceId: v.string(),
  callId: v.string(),
  siteKey: v.string(),
  provider: v.string(),
  model: v.string(),
  unit: v.string(),
};

/** Sites priced up front and gated before the call, with their daily cap in credits and what the cap is called. */
const GATED_TOOL_SITES: Record<string, { dailyCredits: number; allowance: string }> = {
  "mates.web_task": { dailyCredits: WEB_TASK_DAILY_CREDITS, allowance: "web-task" },
  "mates.generate_image": { dailyCredits: IMAGE_DAILY_CREDITS, allowance: "picture" },
};

/**
 * Asked before a metered tool call that can cost up to `maxCostUsd`: a
 * mate's web_task (apps/agents/flue src/web-tools.ts) or generate_image
 * (src/image-tools.ts). Refused when the
 * owner's wallet could not cover the worst case (`coverRefusal`, the
 * rule a mate's send is held to plus the worst case on plans that stop),
 * or when the organization's spend on the site today would pass its daily
 * cap. A run still in flight counts at the worst case too, so two at once
 * cannot both slip under the cap. Allowed, the call's ledger row is opened
 * here as `attempted`, and recordToolCall settles it with what it cost.
 */
export const authorizeToolSpend = mutation({
  args: { ...toolCallArgs, maxCostUsd: v.number() },
  handler: async (ctx, args): Promise<{ ok: true } | { ok: false; reason: string }> => {
    requireServerSecret(args.secret);
    const gated = GATED_TOOL_SITES[args.siteKey];
    if (gated === undefined) throw new Error(`Not a gated flue tool cost site: ${args.siteKey}`);
    const { dailyCredits, allowance } = gated;
    const owner = await resolveOwner(ctx, args.instanceId, "lead");
    const org = owner?.organizationId ? await ctx.db.get(owner.organizationId) : null;
    if (!owner || !org || !owner.userId) return { ok: false, reason: "This conversation has no organization to bill." };

    const maxMicros = toMicros(args.maxCostUsd);
    const refused = await heldSpendRefusal(ctx, org, owner.userId, {
      siteKey: args.siteKey,
      maxMicros,
      heldMicros: maxMicros,
      dailyCredits,
      allowance,
    });
    if (refused) return { ok: false, reason: refused };

    await startCostEvent(ctx, toolCallIdentity(owner, args));
    return { ok: true };
  },
});

/**
 * One call a flue agent's own tool made to a provider that is not a model:
 * a mate's web_search, web_fetch or web_task through TinyFish (apps/agents/flue
 * src/web-tools.ts), or a picture through OpenRouter's Image API
 * (src/image-tools.ts). The owner is resolved from the instance as a turn's
 * is; the site must be one of EXTRA_COST_SITES, so the secret cannot mint
 * rows under a registry site or a key nobody named. Billed by volume
 * (`quantity` of `unit`): `costUsd` is the provider's published rate times
 * the volume (`estimated`; zero inside TinyFish's free allowance), or the
 * provider's own figure when `costIsProviderReported`. A web_task's or a
 * picture's row was opened by authorizeToolSpend and is settled here; credits follow the
 * settled row as for a model call (billing/credits.ts meterCost).
 */
export const recordToolCall = mutation({
  args: {
    ...toolCallArgs,
    quantity: v.number(),
    costUsd: v.optional(v.number()),
    costIsProviderReported: v.optional(v.boolean()),
    error: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    requireServerSecret(args.secret);
    if (!EXTRA_COST_SITES[args.siteKey]) throw new Error(`Unknown flue tool cost site: ${args.siteKey}`);
    const owner = await resolveOwner(ctx, args.instanceId, "lead");
    if (!owner) return null;
    const identity = toolCallIdentity(owner, args);
    await startCostEvent(ctx, identity);
    return await settleCostEvent(ctx, {
      idempotencyKey: identity.idempotencyKey,
      status: args.error ? "failed" : "completed",
      settledAt: Date.now(),
      quantity: args.quantity,
      costMicros: args.error || args.costUsd === undefined ? undefined : toMicros(args.costUsd),
      costStatus: args.error
        ? "unknown"
        : args.costUsd === undefined
          ? "unavailable"
          : args.costIsProviderReported
            ? "provider_reported"
            : "estimated",
      error: args.error,
    });
  },
});
