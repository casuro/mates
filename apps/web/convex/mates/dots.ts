import { v } from "convex/values";
import { action, internalMutation, mutation, type MutationCtx } from "../_generated/server";
import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { encryptSecret } from "../lib/keycrypto";
import { callbackUrlOf, signingKeyOf, subscriptionIdOf, verifyCallback } from "../lib/mcpEvents";
import { requireServerSecret } from "../lib/serverSecret";
import { isLive, makeRoom, subscriptionNamed } from "./dotSubscriptions";
import { claimTaskFor, finishTaskFor, outsideOutcome, readTaskFor, ringWaiting, seen, type Refused, type Task, type TaskView } from "./outsideAgents";
import { isActiveMember } from "./index";

// OpenAI's dots as an outside agent (docs/mcp-server.md, "Outside agents"),
// for the /mcp/dots route. ChatGPT signs in as the person, so there is no
// token of ours: the route verifies the sign-in with Clerk and passes the
// person's Clerk id with the server secret. It reaches the tasks of that
// person's own Dots, in every organization they are active in, and nothing
// else of theirs. ChatGPT is woken at a callback it subscribed with.

const DAY = 24 * 60 * 60 * 1000;
const LIFETIME = { usual: 7 * DAY, most: 30 * DAY, least: 60 * 60 * 1000 } as const;
/** One Dots per organization, so more than a person has. */
const AGENTS_MAX = 50;

/** No Dots to act for: none connected where they are a member, or all of theirs turned off. */
type NoDots = Refused<"not_connected" | "switched_off">;

async function personOf(ctx: MutationCtx, clerkUserId: string): Promise<Doc<"users"> | null> {
  const user = await ctx.db
    .query("users")
    .withIndex("by_clerk_id", (q) => q.eq("clerkId", clerkUserId))
    .first();
  return user && user.deletedAt === undefined ? user : null;
}

/** This person's Dots, on or off, where they are still an active member. */
async function dotsOf(ctx: MutationCtx, ownerId: Id<"users">): Promise<Doc<"mateOutsideAgents">[]> {
  const agents = await ctx.db
    .query("mateOutsideAgents")
    .withIndex("by_owner_kind", (q) => q.eq("ownerId", ownerId).eq("kind", "dots"))
    .take(AGENTS_MAX);
  const theirs: Doc<"mateOutsideAgents">[] = [];
  for (const agent of agents) if (await isActiveMember(ctx, agent.organizationId, ownerId)) theirs.push(agent);
  return theirs;
}

/** The person calling and their Dots that are on, marked as seen. */
async function callerOf(ctx: MutationCtx, clerkUserId: string): Promise<{ ok: true; user: Doc<"users">; agents: Doc<"mateOutsideAgents">[] } | NoDots> {
  const user = await personOf(ctx, clerkUserId);
  const theirs = user ? await dotsOf(ctx, user._id) : [];
  if (!user || !theirs.length) return { ok: false, reason: "not_connected" };
  const agents = theirs.filter((agent) => agent.enabled);
  if (!agents.length) return { ok: false, reason: "switched_off" };
  for (const agent of agents) await seen(ctx, agent);
  return { ok: true, user, agents };
}

const caller = { secret: v.string(), clerkUserId: v.string() };

type Door = Doc<"mateMcpClients">["door"];

/** The door an OAuth client belongs to: the first it signed in at, which is this one when it is new. */
async function doorOf(ctx: MutationCtx, clientId: string, door: Door): Promise<Door> {
  const known = await ctx.db
    .query("mateMcpClients")
    .withIndex("by_client", (q) => q.eq("clientId", clientId))
    .first();
  if (known) return known.door;
  await ctx.db.insert("mateMcpClients", { clientId, door, createdAt: Date.now() });
  return door;
}

/**
 * Whether this person has connected Dots, before the route shows any tool. A
 * mutation because it records that ChatGPT was seen, and that its client is
 * one for tasks, which /mcp refuses from then on (isTaskClient). A client
 * without an id cannot be held to that, so it is refused.
 */
export const checkPerson = mutation({
  args: { ...caller, clientId: v.string() },
  handler: async (ctx, { secret, clerkUserId, clientId }): Promise<{ ok: true } | Refused<NoDots["reason"] | "wrong_door">> => {
    requireServerSecret(secret);
    if (!clientId || (await doorOf(ctx, clientId, "tasks")) !== "tasks") return { ok: false, reason: "wrong_door" };
    const who = await callerOf(ctx, clerkUserId);
    return who.ok ? { ok: true } : who;
  },
});

/** For /mcp: whether this client is one for tasks. A new one is /mcp's from now on, so the answer never changes. */
export const isTaskClient = mutation({
  args: { secret: v.string(), clientId: v.string() },
  handler: async (ctx, { secret, clientId }): Promise<boolean> => {
    requireServerSecret(secret);
    return !!clientId && (await doorOf(ctx, clientId, "mates")) === "tasks";
  },
});

export const readTask = mutation({
  args: { ...caller, taskId: v.optional(v.string()) },
  handler: async (ctx, { secret, clerkUserId, taskId }): Promise<{ ok: true; task: TaskView | null } | Refused<NoDots["reason"] | "not_found">> => {
    requireServerSecret(secret);
    const who = await callerOf(ctx, clerkUserId);
    return who.ok ? await readTaskFor(ctx, who.agents, taskId) : who;
  },
});

export const claimTask = mutation({
  args: { ...caller, taskId: v.string() },
  handler: async (ctx, { secret, clerkUserId, taskId }): Promise<{ ok: true; claimId: string } | Refused<NoDots["reason"] | "not_found" | "taken" | "closed">> => {
    requireServerSecret(secret);
    const who = await callerOf(ctx, clerkUserId);
    return who.ok ? await claimTaskFor(ctx, who.agents, taskId) : who;
  },
});

export const finishTask = mutation({
  args: { ...caller, taskId: v.string(), claimId: v.string(), outcome: outsideOutcome, result: v.string() },
  handler: async (
    ctx,
    { secret, clerkUserId, ...done },
  ): Promise<{ ok: true; state: Task["state"] } | Refused<NoDots["reason"] | "not_found" | "wrong_claim" | "closed" | "too_long">> => {
    requireServerSecret(secret);
    const who = await callerOf(ctx, clerkUserId);
    return who.ok ? await finishTaskFor(ctx, who.agents, done) : who;
  },
});

// ---- events (lib/mcpEvents.ts) -----------------------------------------------------

type Subscribed = { ok: true; id: string; refreshBefore: string | null } | Refused<NoDots["reason"] | "bad_url" | "bad_secret" | "challenge_failed" | "timeout">;

/** When a subscription asked for now ends; undefined when it does not. */
function expiryOf(ttlMs: number | null | undefined): number | undefined {
  if (ttlMs === null) return undefined;
  const asked = ttlMs === undefined || Number.isNaN(ttlMs) ? LIFETIME.usual : ttlMs;
  return Date.now() + Math.max(LIFETIME.least, Math.min(asked, LIFETIME.most));
}

/**
 * Watch for tasks: ChatGPT is called at `url` when one waits. A new
 * callback must first answer a signed challenge. Asked again while it lives,
 * it is the same subscription with the new secret and a new lifetime, and is
 * not challenged: ChatGPT answers one challenge per address.
 */
export const subscribe = action({
  args: { ...caller, url: v.string(), signingSecret: v.string(), ttlMs: v.optional(v.union(v.number(), v.null())) },
  handler: async (ctx, { secret, clerkUserId, url: pasted, signingSecret, ttlMs }): Promise<Subscribed> => {
    requireServerSecret(secret);
    const url = callbackUrlOf(pasted);
    // Before anything is called, so a stranger cannot have Casuro call an address.
    const may: { ok: true; ownerId: Id<"users">; live: boolean } | NoDots = await ctx.runMutation(internal.mates.dots.beginSubscribe, { clerkUserId, ...(url ? { url } : {}) });
    if (!may.ok) return may;
    if (!url) return { ok: false, reason: "bad_url" };
    if (!signingKeyOf(signingSecret)) return { ok: false, reason: "bad_secret" };
    const subscriptionId = await subscriptionIdOf(may.ownerId, url);
    if (!may.live) {
      const verified = await verifyCallback({ subscriptionId, url, secret: signingSecret });
      if (verified !== "ok") return { ok: false, reason: verified };
    }
    const expiresAt = expiryOf(ttlMs);
    const kept: { ok: true } | Refused<NoDots["reason"] | "challenge_failed"> = await ctx.runMutation(internal.mates.dots.keepSubscription, {
      clerkUserId,
      subscriptionId,
      url,
      secretSealed: await encryptSecret(signingSecret),
      expiresAt,
      verified: !may.live,
    });
    if (!kept.ok) return kept;
    return { ok: true, id: subscriptionId, refreshBefore: expiresAt === undefined ? null : new Date(expiresAt).toISOString() };
  },
});

export const beginSubscribe = internalMutation({
  args: { clerkUserId: v.string(), url: v.optional(v.string()) },
  handler: async (ctx, { clerkUserId, url }): Promise<{ ok: true; ownerId: Id<"users">; live: boolean } | NoDots> => {
    const who = await callerOf(ctx, clerkUserId);
    if (!who.ok) return who;
    const known = url ? await subscriptionNamed(ctx, await subscriptionIdOf(who.user._id, url)) : null;
    return { ok: true, ownerId: who.user._id, live: !!known && isLive(known) };
  },
});

/**
 * Store a subscription: `verified` just now, or a live one renewed. Checked
 * again, as sealing the secret and calling back took their time. A new one is
 * told of the tasks that already wait.
 */
export const keepSubscription = internalMutation({
  args: { clerkUserId: v.string(), subscriptionId: v.string(), url: v.string(), secretSealed: v.string(), expiresAt: v.optional(v.number()), verified: v.boolean() },
  handler: async (ctx, { clerkUserId, subscriptionId, url, secretSealed, expiresAt, verified }): Promise<{ ok: true } | Refused<NoDots["reason"] | "challenge_failed">> => {
    const who = await callerOf(ctx, clerkUserId);
    if (!who.ok) return who;
    const now = Date.now();
    const known = await subscriptionNamed(ctx, subscriptionId);
    if (known && isLive(known)) {
      await ctx.db.patch(known._id, { secretSealed, expiresAt, lastOkAt: now, refusedSince: undefined });
      return { ok: true };
    }
    // It ended while it was being renewed: asked again, it is challenged.
    if (!verified) return { ok: false, reason: "challenge_failed" };
    const ownerId = who.user._id;
    await makeRoom(ctx, ownerId);
    await ctx.db.insert("mateDotSubscriptions", { ownerId, subscriptionId, url, secretSealed, ...(expiresAt !== undefined ? { expiresAt } : {}), lastOkAt: now, createdAt: now });
    await ringWaiting(ctx, who.agents);
    return { ok: true };
  },
});

/** Stop watching. Done as well when there was nothing to stop, or Dots was removed since. */
export const unsubscribe = mutation({
  args: { ...caller, url: v.string() },
  handler: async (ctx, { secret, clerkUserId, url: pasted }): Promise<{ ok: true }> => {
    requireServerSecret(secret);
    const url = callbackUrlOf(pasted);
    const user = await personOf(ctx, clerkUserId);
    const row = url && user ? await subscriptionNamed(ctx, await subscriptionIdOf(user._id, url)) : null;
    if (row) await ctx.db.delete(row._id);
    return { ok: true };
  },
});
