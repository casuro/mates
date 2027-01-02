import { ConvexError, v } from "convex/values";
import { internalMutation, mutation, query, type MutationCtx } from "../_generated/server";
import type { Doc, Id } from "../_generated/dataModel";
import { requireServerSecret } from "../lib/serverSecret";
import { currentUser, isActiveMember, ownedMate } from "./index";
import { requireAllowed } from "./locked";

// The steps a mate answered by Casuro takes on its owner's Mac (schema:
// mateMacCalls). A message sent from the desktop app names that running app,
// and for its turn the mate's browser and files are the ones it has there.
// The Flue host asks for a step (`callForAgent`) and reads how it goes
// (apps/agents/flue src/mac-computer.ts); the app sees it (`waiting`), takes
// it, says every few seconds that it is still at it, and finishes it. Every
// change of hands is one transaction, so a step is never both given up on
// and taken: nothing is done twice.

/** A call nobody took this long ago is not taken any more: whoever asked stopped waiting, or is gone. */
const TAKE_BY_MS = 10_000;
/** What one answer may hold, in characters. */
const MAX_RESULT = 200_000;
/** A row untouched this long is swept. */
const KEEP_MS = 10 * 60 * 1000;
/** A step may wait for the owner's yes, but no longer than the turn that asked for it lasts. */
const LONGEST_MS = 60 * 60 * 1000;
/** Few at a time: an answer nobody read may be long. */
const SWEEP_BATCH = 20;

/** The call when the signed-in person owns its mate and is still a member, else null. */
async function ownCall(ctx: MutationCtx, id: Id<"mateMacCalls">): Promise<Doc<"mateMacCalls"> | null> {
  const call = await ctx.db.get(id);
  return call && (await ownedMate(ctx, call.mateId)) ? call : null;
}

// ---- the Flue host ----

export const callForAgent = mutation({
  args: { secret: v.string(), mateId: v.id("mates"), macId: v.string(), op: v.string(), args: v.string() },
  handler: async (ctx, { secret, mateId, macId, op, args }): Promise<Id<"mateMacCalls">> => {
    requireServerSecret(secret);
    const mate = await ctx.db.get(mateId);
    if (!mate) throw new ConvexError("Mate not found");
    requireAllowed(mate);
    const { ownerId, organizationId } = mate;
    return await ctx.db.insert("mateMacCalls", { mateId, ownerId, organizationId, macId, op, args, status: "waiting", createdAt: Date.now() });
  },
});

export const readForAgent = query({
  args: { secret: v.string(), callId: v.id("mateMacCalls") },
  handler: async (ctx, { secret, callId }) => {
    requireServerSecret(secret);
    const call = await ctx.db.get(callId);
    if (!call) return null;
    const { status, result, takenAt, beatAt } = call;
    return { status, result, takenAt, beatAt };
  },
});

/**
 * Done with a call: read, given up on, or stopped. One the Mac is still at
 * is marked, so the Mac stops; any other is gone. With `ifWaiting`, only a
 * call nobody took is given up on: `taken` says that the Mac has it after
 * all, and then nothing changed.
 */
export const endForAgent = mutation({
  args: { secret: v.string(), callId: v.id("mateMacCalls"), ifWaiting: v.optional(v.boolean()) },
  handler: async (ctx, { secret, callId, ifWaiting }): Promise<{ taken: boolean }> => {
    requireServerSecret(secret);
    const call = await ctx.db.get(callId);
    if (!call) return { taken: false };
    const taken = call.status !== "waiting";
    if (taken && ifWaiting) return { taken };
    if (call.status === "taken") await ctx.db.patch(callId, { status: "ended" });
    else if (call.status !== "ended") await ctx.db.delete(callId);
    return { taken };
  },
});

// ---- the desktop app ----

/** What this running app has to do for the signed-in person's mates, oldest first. One that is "ended" is to be stopped. */
export const waiting = query({
  args: { macId: v.string() },
  handler: async (ctx, { macId }) => {
    const user = await currentUser(ctx);
    if (!user) return [];
    const open: Doc<"mateMacCalls">[] = [];
    for (const status of ["waiting", "taken", "ended"] as const) {
      open.push(
        ...(await ctx.db
          .query("mateMacCalls")
          .withIndex("by_owner_mac_status", (q) => q.eq("ownerId", user._id).eq("macId", macId).eq("status", status))
          .collect()),
      );
    }
    const member = new Map<Id<"organizations">, boolean>();
    for (const { organizationId } of open) {
      if (!member.has(organizationId)) member.set(organizationId, await isActiveMember(ctx, organizationId, user._id));
    }
    return open
      .filter((call) => member.get(call.organizationId))
      .sort((a, b) => a.createdAt - b.createdAt)
      .map(({ _id, mateId, op, args, status }) => ({ id: _id, mateId, op, args, status }));
  },
});

/** True when the call is this app's to do; false when somebody has it or it was given up on. */
export const take = mutation({
  args: { id: v.id("mateMacCalls"), macId: v.string() },
  handler: async (ctx, { id, macId }): Promise<boolean> => {
    const call = await ownCall(ctx, id);
    const now = Date.now();
    if (!call || call.macId !== macId || call.status !== "waiting" || now - call.createdAt > TAKE_BY_MS) return false;
    await ctx.db.patch(id, { status: "taken", takenAt: now, beatAt: now });
    return true;
  },
});

/** Still at it. False when the call was ended: stop working. */
export const beat = mutation({
  args: { id: v.id("mateMacCalls") },
  handler: async (ctx, { id }): Promise<boolean> => {
    const call = await ownCall(ctx, id);
    if (call?.status === "taken") {
      await ctx.db.patch(id, { beatAt: Date.now() });
      return true;
    }
    // The Mac knows now, which is all the row was kept for.
    if (call?.status === "ended") await ctx.db.delete(id);
    return false;
  },
});

/** How a call this app took came out: `result` is what the mate is told. */
export const finish = mutation({
  args: { id: v.id("mateMacCalls"), ok: v.boolean(), result: v.string() },
  handler: async (ctx, { id, ok, result }): Promise<void> => {
    const call = await ownCall(ctx, id);
    if (call?.status === "taken") {
      await ctx.db.patch(id, { status: ok ? "done" : "failed", result: result.slice(0, MAX_RESULT) });
    } else if (call?.status === "ended") {
      await ctx.db.delete(id);
    }
  },
});

/** Calls nobody read the end of: the Flue host restarted, or the Mac went away. One the Mac is still at after an hour is ended, so it stops. */
export const sweep = internalMutation({
  args: {},
  handler: async (ctx) => {
    const now = Date.now();
    const oldest = await ctx.db.query("mateMacCalls").order("asc").take(SWEEP_BATCH);
    for (const call of oldest) {
      if ((call.beatAt ?? call.createdAt) < now - KEEP_MS) await ctx.db.delete(call._id);
      else if (call.status === "taken" && call.createdAt < now - LONGEST_MS) await ctx.db.patch(call._id, { status: "ended" });
    }
  },
});
