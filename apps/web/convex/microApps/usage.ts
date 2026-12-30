import { v } from "convex/values";
import { internalMutation, internalQuery } from "../_generated/server";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import type { Id } from "../_generated/dataModel";

// Daily counters per app (microAppUsage), counted from the first day so a
// price can later be set on evidence, and the
// caps on what an app may spend.
//
// A call is reserved before it is made: its worst case is added to the
// day's total in one mutation, which refuses when the cap would be passed,
// and the call's real cost replaces it afterwards (settleAi). Convex runs
// mutations one at a time per row, so many calls started together can
// never all see room under the cap and all spend it.
//
// Each space keeps its own row. The table has no space column, so the
// preview space's row carries the day with ":preview" after it; the live
// row's day stays plain "YYYY-MM-DD", which is what anything reading
// usage per app per day expects. `requests` counts the platform calls the
// space made that day.

/** $2 a day per app's live space unless the deployment says otherwise. */
export const DEFAULT_DAILY_AI_MICROS = 2_000_000;
/** The builder's preview space spends far less, and its token sits in a sandbox. */
export const DEFAULT_DAILY_PREVIEW_AI_MICROS = 500_000;

export type Space = "live" | "preview";
const space = v.union(v.literal("live"), v.literal("preview"));

type Env = Record<string, string | undefined>;

function positiveIntFromEnv(env: Env, name: string, fallback: number): number {
  const raw = env[name];
  if (!raw) return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : fallback;
}

/** The day's AI cap for a space, in micro-dollars. */
export function dailyAiMicros(which: Space = "live", env: Env = process.env): number {
  return which === "preview"
    ? positiveIntFromEnv(env, "MICRO_APPS_DAILY_PREVIEW_AI_MICROS", DEFAULT_DAILY_PREVIEW_AI_MICROS)
    : positiveIntFromEnv(env, "MICRO_APPS_DAILY_AI_MICROS", DEFAULT_DAILY_AI_MICROS);
}


/** The UTC day a time falls on, as "YYYY-MM-DD". */
export function utcDay(at: number = Date.now()): string {
  return new Date(at).toISOString().slice(0, 10);
}

/** The row key of a space's day. */
export function usageDay(which: Space, day: string = utcDay()): string {
  return which === "preview" ? `${day}:preview` : day;
}

async function row(ctx: QueryCtx | MutationCtx, appId: Id<"microApps">, day: string) {
  return await ctx.db
    .query("microAppUsage")
    .withIndex("by_app_day", (q) => q.eq("appId", appId).eq("day", day))
    .unique();
}

type Counters = { requests: number; aiMicros: number };

async function add(ctx: MutationCtx, appId: Id<"microApps">, day: string, delta: Partial<Counters>) {
  const existing = await row(ctx, appId, day);
  // Never below zero: a settlement that lands on the next day's row (a
  // call that crossed midnight) must not make room the cap did not give.
  const next = (current: number, d: number | undefined) => Math.max(0, current + (d ?? 0));
  if (existing) {
    await ctx.db.patch(existing._id, {
      requests: next(existing.requests, delta.requests),
      aiMicros: next(existing.aiMicros, delta.aiMicros),
    });
  } else {
    await ctx.db.insert("microAppUsage", {
      appId,
      day,
      requests: next(0, delta.requests),
      aiMicros: next(0, delta.aiMicros),
    });
  }
}

/**
 * Reserves a model call's worst case on the space's day: true when it fits
 * under the cap and has been added, false (and nothing added) when it
 * would pass it. Integer micro-dollars, as the cost ledger keeps them.
 */
export const reserveAi = internalMutation({
  args: { appId: v.id("microApps"), space: v.optional(space), micros: v.number() },
  handler: async (ctx, { appId, space: which = "live", micros }): Promise<boolean> => {
    const amount = Math.max(0, Math.ceil(micros));
    const day = usageDay(which);
    const current = await row(ctx, appId, day);
    const spent = current?.aiMicros ?? 0;
    if (spent + amount > dailyAiMicros(which)) return false;
    await add(ctx, appId, day, { requests: 1, aiMicros: amount });
    return true;
  },
});

/**
 * Replaces a reservation with what the call really cost: zero when it
 * failed. `day` is the UTC day the reservation was made on, so a call that
 * ends after midnight corrects the right row.
 */
export const settleAi = internalMutation({
  args: {
    appId: v.id("microApps"),
    space: v.optional(space),
    reserved: v.number(),
    actual: v.number(),
    day: v.optional(v.string()),
  },
  handler: async (ctx, { appId, space: which = "live", reserved, actual, day }) => {
    const delta = Math.max(0, Math.round(actual)) - Math.max(0, Math.ceil(reserved));
    if (delta !== 0) await add(ctx, appId, usageDay(which, day ?? utcDay()), { aiMicros: delta });
    return null;
  },
});

/** A space's counters today (UTC), zero when nothing was counted yet. */
export const today = internalQuery({
  args: { appId: v.id("microApps"), space: v.optional(space) },
  handler: async (ctx, { appId, space: which = "live" }) => {
    const day = utcDay();
    const current = await row(ctx, appId, usageDay(which, day));
    return {
      day,
      requests: current?.requests ?? 0,
      aiMicros: current?.aiMicros ?? 0,
    };
  },
});
