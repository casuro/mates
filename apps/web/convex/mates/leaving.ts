import { v } from "convex/values";
import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { internalAction, internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "../_generated/server";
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
//
// Somebody who deletes their account does not come back: `forget` also deletes
// what the agent server and file storage hold of theirs. Their rows are gone
// by the time it runs, so the deletion hands it the list (forgetAccount,
// forgetPerson).

/** The waits before the agent server is asked again. */
const RETRY_MS = [60_000, 5 * 60_000, 30 * 60_000, 2 * 3_600_000, 6 * 3_600_000, 24 * 3_600_000, 24 * 3_600_000];
const FETCH_MS = 60_000;
/** What one run may take in all: past it every request fails, so there is time left to plan the next try (an action ends at ten minutes). */
const RUN_MS = 8 * 60_000;
/** Turns stopped at once. */
const AT_ONCE = 10;
/** Conversations one run deletes, and one request names (the agent server takes 100). */
const RUN_CHATS = 200;
const REQUEST_CHATS = 50;
/** When a deletion runs again though it went well: what was still being written, or sent, the first time. */
const AGAIN_MS = 3_600_000;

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
type Chat = { agent: string; id: string };
type Computer = { key: string; sandboxId: string | null };
type Outside = Computer & { turns: Chat[] };
const computerKey = (organizationId: Id<"organizations">, userId: Id<"users">) => `${organizationId}:${userId}`;

/** What of a person's runs on the agent server. */
async function outsideOf(ctx: QueryCtx, organizationId: Id<"organizations">, userId: Id<"users">): Promise<Outside> {
  const turns: Chat[] = [];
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
  return { turns, key: computerKey(organizationId, userId), sandboxId: workspace?.sandboxId ?? null };
}

/** The same, null once they are back. */
export const outside = internalQuery({
  args: person,
  handler: async (ctx, { organizationId, userId }): Promise<Outside | null> =>
    (await isActiveMember(ctx, organizationId, userId)) ? null : await outsideOf(ctx, organizationId, userId),
});

/** The agent server for one run, and what it did not do. Null without one: then nothing of theirs is there. */
function agentServer() {
  const target = flueTarget();
  if (!target) return null;
  const until = Date.now() + RUN_MS;
  const failed: string[] = [];
  const step = async (what: string, path: string, body: object | null, fine: (status: number) => boolean): Promise<boolean> => {
    const said = await fetch(`${target.url}${path}`, {
      method: "POST",
      headers: { ...(target.token ? { Authorization: `Bearer ${target.token}` } : {}), ...(body ? { "Content-Type": "application/json" } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(Math.max(1, Math.min(FETCH_MS, until - Date.now()))),
    }).then((res) => res.status, (error: unknown) => (error instanceof Error ? error.name : "failed"));
    if (typeof said === "number" && fine(said)) return true;
    failed.push(`${what}: ${said}`);
    return false;
  };
  const stopTurns = async (turns: Chat[]): Promise<void> => {
    for (let i = 0; i < turns.length; i += AT_ONCE) {
      // 404: nobody ever spoke there.
      await Promise.all(turns.slice(i, i + AT_ONCE).map(({ agent, id }) => step(id, `/agents/${agent}/${encodeURIComponent(id)}/abort`, null, (status) => status < 300 || status === 404)));
    }
  };
  return {
    failed,
    stopTurns,
    deleteChats: async (chats: Chat[]): Promise<void> => {
      for (let i = 0; i < chats.length; i += REQUEST_CHATS) {
        const some = chats.slice(i, i + REQUEST_CHATS);
        // A 404 here is a server from before this job. Whatever kept them, their turns at least are stopped.
        if (!(await step("chats", "/jobs/chats-delete", { chats: some }, (status) => status < 300))) await stopTurns(some);
      }
    },
    deleteComputer: ({ key, sandboxId }: Computer): Promise<boolean> =>
      step("computer", "/jobs/mate-computer-delete", { key, ...(sandboxId ? { sandboxId } : {}) }, (status) => status < 300),
  };
}

/** The wait before the next try, said in the log; undefined after the last. */
function nextTry(attempt: number, whose: string, failed: string[]): number | undefined {
  const wait = RETRY_MS[attempt];
  // eslint-disable-next-line no-console -- for the server log: something of a person who is gone is still there
  console.error(`${wait === undefined ? "ALERT " : ""}[leaving] not everything of ${whose} is stopped or deleted: ${failed.slice(0, 5).join("; ")}`);
  return wait;
}

/** Stops their turns, then deletes the computer their mates share: a turn still going would start another. */
export const stopOutside = internalAction({
  args: { ...person, attempt: v.number() },
  handler: async (ctx, { attempt, ...who }): Promise<null> => {
    const theirs: Outside | null = await ctx.runQuery(internal.mates.leaving.outside, who);
    const server = agentServer();
    if (!theirs || !server) return null;
    await server.stopTurns(theirs.turns);
    if ((await server.deleteComputer(theirs)) && theirs.sandboxId) await ctx.runMutation(internal.mates.leaving.computerGone, { ...who, sandboxId: theirs.sandboxId });
    if (!server.failed.length) return null;
    const wait = nextTry(attempt, who.userId, server.failed);
    if (wait !== undefined) await ctx.scheduler.runAfter(wait, internal.mates.leaving.stopOutside, { ...who, attempt: attempt + 1 });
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

// ---------------------------------------------------------------------------
// A deleted account

/** Every conversation these mates can have: their own, and one in each channel there is. A mate that left a channel has no row that says it was there. */
async function chatsOf(ctx: QueryCtx, organizationId: Id<"organizations">, mateIds: Id<"mates">[]): Promise<Chat[]> {
  if (mateIds.length === 0) return [];
  const channels = await ctx.db.query("mateChannels").withIndex("by_org_type", (q) => q.eq("organizationId", organizationId)).collect();
  return mateIds.flatMap((mateId) => [mateId, ...channels.map(({ _id }) => channelConversationId(_id, mateId))].map((id) => ({ agent: "mate", id })));
}

/** Called in the transaction that deletes an account, before its rows go: everybody's chats, app builders' too, and computers. */
export async function forgetAccount(ctx: MutationCtx, organizationId: Id<"organizations">, mates: Doc<"mates">[], apps: Doc<"microApps">[]): Promise<void> {
  const chats = await chatsOf(ctx, organizationId, mates.map(({ _id }) => _id));
  for (const { _id: appId } of apps) {
    for (const { _id: id } of await ctx.db.query("microAppSessions").withIndex("by_app", (q) => q.eq("appId", appId)).collect()) chats.push({ agent: "micro-app-builder", id });
  }
  // A computer is known to the agent server by its key before it has a row here.
  const computers = new Map<string, string | null>(mates.map(({ ownerId }) => [computerKey(organizationId, ownerId), null]));
  for (const { userId, sandboxId } of await ctx.db.query("mateWorkspaces").withIndex("by_org_user", (q) => q.eq("organizationId", organizationId)).collect()) {
    computers.set(computerKey(organizationId, userId), sandboxId ?? null);
  }
  await planForget(ctx, { organizationId }, chats, [], [...computers].map(([key, sandboxId]) => ({ key, sandboxId })));
}

/** The same for one person's own in a team that stays. The apps they made are the team's, builders' chats included: those turns are only stopped. */
export async function forgetPerson(ctx: MutationCtx, organizationId: Id<"organizations">, userId: Id<"users">, mates: Doc<"mates">[]): Promise<void> {
  const { turns, key, sandboxId } = await outsideOf(ctx, organizationId, userId);
  const chats = await chatsOf(ctx, organizationId, mates.map(({ _id }) => _id));
  await planForget(ctx, { organizationId, userId }, chats, turns.filter(({ agent }) => agent !== "mate"), [{ key, sandboxId }]);
}

type Whose = { organizationId: Id<"organizations">; userId?: Id<"users"> };

/** In runs of RUN_CHATS. Each deletes the computers after its own chats, so the last to end leaves none. */
async function planForget(ctx: MutationCtx, whose: Whose, chats: Chat[], turns: Chat[], computers: Computer[]): Promise<void> {
  await ctx.scheduler.runAfter(0, internal.mates.mateProfiles.drop, whose);
  for (let i = 0; i === 0 || i < Math.max(chats.length, turns.length); i += RUN_CHATS) {
    const run = { ...whose, chats: chats.slice(i, i + RUN_CHATS), turns: turns.slice(i, i + RUN_CHATS), computers, attempt: 0 };
    for (const wait of [0, AGAIN_MS]) await ctx.scheduler.runAfter(wait, internal.mates.leaving.forget, run);
  }
}

const chatList = v.array(v.object({ agent: v.string(), id: v.string() }));

/** Deletes conversations, then the computers, then the browser profiles a computer saved until it went. Safe to repeat: a retry does all of it. */
export const forget = internalAction({
  args: {
    organizationId: person.organizationId,
    userId: v.optional(person.userId),
    chats: chatList,
    turns: chatList,
    computers: v.array(v.object({ key: v.string(), sandboxId: v.union(v.string(), v.null()) })),
    attempt: v.number(),
  },
  handler: async (ctx, { attempt, ...what }): Promise<null> => {
    const server = agentServer();
    if (!server) return null;
    await server.stopTurns(what.turns);
    await server.deleteChats(what.chats);
    for (const computer of what.computers) await server.deleteComputer(computer);
    await ctx.runMutation(internal.mates.mateProfiles.drop, { organizationId: what.organizationId, userId: what.userId });
    if (!server.failed.length) return null;
    const wait = nextTry(attempt, what.userId ?? what.organizationId, server.failed);
    if (wait !== undefined) await ctx.scheduler.runAfter(wait, internal.mates.leaving.forget, { ...what, attempt: attempt + 1 });
    return null;
  },
});
