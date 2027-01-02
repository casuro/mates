import { ConvexError, v } from "convex/values";
import { internalMutation, mutation, query, type QueryCtx } from "../_generated/server";
import type { Doc, Id } from "../_generated/dataModel";
import { internal } from "../_generated/api";
import { requireServerSecret } from "../lib/serverSecret";
import { ownedMate } from "./index";
import { requireAllowed } from "./locked";

// What was said to a Dynamic mate on its owner's Mac while that Mac
// answered. The mate's conversation is Flue's
// log, which takes no words without running a turn, so these are kept
// beside it: the desktop app copies them up (`add`), the chat shows them by
// the time they were said (`list`), and the mate is given what it has not
// seen at the start of its next turn (`forAgent`, apps/agents/flue
// src/agents/mate.ts). Copying wakes nobody and costs no AI.

const MAX_ITEMS = 100;
const MAX_TEXT = 100_000;
const CUT_NOTE = "\n\n[cut here: the rest is on the Mac]";
/** A Mac's clock further off than this is corrected for. */
const CLOCK_SLACK_MS = 30_000;
/** How much of the Mac's words one turn is given at most. */
const FOR_AGENT_CHARS = 32_000;
/** And how much of that one Mac's notes may take: a third, as when the Mac packed them into a message. */
const NOTES_CHARS = Math.floor(FOR_AGENT_CHARS / 3);
/**
 * How much text one function reads or deletes at most: a text can be
 * 100,000 characters, and Convex stops a function at 16 MiB read.
 */
const READ_CHARS = 2_000_000;
/** And how many items, short ones being many. */
const READ_ROWS = 4_000;

type MacItem = Doc<"mateMacItems">;

/** A text kept to `max` characters, never cut inside an emoji. */
function cut(text: string, max: number): string {
  if (text.length <= max) return text;
  return text.slice(0, max - CUT_NOTE.length).replace(/[\uD800-\uDBFF]$/, "") + CUT_NOTE;
}

/**
 * What was said on a Mac, copied up by its app: all of the call is stored
 * or none. An item already here is skipped, so a call can be made again
 * until it is known to have arrived. `gone` when the mate was removed,
 * which is when the Mac stops trying.
 */
export const add = mutation({
  args: {
    mateId: v.id("mates"),
    deviceId: v.string(),
    deviceName: v.string(),
    /** The Mac's clock as it sends this. */
    now: v.number(),
    items: v.array(
      v.object({
        itemId: v.string(),
        at: v.number(),
        role: v.union(v.literal("user"), v.literal("mate")),
        text: v.string(),
        agent: v.optional(v.union(v.literal("claude"), v.literal("codex"))),
        /** The mate was told already, the old way: shown, never given to it again. */
        known: v.optional(v.boolean()),
        /** For the mate only, not the chat: its notes on that Mac as they are now, or a line on what happened. */
        kind: v.optional(v.union(v.literal("notes"), v.literal("event"))),
        /** The mate prepared its copy to share (./links.ts) before it said this. */
        share: v.optional(v.literal(true)),
      }),
    ),
  },
  handler: async (ctx, { mateId, deviceId, deviceName, now, items }): Promise<{ ok: true } | { gone: true }> => {
    const owned = await ownedMate(ctx, mateId);
    if (!owned) {
      if ((await ctx.auth.getUserIdentity()) && !(await ctx.db.get(mateId))) return { gone: true };
      throw new ConvexError("Not authorized");
    }
    // Said on a Mac is done on a Mac, where a locked mate does not run.
    requireAllowed(owned.mate);
    if (items.length > MAX_ITEMS) throw new ConvexError(`At most ${MAX_ITEMS} items at a time`);
    const here = Date.now();
    const off = Math.abs(here - now) > CLOCK_SLACK_MS ? here - now : 0;
    const newest = await ctx.db
      .query("mateMacItems")
      .withIndex("by_mate_seq", (q) => q.eq("mateId", mateId))
      .order("desc")
      .first();
    let seq = newest?.seq ?? 0;
    for (const { itemId, at, role, text, agent, known, kind, share } of items) {
      const have = await ctx.db
        .query("mateMacItems")
        .withIndex("by_mate_item", (q) => q.eq("mateId", mateId).eq("itemId", itemId))
        .first();
      if (have) continue;
      await ctx.db.insert("mateMacItems", {
        mateId,
        organizationId: owned.mate.organizationId,
        itemId,
        deviceId,
        deviceName,
        seq: known ? 0 : ++seq,
        at: at + off,
        role,
        text: cut(text, MAX_TEXT),
        ...(agent ? { agent } : {}),
        ...(kind ? { kind } : {}),
        ...(share ? { share } : {}),
      });
    }
    return { ok: true };
  },
});

/**
 * The items said before `before`, newest first, up to `limit` that `accept`
 * takes and to what one function may read. Items of one moment stay on one
 * page, since the next one starts strictly before this one's oldest;
 * `next` is where that is, or null when nothing older is left.
 */
async function pageBefore(
  ctx: QueryCtx,
  mateId: Id<"mates">,
  before: number | undefined,
  limit: number,
  accept: (row: MacItem) => boolean = () => true,
): Promise<{ rows: MacItem[]; next: number | null }> {
  const stream = ctx.db
    .query("mateMacItems")
    .withIndex("by_mate_at", (q) => (before === undefined ? q.eq("mateId", mateId) : q.eq("mateId", mateId).lt("at", before)))
    .order("desc");
  const rows: MacItem[] = [];
  let chars = 0;
  let read = 0;
  let last: number | undefined;
  for await (const row of stream) {
    if (last !== undefined && row.at !== last && (rows.length >= limit || chars >= READ_CHARS || read >= READ_ROWS)) return { rows, next: last };
    last = row.at;
    chars += row.text.length;
    read++;
    if (accept(row)) rows.push(row);
  }
  return { rows, next: null };
}

const pageSize = (limit: number | undefined, most: number) => Math.max(1, Math.min(most, Math.floor(limit ?? most)));

/** What the chat shows of the Macs: a page, oldest first. The same readers as the mate's chat. */
export const list = query({
  args: { mateId: v.id("mates"), before: v.optional(v.number()), limit: v.optional(v.number()) },
  handler: async (ctx, { mateId, before, limit }) => {
    if (!(await ownedMate(ctx, mateId))) return { items: [], more: false };
    const { rows, next } = await pageBefore(ctx, mateId, before, pageSize(limit, 200), (row) => !row.kind);
    return {
      items: rows.reverse().map(({ itemId, deviceId, deviceName, at, role, text, agent, share }) => ({
        itemId,
        deviceId,
        deviceName,
        at,
        role,
        text,
        ...(agent ? { agent } : {}),
        ...(share ? { share } : {}),
      })),
      more: next !== null,
    };
  },
});

type Given = { seq: number; at: number; deviceName: string; role: "user" | "mate"; text: string; kind?: "notes" | "event" };

/**
 * What the mate has not seen yet, for the start of its turn: the items past
 * its cursor in the order they arrived, the newest that fit, each whole.
 * The newest alone may be longer than fits; it is then given cut, so the
 * mate is never told of nothing. Notes come first and are never left out:
 * the newest of each Mac, since each copy holds all of them. `left` older
 * messages were left out (readForAgent has them); `upTo` is where the
 * cursor moves to.
 */
export const forAgent = query({
  args: { mateId: v.id("mates"), secret: v.string(), after: v.number() },
  handler: async (ctx, { mateId, secret, after }) => {
    requireServerSecret(secret);
    // Never below 0, where what the mate was told the old way is.
    const seen = Math.max(0, after);
    let room = FOR_AGENT_CHARS;
    let upTo = seen;
    const notes = new Map<string, Given>();
    const noteSeqs: number[] = [];
    let read = 0;
    for await (const { seq, at, deviceId, deviceName, role, text } of ctx.db
      .query("mateMacItems")
      .withIndex("by_mate_kind_seq", (q) => q.eq("mateId", mateId).eq("kind", "notes").gt("seq", seen))
      .order("desc")) {
      noteSeqs.push(seq);
      if (!notes.has(deviceId)) {
        const kept = cut(text, NOTES_CHARS);
        notes.set(deviceId, { seq, at, deviceName, role, text: kept, kind: "notes" });
        room -= kept.length;
      }
      read += text.length;
      if (read >= READ_CHARS) break;
    }
    const items: Given[] = [];
    for await (const { seq, at, deviceName, role, text, kind } of ctx.db
      .query("mateMacItems")
      .withIndex("by_mate_seq", (q) => q.eq("mateId", mateId).gt("seq", seen))
      .order("desc")) {
      upTo = Math.max(upTo, seq);
      if (kind === "notes") continue;
      if (items.length > 0 && text.length > room) break;
      items.unshift({ seq, at, deviceName, role, text: cut(text, FOR_AGENT_CHARS), ...(kind ? { kind } : {}) });
      room -= text.length;
      if (room <= 0) break;
    }
    // Every number from 1 is one item, so those left out need no reading; notes among them are not missing.
    const oldest = items[0]?.seq ?? seen + 1;
    const left = oldest - seen - 1 - noteSeqs.filter((seq) => seq < oldest).length;
    return { items: [...notes.values(), ...items], left: Math.max(0, left), upTo };
  },
});

/**
 * Older words said on a Mac, for the mate's read_mac_chat: the newest 40
 * before a time, those holding `query` when given one. `before` in the
 * answer is where to go on from, or null when nothing older is left.
 */
export const readForAgent = query({
  args: { mateId: v.id("mates"), secret: v.string(), query: v.optional(v.string()), before: v.optional(v.number()) },
  handler: async (ctx, { mateId, secret, query: sought, before }) => {
    requireServerSecret(secret);
    const words = sought?.trim().toLowerCase();
    const { rows, next } = await pageBefore(ctx, mateId, before, 40, (row) => row.kind !== "notes" && (!words || row.text.toLowerCase().includes(words)));
    // The newest that fit, as in forAgent; going on starts at the oldest one given.
    const items: { at: number; deviceName: string; role: "user" | "mate"; text: string }[] = [];
    let room = FOR_AGENT_CHARS;
    for (const { at, deviceName, role, text } of rows) {
      if (items.length > 0 && text.length > room) return { items, before: items[0].at };
      items.unshift({ at, deviceName, role, text: cut(text, FOR_AGENT_CHARS) });
      room -= text.length;
    }
    return { items, before: next };
  },
});

const SWEEP_BATCH = 100;

/** A removed mate's rows, a batch at a time (mates/index.ts removeMateRecords). */
export const sweep = internalMutation({
  args: { mateId: v.id("mates") },
  handler: async (ctx, { mateId }) => {
    const rows: MacItem[] = [];
    let chars = 0;
    let more = false;
    for await (const row of ctx.db.query("mateMacItems").withIndex("by_mate_item", (q) => q.eq("mateId", mateId))) {
      rows.push(row);
      chars += row.text.length;
      more = rows.length >= SWEEP_BATCH || chars >= READ_CHARS;
      if (more) break;
    }
    for (const row of rows) await ctx.db.delete(row._id);
    if (more) await ctx.scheduler.runAfter(0, internal.mates.macItems.sweep, { mateId });
  },
});
