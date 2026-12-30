import { v, type Infer } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";

// The callbacks ChatGPT asked Casuro to call when a task waits for a
// person's dots (mates/dots.ts makes them, mates/outsideRing.ts rings them).

/** Live subscriptions one person may have; one more takes the place of the one longest without a success. */
export const SUBSCRIPTIONS_MAX = 10;
/** Expired ones go at the next subscribe, so few are ever kept beside the live. */
const READ_MAX = 50;
/** Refused at every delivery for this long, a callback is taken as dead. */
const REFUSED_MAX_MS = 24 * 60 * 60 * 1000;
/** A success is written down at most this often, so many rings at once do not write one row over and over. */
const OK_EVERY_MS = 60 * 60 * 1000;

export async function subscriptionsOf(ctx: QueryCtx | MutationCtx, ownerId: Id<"users">): Promise<Doc<"mateDotSubscriptions">[]> {
  return await ctx.db
    .query("mateDotSubscriptions")
    .withIndex("by_owner", (q) => q.eq("ownerId", ownerId))
    .take(READ_MAX);
}

export const isLive = (row: Doc<"mateDotSubscriptions">, now = Date.now()): boolean => row.expiresAt === undefined || row.expiresAt > now;

export async function liveSubscriptionsOf(ctx: QueryCtx | MutationCtx, ownerId: Id<"users">): Promise<Doc<"mateDotSubscriptions">[]> {
  return (await subscriptionsOf(ctx, ownerId)).filter((row) => isLive(row));
}

export async function subscriptionNamed(ctx: QueryCtx | MutationCtx, subscriptionId: string): Promise<Doc<"mateDotSubscriptions"> | null> {
  return await ctx.db
    .query("mateDotSubscriptions")
    .withIndex("by_subscription", (q) => q.eq("subscriptionId", subscriptionId))
    .first();
}

/** Make room for one more: the expired go, then those longest without a success. */
export async function makeRoom(ctx: MutationCtx, ownerId: Id<"users">): Promise<void> {
  const live: Doc<"mateDotSubscriptions">[] = [];
  for (const row of await subscriptionsOf(ctx, ownerId)) {
    if (isLive(row)) live.push(row);
    else await ctx.db.delete(row._id);
  }
  live.sort((a, b) => b.lastOkAt - a.lastOkAt);
  for (const row of live.slice(SUBSCRIPTIONS_MAX - 1)) await ctx.db.delete(row._id);
}

/** What a callback answered to an event. One that could not be reached says nothing about it. */
export const answered = v.object({ subscriptionId: v.string(), answer: v.union(v.literal("took"), v.literal("refused"), v.literal("gone")) });

/** Remember an answer; a callback that is gone, or has only refused for a day, is dropped. */
export async function noteAnswer(ctx: MutationCtx, { subscriptionId, answer }: Infer<typeof answered>): Promise<void> {
  const row = await subscriptionNamed(ctx, subscriptionId);
  if (!row) return;
  const now = Date.now();
  if (answer === "took") {
    if (row.refusedSince !== undefined || now - row.lastOkAt >= OK_EVERY_MS) await ctx.db.patch(row._id, { lastOkAt: now, refusedSince: undefined });
  } else if (answer === "gone" || (row.refusedSince !== undefined && now - row.refusedSince >= REFUSED_MAX_MS)) {
    await ctx.db.delete(row._id);
  } else if (row.refusedSince === undefined) {
    await ctx.db.patch(row._id, { refusedSince: now });
  }
}

export async function dropSubscriptionsOf(ctx: MutationCtx, ownerId: Id<"users">): Promise<void> {
  for (const row of await subscriptionsOf(ctx, ownerId)) await ctx.db.delete(row._id);
}
