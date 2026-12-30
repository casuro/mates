import { v } from "convex/values";
import { action, internalMutation, internalQuery } from "../_generated/server";
import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { aiComplete } from "../lib/ai/client";
import {
  fallbackGreeting,
  greetingIsFresh,
  greetingMessages,
  greetingSlot,
  plainDashes,
  readGreeting,
  type GreetingContext,
} from "../lib/homeGreeting";
import { activeMember } from "./index";
import { pendingRequestsFor } from "./approvals";
import { PRODUCT_NAME } from "../lib/product";

// The greeting above the Home prompt (lib/homeGreeting.ts). One is written
// per person, per account, per part of the day and never sooner than two
// hours after the last, on the `generation.home_greeting` site, and kept in
// `homeGreetings`; every other visit reads the kept one. The page shows its own plain greeting until
// this answers, and keeps it if this fails, so the model is never in the
// way of the page.

const GREETING_TIMEOUT_MS = 6_000;
const GREETING_MAX_TOKENS = 40;
/** A routine counts as "today" when it runs within this long. */
const REST_OF_DAY_MS = 12 * 60 * 60_000;

/** What the signed-in member's greeting is written from, and the one kept. */
export const context = internalQuery({
  args: { organizationId: v.id("organizations") },
  handler: async (ctx, { organizationId }) => {
    const user = await activeMember(ctx, organizationId);
    if (!user) return null;
    const mates = (
      await ctx.db
        .query("mates")
        .withIndex("by_org_owner", (q) => q.eq("organizationId", organizationId).eq("ownerId", user._id))
        .collect()
    ).sort((a, b) => (b.lastMessageAt ?? b._creationTime) - (a.lastMessageAt ?? a._creationTime));
    const now = Date.now();
    const routines: { title: string; nextRunAt: number }[] = [];
    for (const mate of mates) {
      const rows = await ctx.db.query("mateRoutines").withIndex("by_mate", (q) => q.eq("mateId", mate._id)).collect();
      for (const row of rows) {
        if (row.status === "active" && row.nextRunAt > now && row.nextRunAt - now < REST_OF_DAY_MS) {
          routines.push({ title: row.title, nextRunAt: row.nextRunAt });
        }
      }
    }
    const stored = await ctx.db
      .query("homeGreetings")
      .withIndex("by_user_org", (q) => q.eq("userId", user._id).eq("organizationId", organizationId))
      .first();
    return {
      userId: user._id,
      firstName: user.firstName?.trim() || undefined,
      mates: mates.slice(0, 6).map((mate) => ({ name: mate.name, lastMessageAt: mate.lastMessageAt })),
      pendingApprovals: (await pendingRequestsFor(ctx, user, organizationId)).length,
      routinesToday: routines.sort((a, b) => a.nextRunAt - b.nextRunAt).slice(0, 3).map((routine) => routine.title),
      stored: stored ? { text: stored.text, slot: stored.slot, generatedAt: stored.generatedAt } : null,
    };
  },
});

export const store = internalMutation({
  args: {
    userId: v.id("users"),
    organizationId: v.id("organizations"),
    text: v.string(),
    slot: v.string(),
  },
  handler: async (ctx, { userId, organizationId, text, slot }) => {
    const stored = await ctx.db
      .query("homeGreetings")
      .withIndex("by_user_org", (q) => q.eq("userId", userId).eq("organizationId", organizationId))
      .first();
    const row = { text, slot, generatedAt: Date.now() };
    if (stored) await ctx.db.patch(stored._id, row);
    else await ctx.db.insert("homeGreetings", { userId, organizationId, ...row });
  },
});

export const forHome = action({
  args: {
    organizationId: v.id("organizations"),
    // The person's own clock: the server does not know where they are.
    date: v.string(),
    weekday: v.string(),
    hour: v.number(),
  },
  handler: async (ctx, { organizationId, date, weekday, hour }): Promise<{ text: string } | null> => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isInteger(hour) || hour < 0 || hour > 23 || weekday.length > 12) {
      throw new Error("Not a local time");
    }
    const found: {
      userId: Id<"users">;
      firstName?: string;
      mates: { name: string; lastMessageAt?: number }[];
      pendingApprovals: number;
      routinesToday: string[];
      stored: { text: string; slot: string; generatedAt: number } | null;
    } | null = await ctx.runQuery(internal.mates.greeting.context, { organizationId });
    if (!found) return null;

    const slot = greetingSlot(date, hour);
    const now = Date.now();
    if (found.stored && greetingIsFresh(found.stored, slot, now)) {
      // One kept for another part of the day still saves the model run, but by
      // the person's clock it is wrong (another time zone, or an hour later).
      const same = found.stored.slot === slot;
      return { text: same ? plainDashes(found.stored.text) : fallbackGreeting(found.firstName, hour) };
    }

    const facts: GreetingContext = {
      firstName: found.firstName,
      date,
      weekday,
      hour,
      // "Today" by the person's own clock: since their local midnight.
      mates: found.mates.map((mate) => ({
        name: mate.name,
        usedToday: mate.lastMessageAt !== undefined && now - mate.lastMessageAt < (hour + 1) * 60 * 60_000,
      })),
      pendingApprovals: found.pendingApprovals,
      routinesToday: found.routinesToday,
    };
    try {
      const result = await aiComplete(ctx, {
        siteKey: "generation.home_greeting",
        organizationId,
        userId: found.userId,
        messages: greetingMessages(facts),
        temperature: 0.8,
        maxTokens: GREETING_MAX_TOKENS,
        timeoutMs: GREETING_TIMEOUT_MS,
        title: `${PRODUCT_NAME} home greeting`,
      });
      const text = readGreeting(result.content);
      if (text) {
        await ctx.runMutation(internal.mates.greeting.store, { userId: found.userId, organizationId, text, slot });
        return { text };
      }
    } catch (error) {
      console.error("[mates] home greeting failed; the page keeps its own", error);
    }
    // Not the kept one: it was written for another part of another day.
    return { text: fallbackGreeting(found.firstName, hour) };
  },
});
