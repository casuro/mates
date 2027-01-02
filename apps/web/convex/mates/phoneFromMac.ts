import { ConvexError, v } from "convex/values";
import { makeFunctionReference } from "convex/server";
import { action, internalMutation, internalQuery, mutation, query, type QueryCtx } from "../_generated/server";
import type { Doc, Id } from "../_generated/dataModel";
import { macRingOf } from "../lib/macRings";
import { ownedMate } from "./index";
import { callReport, lineOf, recentCallsOf } from "./phone";
import { flueTarget } from "./routines";
import { requireAllowed } from "./locked";

// A call placed by a mate at work on its owner's Mac, from its own number.
// The Flue host places it with the code its phone_call tool runs, so every rule
// is the same. The Mac makes a key for each call and keeps it: asked again with that key, the answer is
// the first one and nothing rings.
//
// What came of the call goes back to that Mac: it reads `finished` and works one only after `take` said
// yes. One nobody took ten minutes after the call goes to the mate in Casuro (phone.ts deliverReport),
// which first shuts `take` (`giveToCloud`). So one of the two has it, never both.

const RINGING = "Ringing now. The call runs on its own; what came of it arrives when it ends.";
const NOT_SURE = "The phone service could not be reached, so the call may not have been placed. Do not call again unless the owner asks.";
const NOT_REACHED = "The phone service refused this call, so nothing rang.";
/** Longer than the host takes to give up on the phone service (Flue's channels/phone.ts askForDirectCall). */
const ASK_TIMEOUT_MS = 60_000;
const FINISHED_LOOK = 20;

const answerFields = v.union(
  v.object({ placed: v.literal(true), to: v.string(), from: v.string(), note: v.string() }),
  v.object({ placed: v.literal(false), reason: v.string() }),
);
export type Answer = { placed: true; to: string; from: string; note: string } | { placed: false; reason: string };
type Begun = { answer: Answer | null; asked: boolean; to: string };

// Not in convex/_generated until the next push, so named here.
const beginRef = makeFunctionReference<"mutation", { mateId: Id<"mates">; key: string; ring: string; to?: string }, Begun>("mates/phoneFromMac:begin");
const answeredRef = makeFunctionReference<"mutation", { mateId: Id<"mates">; key: string; answer: Answer }, null>("mates/phoneFromMac:answered");
const answerRef = makeFunctionReference<"query", { mateId: Id<"mates">; key: string }, Answer | null>("mates/phoneFromMac:answerOf");

const ringBy = async (ctx: Pick<QueryCtx, "db">, mateId: Id<"mates">, key: string): Promise<Doc<"mateMacRings"> | null> =>
  await ctx.db.query("mateMacRings").withIndex("by_mate_key", (q) => q.eq("mateId", mateId).eq("key", key)).first();

/** Writes the ask down before anything rings. `asked` is that this key was there already. */
export const begin = internalMutation({
  args: { mateId: v.id("mates"), key: v.string(), ring: v.string(), to: v.optional(v.string()) },
  handler: async (ctx, { mateId, key, ring, to }): Promise<Begun> => {
    const owned = await ownedMate(ctx, mateId);
    if (!owned) throw new ConvexError("Not authorized");
    requireAllowed(owned.mate);
    if (!key || key.length > 64) throw new ConvexError("Not a call's key");
    const have = await ringBy(ctx, mateId, key);
    if (have) return { answer: have.answer ?? null, asked: true, to: "" };
    const refused = (reason: string): Begun => ({ answer: { placed: false, reason }, asked: false, to: "" });
    const line = await lineOf(ctx, mateId);
    if (!line || line.status === "provisioning") return refused("This mate has no phone number.");
    const callee = to?.trim() || line.ownerCallerNumber;
    if (!callee) return refused("The owner has not verified their phone yet, so there is no number to call them on. They can do it on the mate's Phone tab, or give a number to call.");
    await ctx.db.insert("mateMacRings", { mateId, key, ring, createdAt: Date.now() });
    return { answer: null, asked: false, to: callee };
  },
});

export const answered = internalMutation({
  args: { mateId: v.id("mates"), key: v.string(), answer: answerFields },
  handler: async (ctx, { mateId, key, answer }): Promise<null> => {
    const ring = await ringBy(ctx, mateId, key);
    if (ring && !ring.answer) await ctx.db.patch(ring._id, { answer });
    return null;
  },
});

export const answerOf = internalQuery({
  args: { mateId: v.id("mates"), key: v.string() },
  handler: async (ctx, { mateId, key }): Promise<Answer | null> => (await ringBy(ctx, mateId, key))?.answer ?? null,
});

/** Asks the host once, and never again: a call whose answer was lost may be ringing. */
async function askHost(call: { mateId: string; ring: string; to: string; reason: string; briefing: string; initiative: "owner" | "mine" }): Promise<Answer> {
  const target = flueTarget();
  if (!target) return { placed: false, reason: "Calls are not set up on this server." };
  try {
    const response = await fetch(`${target.url}/jobs/mate-phone-call`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(target.token ? { Authorization: `Bearer ${target.token}` } : {}) },
      body: JSON.stringify(call),
      signal: AbortSignal.timeout(ASK_TIMEOUT_MS),
    });
    if (response.status >= 400 && response.status < 500) return { placed: false, reason: NOT_REACHED };
    if (!response.ok) return { placed: false, reason: NOT_SURE };
    const said = (await response.json()) as { placed?: boolean; to?: string; from?: string; reason?: string };
    if (said.placed) return { placed: true, to: said.to ?? call.to, from: said.from ?? "", note: RINGING };
    return { placed: false, reason: said.reason ?? NOT_SURE };
  } catch {
    return { placed: false, reason: NOT_SURE };
  }
}

/** Rings somebody from the mate's number: the owner's verified phone when `to` is left out. */
export const call = action({
  args: {
    mateId: v.id("mates"),
    key: v.string(),
    to: v.optional(v.string()),
    reason: v.string(),
    briefing: v.string(),
    initiative: v.union(v.literal("owner"), v.literal("mine")),
  },
  handler: async (ctx, { mateId, key, to, reason, briefing, initiative }): Promise<Answer> => {
    if (!reason.trim() || !briefing.trim()) return { placed: false, reason: "Say why you are calling and what you want from the call." };
    const ring = crypto.randomUUID();
    const begun = await ctx.runMutation(beginRef, { mateId, key, ring, ...(to ? { to } : {}) });
    if (begun.answer) return begun.answer;
    if (begun.asked) {
      // The first ask is still out, or its action died: wait for its answer, and never ask in its place.
      for (const until = Date.now() + ASK_TIMEOUT_MS; Date.now() < until; ) {
        await new Promise((resolve) => setTimeout(resolve, 1_000));
        const answer = await ctx.runQuery(answerRef, { mateId, key });
        if (answer) return answer;
      }
      return { placed: false, reason: NOT_SURE };
    }
    const answer = await askHost({ mateId, ring, to: begun.to, reason, briefing, initiative });
    await ctx.runMutation(answeredRef, { mateId, key, answer });
    return answer;
  },
});

/** What the mate's recent_calls tool reads, for its owner's Mac. */
export const recent = query({
  args: { mateId: v.id("mates"), limit: v.optional(v.number()), transcripts: v.optional(v.boolean()) },
  handler: async (ctx, { mateId, limit, transcripts }) => ((await ownedMate(ctx, mateId)) ? await recentCallsOf(ctx, mateId, limit, transcripts) : []),
});

const callOf = async (ctx: Pick<QueryCtx, "db">, ring: string): Promise<Doc<"matePhoneCalls"> | null> => {
  for (const room of [`openai-sip:out-${ring}`, `phone-out-${ring}`]) {
    const row = await ctx.db.query("matePhoneCalls").withIndex("by_room", (q) => q.eq("livekitRoom", room)).first();
    if (row) return row;
  }
  return null;
};

/** The Mac's calls that ended and that nobody has taken on. */
export const finished = query({
  args: { mateId: v.id("mates") },
  handler: async (ctx, { mateId }) => {
    if (!(await ownedMate(ctx, mateId))) return [];
    const rings = await ctx.db.query("mateMacRings").withIndex("by_mate", (q) => q.eq("mateId", mateId)).order("desc").take(FINISHED_LOOK);
    const waiting = [];
    for (const { key, ring, givenAt } of rings) {
      if (givenAt) continue;
      const row = await callOf(ctx, ring);
      if (row?.reportState !== "pending") continue;
      const { type, attributes, body } = callReport(row);
      waiting.push({ key, type, attributes, body });
    }
    return waiting;
  },
});

/** True when what came of the call is this Mac's to work; false when it was taken, or went to the mate in Casuro. */
export const take = mutation({
  args: { mateId: v.id("mates"), key: v.string() },
  handler: async (ctx, { mateId, key }): Promise<boolean> => {
    if (!(await ownedMate(ctx, mateId))) throw new ConvexError("Not authorized");
    const ring = await ringBy(ctx, mateId, key);
    const row = ring && !ring.givenAt ? await callOf(ctx, ring.ring) : null;
    if (row?.reportState !== "pending") return false;
    await ctx.db.patch(row._id, { reportState: "sent", reportedAt: Date.now(), reportError: undefined });
    return true;
  },
});

/** The Mac did not take it in time: from here it is the mate in Casuro's. False when the Mac was first. */
export const giveToCloud = internalMutation({
  args: { callId: v.id("matePhoneCalls") },
  handler: async (ctx, { callId }): Promise<boolean> => {
    const row = await ctx.db.get(callId);
    if (row?.reportState !== "pending") return false;
    const ring = await macRingOf(ctx, row.livekitRoom);
    if (ring && !ring.givenAt) await ctx.db.patch(ring._id, { givenAt: Date.now() });
    return true;
  },
});
