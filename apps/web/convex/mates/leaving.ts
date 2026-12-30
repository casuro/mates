import { v } from "convex/values";
import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { internalAction, internalMutation, internalQuery, type MutationCtx } from "../_generated/server";
import { agentPrincipal, userPrincipal } from "../lib/mateChannels";
import { channelConversationId } from "./channelWake";
import { dropSubscriptionsOf } from "./dotSubscriptions";
import { isActiveMember } from "./index";
import { releaseLinesForOwner } from "./phone";
import { flueTarget } from "./routines";

// What runs for somebody who no longer has a seat is stopped: routines, phone
// numbers, steps on their Mac, chats linked to their mates and open requests
// here; turns under way and the computer their mates share on the agent
// server, by `stopOutside`, tried again until it is done. A voice call under
// way ends at its next check (mates/voice.ts).
//
// Their mates, chats and apps stay: apps are the team's, and somebody who
// comes back finds the rest as it was.

/** The waits before the agent server is asked again. */
const RETRY_MS = [60_000, 5 * 60_000, 30 * 60_000, 2 * 3_600_000, 6 * 3_600_000, 24 * 3_600_000, 24 * 3_600_000];
const FETCH_MS = 60_000;
/** Turns stopped at once. */
const AT_ONCE = 10;

/** Called in the transaction that takes their seat, after it. */
export async function stopEverythingOf(ctx: MutationCtx, organizationId: Id<"organizations">, userId: Id<"users">): Promise<void> {
  const mates = await ctx.db.query("mates").withIndex("by_org_owner", (q) => q.eq("organizationId", organizationId).eq("ownerId", userId)).collect();
  for (const { _id: mateId } of mates) {
    for (const routine of await ctx.db.query("mateRoutines").withIndex("by_mate", (q) => q.eq("mateId", mateId)).collect()) {
      if (routine.status === "active") await ctx.db.patch(routine._id, { status: "paused", pending: undefined });
    }
    for (const call of await ctx.db.query("mateMacCalls").withIndex("by_mate", (q) => q.eq("mateId", mateId)).collect()) await ctx.db.delete(call._id);
    // The cards it was working on say so.
    await ctx.scheduler.runAfter(0, internal.mates.boardWork.mateGone, { mateId });
  }
  await releaseLinesForOwner(ctx, organizationId, userId);
  for (const table of ["mateTelegramCodes", "mateTelegramChats"] as const) {
    for (const row of await ctx.db.query(table).withIndex("by_owner", (q) => q.eq("organizationId", organizationId).eq("ownerId", userId)).collect()) await ctx.db.delete(row._id);
  }
  for (const row of await ctx.db.query("pushDevices").withIndex("by_user", (q) => q.eq("userId", userId)).collect()) await ctx.db.delete(row._id);
  await dropSubscriptionsOf(ctx, userId);
  await ctx.scheduler.runAfter(0, internal.mates.requests.closeForPerson, {
    organizationId,
    userId,
    asked: [userPrincipal(organizationId, userId), ...mates.map(({ _id }) => agentPrincipal(organizationId, _id))],
  });
  await ctx.scheduler.runAfter(0, internal.mates.leaving.stopOutside, { organizationId, userId, attempt: 0 });
}

const person = { organizationId: v.id("organizations"), userId: v.id("users") };
type Outside = { turns: { agent: string; id: string }[]; key: string; sandboxId: string | null };

/** What of theirs runs on the agent server. Null once they are back. */
export const outside = internalQuery({
  args: person,
  handler: async (ctx, { organizationId, userId }): Promise<Outside | null> => {
    if (await isActiveMember(ctx, organizationId, userId)) return null;
    const turns: Outside["turns"] = [];
    for (const { _id: mateId } of await ctx.db.query("mates").withIndex("by_org_owner", (q) => q.eq("organizationId", organizationId).eq("ownerId", userId)).collect()) {
      turns.push({ agent: "mate", id: mateId });
      const rooms = await ctx.db.query("mateChannelMembers").withIndex("by_principal", (q) => q.eq("principalId", agentPrincipal(organizationId, mateId))).collect();
      for (const { channelId } of rooms) turns.push({ agent: "mate", id: channelConversationId(channelId, mateId) });
    }
    for (const app of await ctx.db.query("microApps").withIndex("by_creator", (q) => q.eq("createdBy", userId)).collect()) {
      if (app.organizationId !== organizationId || app.status === "deleted") continue;
      for (const session of await ctx.db.query("microAppSessions").withIndex("by_app", (q) => q.eq("appId", app._id)).collect()) {
        if (session.createdBy === userId) turns.push({ agent: "micro-app-builder", id: session._id });
      }
    }
    const workspace = await ctx.db.query("mateWorkspaces").withIndex("by_org_user", (q) => q.eq("organizationId", organizationId).eq("userId", userId)).first();
    return { turns, key: `${organizationId}:${userId}`, sandboxId: workspace?.sandboxId ?? null };
  },
});

/** Stops their turns, then deletes the computer their mates share: a turn still going would start another. */
export const stopOutside = internalAction({
  args: { ...person, attempt: v.number() },
  handler: async (ctx, { attempt, ...who }): Promise<null> => {
    const theirs: Outside | null = await ctx.runQuery(internal.mates.leaving.outside, who);
    const target = flueTarget();
    // Without an agent server nothing of theirs runs.
    if (!theirs || !target) return null;
    const post = async (path: string, body?: object) => {
      const res = await fetch(`${target.url}${path}`, {
        method: "POST",
        headers: { ...(target.token ? { Authorization: `Bearer ${target.token}` } : {}), ...(body ? { "Content-Type": "application/json" } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(FETCH_MS),
      });
      return res.status;
    };
    const failed: string[] = [];
    const step = async (what: string, work: () => Promise<number>, fine: (status: number) => boolean): Promise<boolean> => {
      const said = await work().catch((error: unknown) => (error instanceof Error ? error.name : "failed"));
      if (typeof said === "number" && fine(said)) return true;
      failed.push(`${what}: ${said}`);
      return false;
    };
    for (let i = 0; i < theirs.turns.length; i += AT_ONCE) {
      // 404: nobody ever spoke there.
      await Promise.all(
        theirs.turns.slice(i, i + AT_ONCE).map(({ agent, id }) => step(id, () => post(`/agents/${agent}/${encodeURIComponent(id)}/abort`), (status) => status < 300 || status === 404)),
      );
    }
    const deleted = await step("computer", () => post("/jobs/mate-computer-delete", { key: theirs.key, ...(theirs.sandboxId ? { sandboxId: theirs.sandboxId } : {}) }), (status) => status < 300);
    if (deleted && theirs.sandboxId) await ctx.runMutation(internal.mates.leaving.computerGone, { ...who, sandboxId: theirs.sandboxId });
    if (!failed.length) return null;
    const wait = RETRY_MS[attempt];
    if (wait !== undefined) await ctx.scheduler.runAfter(wait, internal.mates.leaving.stopOutside, { ...who, attempt: attempt + 1 });
    // eslint-disable-next-line no-console -- for the server log: something of a removed person may still run
    console.error(`${wait === undefined ? "ALERT " : ""}[leaving] not everything of ${who.userId} stopped: ${failed.slice(0, 5).join("; ")}`);
    return null;
  },
});

export const computerGone = internalMutation({
  args: { ...person, sandboxId: v.string() },
  handler: async (ctx, { organizationId, userId, sandboxId }): Promise<null> => {
    const row = await ctx.db.query("mateWorkspaces").withIndex("by_org_user", (q) => q.eq("organizationId", organizationId).eq("userId", userId)).first();
    if (row?.sandboxId === sandboxId) await ctx.db.patch(row._id, { sandboxId: undefined, streamUrl: undefined, status: "off", updatedAt: Date.now() });
    return null;
  },
});
