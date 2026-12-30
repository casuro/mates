import { ConvexError, v, type Infer } from "convex/values";
import { internalMutation, internalQuery, mutation, query, type MutationCtx } from "../_generated/server";
import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { AVATAR_DAILY_CREDITS } from "../billing/creditUnit";
import { heldSpendRefusal } from "../billing/credits";
import { AVATAR_MAX_HOLD_USD, AVATAR_MODEL, avatarHoldUsd, type AvatarQuality } from "../lib/ai/avatarModel";
import { settleCostEvent, startCostEvent, toMicros } from "../lib/ai/costLedger";
import { costSite } from "../lib/ai/costSites";
import {
  AVATAR_DRAFTS,
  AVATAR_REFERENCES_MAX,
  AVATAR_REFERENCE_BYTES,
  AVATAR_STYLE_PICTURES,
  AVATAR_WORDS_MAX,
  draftPrompt,
  masterPrompt,
  statePrompt,
} from "../lib/avatarStyle";
import { WEB_URL } from "../lib/instance";
import { AVATAR_STATES, deleteAvatar, deleteLeftFiles, type AvatarState } from "../lib/mateAvatar";
import { activeMember, currentUser, isActiveMember } from "./index";

// A mate's own avatar, made from its owner's words and pictures (schema:
// mateAvatars). Four drafts; the one picked is made again in full as the
// master, and the other two states are made from the master, never from
// each other. Each picture is one call to the model: its ledger row is
// opened here in the mutation that asks for it, behind the spend gate, the
// call is made by avatarMaker.ts, and `made` settles the row and puts the
// picture in its place. A picture made on the person's Mac, on their own
// plan, is only kept here (`adopt`, `fill`).
//
// What a mate is drawn with, and letting go of an avatar, is lib/mateAvatar.ts.

export const AVATAR_SITE = "mates.avatar";
/** A picture not back by then is not coming. Past the maker's own timeout, inside the ledger's. */
export const GIVE_UP_MS = 6 * 60_000;
/** A state the Mac said it would send, and did not. */
export const MAC_GIVE_UP_MS = 15 * 60_000;
/** A picture sent by a Mac is 512 pixels square, so this is plenty. */
export const ADOPTED_BYTES = 3 * 1024 * 1024;

const REFERENCE_TYPES = ["image/png", "image/jpeg", "image/webp"];
const ADOPTED_TYPES = ["image/png", "image/webp"];
const NOT_MADE = "The picture could not be made. Try again.";

const stateArg = v.union(v.literal("standing"), v.literal("laptop"), v.literal("phone"));
/** What a call is for: a draft by its number, the master, or one state. */
const slotArg = v.union(v.object({ draft: v.number() }), v.literal("master"), stateArg);
type Slot = Infer<typeof slotArg>;
type Avatar = Doc<"mateAvatars">;
type States = NonNullable<Avatar["states"]>;

const drafting = (avatar: Avatar) => avatar.drafts.some((draft) => draft.callId);
const making = (states: States | undefined) => AVATAR_STATES.some((state) => states?.[state].callId || states?.[state].status === "making");
const settled = (states: States) => (making(states) ? ("making" as const) : ("ready" as const));

/** The signed-in person's own avatar, while they are still in its organization. */
async function mine(ctx: MutationCtx, avatarId: Id<"mateAvatars">): Promise<Avatar> {
  const avatar = await ctx.db.get(avatarId);
  const user = avatar && (await activeMember(ctx, avatar.organizationId));
  if (!avatar || avatar.userId !== user?._id) throw new ConvexError("This avatar is gone");
  return avatar;
}

async function member(ctx: MutationCtx, organizationId: Id<"organizations">): Promise<Doc<"users">> {
  const user = await activeMember(ctx, organizationId);
  if (!user) throw new ConvexError("You are not in this organization");
  return user;
}

function wordsOf(words: string): string {
  const said = words.trim();
  if (said.length > AVATAR_WORDS_MAX) throw new ConvexError(`Keep it under ${AVATAR_WORDS_MAX.toLocaleString("en-US")} characters`);
  return said;
}

/** Refuses a file that is not a picture of these types and this size. A refused mutation changes nothing, so the file is left for its uploader to try again with. */
async function checkFile(ctx: MutationCtx, storageId: Id<"_storage">, types: string[], bytes: number) {
  const file = await ctx.db.system.get(storageId);
  if (!file) throw new ConvexError("The picture did not arrive. Add it again.");
  if (!types.includes(file.contentType ?? "")) throw new ConvexError("Use a PNG, JPEG or WebP picture");
  if (file.size > bytes) throw new ConvexError(`Keep each picture under ${bytes / 1024 / 1024} MB`);
}

async function checkAsk(ctx: MutationCtx, words: string, references: Id<"_storage">[]) {
  if (!words && references.length === 0) throw new ConvexError("Say what it should look like");
  if (references.length > AVATAR_REFERENCES_MAX) throw new ConvexError(`Add up to ${AVATAR_REFERENCES_MAX} pictures`);
  for (const id of references) await checkFile(ctx, id, REFERENCE_TYPES, AVATAR_REFERENCE_BYTES);
}

/** One running set per person: another avatar of theirs still being made here. */
async function checkIdle(ctx: MutationCtx, userId: Id<"users">, except?: Id<"mateAvatars">) {
  const theirs = await ctx.db
    .query("mateAvatars")
    .withIndex("by_user", (q) => q.eq("userId", userId))
    .collect();
  if (theirs.some((row) => row._id !== except && row.by === "cloud" && (row.status === "drafting" || row.status === "making"))) {
    throw new ConvexError("Another avatar is still being made. Wait for it to finish.");
  }
}

/** Our own portrait that shows the style, from this host's own copy. None where the picture maker could not fetch it: on a laptop. */
const stylePicture = (state: AvatarState): string | undefined =>
  WEB_URL.startsWith("https://") ? `${WEB_URL.replace(/\/+$/, "")}${AVATAR_STYLE_PICTURES[state]}` : undefined;

/** What a call sends: its words, how fine, and the pictures (the style's by address, the person's by file), in the order the words name them. */
function workFor(avatar: Avatar, slot: Slot): { prompt: string; quality: AvatarQuality; style?: string; files: Id<"_storage">[] } {
  if (typeof slot === "object") {
    const style = stylePicture("standing");
    return {
      prompt: draftPrompt(avatar.words, avatar.references.length, style !== undefined),
      quality: "medium",
      style,
      files: avatar.references,
    };
  }
  const files = avatar.master ? [avatar.master] : [];
  if (slot === "master" || slot === "standing") return { prompt: masterPrompt(), quality: "high", files };
  const style = stylePicture(slot);
  return { prompt: statePrompt(slot, style !== undefined), quality: "high", style, files };
}

const callIdOf = (avatarId: Id<"mateAvatars">, slot: Slot, now: number) =>
  `${avatarId}:${typeof slot === "object" ? `draft${slot.draft}` : slot}:${now}`;

/** USD the calls can cost together. */
const holdOf = (avatar: Avatar, slots: Slot[]) =>
  slots.reduce((sum, slot) => {
    const work = workFor(avatar, slot);
    return sum + avatarHoldUsd(work.quality, work.files.length + (work.style ? 1 : 0));
  }, 0);

/** Why the maker's wallet or the organization's day may not take these calls on, or null. */
async function refusalFor(ctx: MutationCtx, avatar: Avatar, slots: Slot[]): Promise<string | null> {
  if (!process.env.OPENROUTER_API_KEY) return "Avatars can't be made right now";
  const org = await ctx.db.get(avatar.organizationId);
  if (!org) return "This organization is gone";
  return await heldSpendRefusal(ctx, org, avatar.userId, {
    siteKey: AVATAR_SITE,
    maxMicros: toMicros(holdOf(avatar, slots)),
    heldMicros: toMicros(AVATAR_MAX_HOLD_USD),
    dailyCredits: AVATAR_DAILY_CREDITS,
    allowance: "avatar",
  });
}

/** Opens each call's ledger row and sets it going. The caller has asked `refusalFor` and put the call ids in the row. */
async function begin(ctx: MutationCtx, avatar: Avatar, slots: Slot[], now: number) {
  for (const slot of slots) {
    const callId = callIdOf(avatar._id, slot, now);
    await startCostEvent(ctx, {
      idempotencyKey: `avatar:${callId}`,
      occurredAt: now,
      ownerType: "organization",
      organizationId: avatar.organizationId,
      userId: avatar.userId,
      siteKey: AVATAR_SITE,
      costCategory: costSite(AVATAR_SITE).costCategory,
      recordedBy: "convex",
      provider: "openrouter",
      model: AVATAR_MODEL,
      unit: "images",
      subjectType: "mateAvatar",
      subjectId: avatar._id,
    });
    await ctx.scheduler.runAfter(0, internal.mates.avatarMaker.make, { avatarId: avatar._id, slot, callId });
    await ctx.scheduler.runAfter(GIVE_UP_MS, internal.mates.avatars.giveUp, { avatarId: avatar._id, slot, callId });
  }
}

const DRAFT_SLOTS: Slot[] = Array.from({ length: AVATAR_DRAFTS }, (_, draft) => ({ draft }));

/** Asks for a new set of drafts on a row that holds its words and references. */
async function draw(ctx: MutationCtx, avatarId: Id<"mateAvatars">) {
  const now = Date.now();
  await ctx.db.patch(avatarId, {
    drafts: DRAFT_SLOTS.map((slot) => ({ callId: callIdOf(avatarId, slot, now) })),
    pick: undefined,
    master: undefined,
    states: undefined,
    status: "drafting",
    error: undefined,
    updatedAt: now,
  });
  const avatar = (await ctx.db.get(avatarId))!;
  const refused = await refusalFor(ctx, avatar, DRAFT_SLOTS);
  if (refused) throw new ConvexError(refused);
  await begin(ctx, avatar, DRAFT_SLOTS, now);
}

/** Four drafts from the person's words, their pictures, or both. */
export const start = mutation({
  args: { organizationId: v.id("organizations"), words: v.string(), references: v.optional(v.array(v.id("_storage"))) },
  returns: v.id("mateAvatars"),
  handler: async (ctx, args): Promise<Id<"mateAvatars">> => {
    const user = await member(ctx, args.organizationId);
    const words = wordsOf(args.words);
    const references = [...new Set(args.references ?? [])];
    await checkAsk(ctx, words, references);
    await checkIdle(ctx, user._id);
    const now = Date.now();
    const avatarId = await ctx.db.insert("mateAvatars", {
      organizationId: args.organizationId,
      userId: user._id,
      by: "cloud",
      words,
      references,
      drafts: [],
      status: "drafting",
      createdAt: now,
      updatedAt: now,
    });
    await draw(ctx, avatarId);
    return avatarId;
  },
});

/** Four new drafts in place of what the row held. `references` is the whole list: one left out is deleted. */
export const redraft = mutation({
  args: { avatarId: v.id("mateAvatars"), words: v.string(), references: v.optional(v.array(v.id("_storage"))) },
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    const avatar = await mine(ctx, args.avatarId);
    if (avatar.usedAt !== undefined) throw new ConvexError("A mate has this avatar. Start a new one.");
    if (drafting(avatar)) throw new ConvexError("These are still being made");
    const words = wordsOf(args.words);
    const references = [...new Set(args.references ?? [])];
    await checkAsk(ctx, words, references);
    await checkIdle(ctx, avatar.userId, avatar._id);
    await ctx.db.patch(avatar._id, { by: "cloud", words, references });
    await draw(ctx, avatar._id);
    await deleteLeftFiles(ctx, avatar, await ctx.db.get(avatar._id));
    return null;
  },
});

/**
 * One draft becomes the character: it stands in at once, and is made again
 * in full; the other two states follow from that. The drafts stay until a
 * mate takes the avatar, so another can be picked.
 */
export const choose = mutation({
  args: { avatarId: v.id("mateAvatars"), pick: v.number() },
  returns: v.null(),
  handler: async (ctx, { avatarId, pick }): Promise<null> => {
    const avatar = await mine(ctx, avatarId);
    const draft = avatar.drafts[pick]?.storageId;
    if (!draft) throw new ConvexError("This draft is gone");
    // Pressed twice, or picked again after Back: what was made of it stands.
    if (avatar.pick === pick && avatar.states) return null;
    await checkIdle(ctx, avatar.userId, avatarId);
    const now = Date.now();
    const states: States = {
      standing: { status: "ready", storageId: draft, callId: callIdOf(avatarId, "master", now) },
      laptop: { status: "making" },
      phone: { status: "making" },
    };
    await ctx.db.patch(avatarId, { pick, master: draft, states, references: [], status: "making", error: undefined, updatedAt: now });
    const chosen = (await ctx.db.get(avatarId))!;
    // Asked for all three, so that a set is not left half made for money.
    const refused = await refusalFor(ctx, chosen, ["master", "laptop", "phone"]);
    if (refused) throw new ConvexError(refused);
    await begin(ctx, chosen, ["master"], now);
    await deleteLeftFiles(ctx, avatar, chosen);
    return null;
  },
});

/** One state made again, always from the master. The picture it has stays until the new one is there. */
export const again = mutation({
  args: { avatarId: v.id("mateAvatars"), state: stateArg },
  returns: v.null(),
  handler: async (ctx, { avatarId, state }): Promise<null> => {
    const avatar = await mine(ctx, avatarId);
    const states = avatar.states;
    if (!states || !avatar.master) throw new ConvexError("Pick a draft first");
    if (states[state].status === "making" || states[state].callId) throw new ConvexError("This one is still being made");
    await checkIdle(ctx, avatar.userId, avatarId);
    const refused = await refusalFor(ctx, avatar, [state]);
    if (refused) throw new ConvexError(refused);
    const now = Date.now();
    await ctx.db.patch(avatarId, {
      states: { ...states, [state]: { status: "making", callId: callIdOf(avatarId, state, now), ...(states[state].storageId ? { storageId: states[state].storageId } : {}) } },
      status: "making",
      updatedAt: now,
    });
    await begin(ctx, avatar, [state], now);
    return null;
  },
});

/** Where to send one picture: a reference, or one made on the person's Mac. */
export const uploadUrl = mutation({
  args: { organizationId: v.id("organizations") },
  returns: v.string(),
  handler: async (ctx, { organizationId }): Promise<string> => {
    await member(ctx, organizationId);
    return await ctx.storage.generateUploadUrl();
  },
});

/** Keeps an avatar made on the person's Mac. A state left out is on its way (`fill`). */
export const adopt = mutation({
  args: {
    organizationId: v.id("organizations"),
    words: v.string(),
    standing: v.id("_storage"),
    laptop: v.optional(v.id("_storage")),
    phone: v.optional(v.id("_storage")),
  },
  returns: v.id("mateAvatars"),
  handler: async (ctx, args): Promise<Id<"mateAvatars">> => {
    const user = await member(ctx, args.organizationId);
    const words = wordsOf(args.words);
    const now = Date.now();
    const callId = `mac:${now}`;
    for (const state of AVATAR_STATES) {
      const id = args[state];
      if (id) await checkFile(ctx, id, ADOPTED_TYPES, ADOPTED_BYTES);
    }
    const stateFrom = (storageId?: Id<"_storage">): States[AvatarState] => (storageId ? { status: "ready", storageId } : { status: "making", callId });
    const states: States = { standing: stateFrom(args.standing), laptop: stateFrom(args.laptop), phone: stateFrom(args.phone) };
    const avatarId = await ctx.db.insert("mateAvatars", {
      organizationId: args.organizationId,
      userId: user._id,
      by: "mac",
      words,
      references: [],
      drafts: [],
      master: args.standing,
      states,
      status: settled(states),
      createdAt: now,
      updatedAt: now,
    });
    for (const slot of ["laptop", "phone"] as const) {
      if (!args[slot]) await ctx.scheduler.runAfter(MAC_GIVE_UP_MS, internal.mates.avatars.giveUp, { avatarId, slot, callId });
    }
    return avatarId;
  },
});

/** One state made on the person's Mac, in place of what was there or on its way. */
export const fill = mutation({
  args: { avatarId: v.id("mateAvatars"), state: stateArg, storageId: v.id("_storage") },
  returns: v.null(),
  handler: async (ctx, { avatarId, state, storageId }): Promise<null> => {
    const avatar = await mine(ctx, avatarId);
    if (avatar.by !== "mac" || !avatar.states) throw new ConvexError("This avatar was not made on your Mac");
    await checkFile(ctx, storageId, ADOPTED_TYPES, ADOPTED_BYTES);
    const states: States = { ...avatar.states, [state]: { status: "ready", storageId } };
    await ctx.db.patch(avatarId, { states, status: settled(states), updatedAt: Date.now() });
    await deleteLeftFiles(ctx, avatar, await ctx.db.get(avatarId));
    return null;
  },
});

/** The avatar as it is being made. Its maker sees all of it; the others in the organization, the pictures of one a mate wears. */
export const get = query({
  args: { avatarId: v.id("mateAvatars") },
  handler: async (ctx, { avatarId }) => {
    const avatar = await ctx.db.get(avatarId);
    const user = await currentUser(ctx);
    if (!avatar || !user || !(await isActiveMember(ctx, avatar.organizationId, user._id))) return null;
    const own = avatar.userId === user._id;
    if (!own && avatar.usedAt === undefined) return null;
    const url = async (id: Id<"_storage"> | undefined) => (id ? await ctx.storage.getUrl(id) : null);
    const state = async (name: AvatarState) => {
      const at = avatar.states?.[name];
      const address = await url(at?.storageId);
      return { status: at?.status ?? ("making" as const), ...(address ? { url: address } : {}), ...(at?.error ? { error: at.error } : {}) };
    };
    const [standing, laptop, phone] = await Promise.all(AVATAR_STATES.map(state));
    return {
      avatarId,
      status: avatar.status,
      ...(avatar.error ? { error: avatar.error } : {}),
      drafts: own ? await Promise.all(avatar.drafts.map((draft) => url(draft.storageId))) : [],
      ...(own && avatar.pick !== undefined ? { pick: avatar.pick } : {}),
      states: { standing, laptop, phone },
    };
  },
});

/** Deletes an avatar no mate wears, whatever is still being made of it. */
export const drop = mutation({
  args: { avatarId: v.id("mateAvatars") },
  returns: v.null(),
  handler: async (ctx, { avatarId }): Promise<null> => {
    if (!(await ctx.db.get(avatarId))) return null;
    const avatar = await mine(ctx, avatarId);
    if (avatar.usedAt !== undefined) throw new ConvexError("A mate has this avatar");
    await deleteAvatar(ctx, avatar);
    return null;
  },
});

const awaits = (avatar: Avatar | null, slot: Slot, callId: string) =>
  callId === (typeof slot === "object" ? avatar?.drafts[slot.draft] : avatar?.states?.[slot === "master" ? "standing" : slot])?.callId;

/** What the maker is to send, or null when nobody waits for this call any more. */
export const work = internalQuery({
  args: { avatarId: v.id("mateAvatars"), slot: slotArg, callId: v.string() },
  handler: async (ctx, { avatarId, slot, callId }) => {
    const avatar = await ctx.db.get(avatarId);
    return avatar && awaits(avatar, slot, callId) ? workFor(avatar, slot) : null;
  },
});

/** Puts a call's picture, or that there is none, in its place. False when nobody waits for it. */
async function place(ctx: MutationCtx, args: { avatarId: Id<"mateAvatars">; slot: Slot; callId: string; storageId?: Id<"_storage">; error?: string }) {
  const avatar = await ctx.db.get(args.avatarId);
  const { slot, storageId } = args;
  if (!avatar || !awaits(avatar, slot, args.callId)) return false;
  const now = Date.now();
  const error = storageId ? undefined : (args.error ?? NOT_MADE);

  if (typeof slot === "object") {
    const drafts = avatar.drafts.map((draft, i) => (i === slot.draft ? (storageId ? { storageId } : {}) : draft));
    const waiting = drafts.some((draft) => draft.callId);
    const some = drafts.some((draft) => draft.storageId);
    // A draft picked while others were still being made: the row is past drafting.
    const status = avatar.states ? avatar.status : waiting ? "drafting" : some ? "drafted" : "failed";
    await ctx.db.patch(avatar._id, { drafts, status, error: status === "failed" ? error : undefined, updatedAt: now });
    return true;
  }

  const before = avatar.states!;
  if (slot === "master") {
    // The two states are made from the master, so they wait for it. Without
    // one the draft goes on standing in, and they can be asked for again.
    const next = { ...avatar, master: storageId ?? avatar.master };
    const stopped = error ?? (await refusalFor(ctx, next, ["laptop", "phone"]));
    const follow = (state: "laptop" | "phone"): States[AvatarState] =>
      stopped ? { status: "failed", error: stopped } : { status: "making", callId: callIdOf(avatar._id, state, now) };
    const states: States = { standing: { status: "ready", storageId: next.master }, laptop: follow("laptop"), phone: follow("phone") };
    await ctx.db.patch(avatar._id, { master: next.master, states, status: settled(states), updatedAt: now });
    if (!stopped) await begin(ctx, next, ["laptop", "phone"], now);
  } else {
    const kept = storageId ?? before[slot].storageId;
    const states: States = {
      ...before,
      [slot]: { status: storageId ? "ready" : "failed", ...(kept ? { storageId: kept } : {}), ...(error ? { error } : {}) },
    };
    await ctx.db.patch(avatar._id, { states, status: settled(states), updatedAt: now });
  }
  await deleteLeftFiles(ctx, avatar, await ctx.db.get(avatar._id));
  return true;
}

/** The end of a call (avatarMaker.ts): its cost settled whether or not the picture is still wanted, and the picture placed or deleted. */
export const made = internalMutation({
  args: {
    avatarId: v.id("mateAvatars"),
    slot: slotArg,
    callId: v.string(),
    storageId: v.optional(v.id("_storage")),
    /** Said to the person. */
    error: v.optional(v.string()),
    /** What went wrong, for the ledger. */
    fault: v.optional(v.string()),
    /** Set when the provider made a picture: it is charged even if it cannot be kept. */
    cost: v.optional(v.object({ usd: v.number(), stated: v.boolean() })),
  },
  returns: v.null(),
  handler: async (ctx, { cost, fault, ...call }): Promise<null> => {
    await settleCostEvent(ctx, {
      idempotencyKey: `avatar:${call.callId}`,
      status: cost ? "completed" : "failed",
      settledAt: Date.now(),
      quantity: cost ? 1 : 0,
      ...(cost ? { costMicros: toMicros(cost.usd) } : {}),
      costStatus: cost ? (cost.stated ? "provider_reported" : "estimated") : "unknown",
      ...(fault ? { error: fault } : {}),
    });
    if (!(await place(ctx, call)) && call.storageId) await ctx.storage.delete(call.storageId);
    return null;
  },
});

/** A call that never answered, or a state a Mac never sent: its place says so. The ledger closes its own row. */
export const giveUp = internalMutation({
  args: { avatarId: v.id("mateAvatars"), slot: slotArg, callId: v.string() },
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    await place(ctx, args);
    return null;
  },
});
