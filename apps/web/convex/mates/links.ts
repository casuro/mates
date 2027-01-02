import { ConvexError, v } from "convex/values";
import { action, internalMutation, internalQuery, mutation, query, type MutationCtx, type QueryCtx } from "../_generated/server";
import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { VOICES } from "../../src/lib/mate-chat/voices";
import { DESCRIPTION_MAX, NAME_MAX, ROUTINE_NAME_MAX, jobOf, markOf, partsOfJob, readMateFile, sayWhen, writeMateFile, type MateFile, type When } from "../../src/lib/mate-file";
import { addLessons, cleaned } from "../lessons/lessons";
import { AGENT_COLORS, mascotCharacter, shapeOf } from "../lib/agentLooks";
import { avatarFrom, avatarOf, copyPictures, deleteMateLink, deletePictures, picturesOf, type Pictures } from "../lib/mateAvatar";
import { requireServerSecret } from "../lib/serverSecret";
import { randomToken, sha256Hex } from "../microApps/access";
import { activeMember, insertMate, isActiveMember, ownedMate } from "./index";
import { mateOf } from "./boardTools";
import { isLocked, requireAllowed } from "./locked";
import { nextRunAfter, type Schedule } from "./routines";

// A mate shared by link, as one Markdown file (src/lib/mate-file.ts). What is
// shared is the text its owner saw and could change, and nothing else: no
// sign-in, plugin, phone, chat, file, model or approval mode is ever in it.
//
//   GET /mate/<token>       the page, for anybody
//   GET /mate/<token>/add   behind the sign-in: makes the mate of it
//
// Its own picture, which no text holds, goes along when the text says
// "picture: own": copied for the link, and again for each mate made of it, so
// that none of them ends with another. Only an action can copy a file, so
// `publish` and `add` are actions around one mutation each.
//
// The text is a snapshot. Shared again it is replaced behind the same link,
// and a mate already made of it stays as it is. It is a stranger's text, so a
// mate made of it starts locked (locked.ts) and its routines paused, its
// lessons wait for the same Allow, and its job is never taken for its owner's
// words (schema mates.jobFromLink).

/** Live links of one person. */
const LINKS_MAX = 50;
/** Mates one person makes from links in a day, those removed since included. */
const ADDS_A_DAY = 20;
const DAY_MS = 24 * 60 * 60 * 1000;
/** Notes read for a file: the newest copy of each Mac is among the last few. */
const NOTES_READ = 20;

/** The file, or its refusal as one for the person. */
function fileFrom(text: string): MateFile {
  try {
    return readMateFile(text);
  } catch (error) {
    throw new ConvexError(error instanceof Error ? error.message : "The file could not be read.");
  }
}

/** A lesson as the Library will take it, or why it will not. */
function lessonFrom(lesson: MateFile["lessons"][number]) {
  try {
    return cleaned(lesson);
  } catch (error) {
    throw new ConvexError(`The lesson "${lesson.title}" cannot be shared. ${error instanceof ConvexError ? error.data : ""}`.trim());
  }
}

const linkOf = (ctx: QueryCtx | MutationCtx, mateId: Id<"mates">): Promise<Doc<"mateLinks"> | null> =>
  ctx.db.query("mateLinks").withIndex("by_mate", (q) => q.eq("mateId", mateId)).unique();

// ---- what a mate's file starts as ----

const SECRET_WORD = "password|passcode|passphrase|passwort|kennwort";
const STREET = "Street|St|Road|Rd|Avenue|Ave|Lane|Ln|Drive|Dr|Boulevard|Blvd|Court|Ct|Place|Pl|Square|Sq|Terrace|Way|Close|Crescent";

/**
 * Addresses, numbers and keys that got into a mate's words. Its owner sees
 * what stands there instead, and may write something else. No rule knows a
 * person's name or what is told of them: those its owner has to see.
 */
export function withoutPrivate(text: string): string {
  return text
    .replace(/[\w.+-]{1,64}@[\w-]{1,63}(?:\.[\w-]{1,63})+/g, "[email]")
    // "password: ...", to the end of the line; "the wifi password is x1"; "password x1"; and a short line that ends with one.
    .replace(new RegExp(`\\b(${SECRET_WORD})((?: [\\w'-]+){0,4}?\\s*[:=][ \\t]*)(?!\\[)\\S.*`, "gi"), "$1$2[removed]")
    .replace(new RegExp(`\\b(${SECRET_WORD}|pin|secret|token|api[ _-]?key)(\\s*[:=]\\s*|(?: [\\w'-]+){0,4}? is\\s+(?=\\S*\\d)|\\s+(?=\\S*\\d))(?!\\[)\\S+`, "gi"), "$1$2[removed]")
    .replace(new RegExp(`^(\\W*(?:[\\w'-]+ ){0,3}(?:${SECRET_WORD}) )(?!\\[)\\S+$`, "gim"), "$1[removed]")
    .replace(/\b((?:door|gate|alarm|entry|access|security|safe|lock|building) code(?:\s*[:=]\s*| is | ))[\w#*-]*\d[\w#*-]*/gi, "$1[removed]")
    .replace(/\b(?:sk|pk|rk|ghp|gho|ghs|ghu|github_pat|glpat|xox[a-z]|AKIA|AIza|eyJ)[\w-]{10,}(?:\.[\w-]+)*/g, "[key]")
    .replace(/(?<![\w-])(?=[\w-]{0,200}\d)(?=[\w-]{0,200}[A-Za-z])[\w-]{32,}/g, "[key]")
    .replace(/\b[A-Z]{2}\d{2}(?:[ -]?[A-Z0-9]{4}){2,7}(?:[ -]?[A-Z0-9]{1,3})?\b|\b[a-z]{2}\d{2}[a-z]{0,4}\d{10,26}\b/g, "[bank account]")
    .replace(/(?<![\w.+-])\d(?:[ -]?\d){12,18}(?![\w-])/g, "[card number]")
    .replace(/(?<![\w-])\d{3}-\d{2}-\d{4}(?![\w-])/g, "[social security number]")
    // With a country, as in America, with a zero in front but not a date, and seven numbers.
    .replace(/(?<![\w+])(?:\+\d[\d ()./-]{6,18}\d|\(?\d{3}\)?[ .-]?\d{3}[ .-]\d{4}|(?!\d{1,2}[./-]\d{1,2}[./-]\d{2,4}(?![./ -]?\d))\(?0\d{1,5}\)?(?:[ ./-]?\d){5,11}|\d{3}-\d{4})(?![\w-])/g, "[phone number]")
    .replace(new RegExp(`(?<![\\w.,:-])\\d{1,5}[A-Za-z]?,? (?:(?!Google )\\p{Lu}[\\p{L}'.-]* ){1,3}(?:${STREET})\\b\\.?`, "gu"), "[address]")
    .replace(/(?<![\w.,:-])\d{1,4}(?: ?(?:bis|ter|[a-z]))?,? (?:rue|avenue|boulevard|place|quai|chemin|impasse) (?:(?:de|du|des|la|le|les|d'|l') ?)*\p{Lu}[\p{L}'-]*(?: \p{Lu}[\p{L}'-]*){0,2}/giu, "[address]")
    .replace(/(?<![\p{L}-])(?:\p{Lu}[\p{L}-]*(?:straße|strasse|str\.|weg|platz|allee|gasse|straat|laan)|(?:\p{Lu}[\p{L}-]+ ){1,2}(?:Straße|Strasse|Str\.|Weg|Platz|Allee)) ?\d{1,4} ?[a-z]?(?![\p{L}\d])/gu, "[address]");
}

/** What its owner's Macs noted for it, a fact a line: the newest copy of each. */
async function notesOf(ctx: QueryCtx, mateId: Id<"mates">): Promise<string[]> {
  const rows = await ctx.db.query("mateMacItems").withIndex("by_mate_kind_seq", (q) => q.eq("mateId", mateId).eq("kind", "notes")).order("desc").take(NOTES_READ);
  const newest = rows.filter((row, i) => rows.findIndex((r) => r.deviceId === row.deviceId) === i);
  return newest
    .flatMap((row) => row.text.split("\n"))
    .map((line) => line.trim().replace(/^(?:[-*+]|\d+[.)])\s+/, ""))
    .filter((line) => line && !/^(?:#|-{3,}$|There are no notes any more\.$)/.test(line));
}

const whenOf = (s: Schedule): When =>
  s.kind === "interval" ? { every: "minutes", minutes: Math.round(s.minutes) } : { every: s.on ?? "day", at: `${String(s.hour).padStart(2, "0")}:${String(s.minute).padStart(2, "0")}` };

/** A name without what is private, and no longer than a file holds. */
const named = (text: string, max: number): string => {
  const name = withoutPrivate(text).replace(/\s+/g, " ").trim();
  return name.length > max ? name.slice(0, max).replace(/[\ud800-\udbff]$/, "").trim() : name;
};
/** An app's address as anybody may have it. One with a key in the rest of it is left out. */
function openAddress(address: string): string | null {
  const bare = address.replace(/[?#].*$/, "");
  return withoutPrivate(bare) === bare ? bare : null;
}
const openApps = (apps: MateFile["apps"]): MateFile["apps"] =>
  apps.flatMap(({ name, url }) => {
    const open = openAddress(url);
    return open ? [{ name: withoutPrivate(name), url: open }] : [];
  });

/**
 * The file of a mate as it is now, for its owner to read before it goes
 * anywhere. Lessons and apps belong to a person, not to one mate, so their
 * sections are only there when its owner writes them, or had them in its job.
 */
async function fileOf(ctx: QueryCtx, mate: Doc<"mates">): Promise<string> {
  const { job, knows, apps } = partsOfJob(mate.instructions);
  const routines = await ctx.db.query("mateRoutines").withIndex("by_mate", (q) => q.eq("mateId", mate._id)).collect();
  return writeMateFile({
    name: named(mate.name, NAME_MAX),
    description: named(mate.description ?? "", DESCRIPTION_MAX),
    face: shapeOf(mate),
    color: "", // a matter of its chat here, not of the mate
    voice: mate.voice ?? "",
    ...((await picturesOf(ctx, mate)) ? { picture: true } : {}),
    job: withoutPrivate(job),
    knows: [...new Set([...knows, ...(await notesOf(ctx, mate._id))].map(withoutPrivate))],
    routines: routines.map(({ title, prompt, schedule }) => ({ name: named(title, ROUTINE_NAME_MAX), when: whenOf(schedule), task: withoutPrivate(prompt) })),
    lessons: [],
    apps: openApps(apps),
  });
}

// ---- a copy its mate prepared ----

// Asked for in their chat ("make a copy to share, with the statistics lesson"),
// the mate writes the file. It waits here for its owner, who alone shares it.

const copyOf = (ctx: QueryCtx | MutationCtx, mateId: Id<"mates">): Promise<Doc<"mateCopies"> | null> =>
  ctx.db.query("mateCopies").withIndex("by_mate", (q) => q.eq("mateId", mateId)).unique();

/** Keeps this text for the Share dialog: read as a shared one is, and without what is private. Makes no link and changes none. */
async function keepCopy(ctx: MutationCtx, mateId: Id<"mates">, given: string): Promise<{ text: string; cut: boolean }> {
  const file = { ...fileFrom(given), color: "" };
  const text = writeMateFile({
    ...file,
    name: named(file.name, NAME_MAX),
    description: named(file.description, DESCRIPTION_MAX),
    job: withoutPrivate(file.job),
    knows: file.knows.map(withoutPrivate),
    routines: file.routines.map(({ name, when, task }) => ({ name: named(name, ROUTINE_NAME_MAX), when, task: withoutPrivate(task) })),
    lessons: file.lessons.map(({ title, description, body }) => ({ title: withoutPrivate(title), description: withoutPrivate(description), body: withoutPrivate(body) })),
    apps: openApps(file.apps),
  });
  // What stands there instead may be longer.
  for (const lesson of fileFrom(text).lessons) lessonFrom(lesson);
  const old = await copyOf(ctx, mateId), updatedAt = Date.now();
  if (old) await ctx.db.patch(old._id, { text, updatedAt });
  else await ctx.db.insert("mateCopies", { mateId, text, updatedAt });
  return { text, cut: text !== writeMateFile(file) };
}

/** share_copy_read: what the Share dialog would start with. */
export const readCopy = query({
  args: { secret: v.string(), mateId: v.id("mates") },
  returns: v.object({ text: v.string(), prepared: v.boolean() }),
  handler: async (ctx, { secret, mateId }) => {
    const mate = await mateOf(ctx, secret, mateId);
    const text = (await copyOf(ctx, mateId))?.text;
    return { text: text ?? (await linkOf(ctx, mateId))?.text ?? (await fileOf(ctx, mate)), prepared: text !== undefined };
  },
});

/** share_copy_write. `cut`: something private was taken out of it. */
export const writeCopy = mutation({
  args: { secret: v.string(), mateId: v.id("mates"), text: v.string() },
  returns: v.object({ cut: v.boolean() }),
  handler: async (ctx, { secret, mateId, text }) => {
    await mateOf(ctx, secret, mateId);
    return { cut: (await keepCopy(ctx, mateId, text)).cut };
  },
});

// ---- its owner's side ----

/** The same from its owner's Mac, where the mate runs. Gives the text as it is kept. */
export const prepare = mutation({
  args: { mateId: v.id("mates"), text: v.string() },
  returns: v.object({ text: v.string() }),
  handler: async (ctx, { mateId, text }) => {
    const owned = await ownedMate(ctx, mateId);
    if (!owned) throw new ConvexError("Not authorized");
    requireAllowed(owned.mate);
    return { text: (await keepCopy(ctx, mateId, text)).text };
  },
});

const avatar = v.union(v.null(), v.object({ avatarId: v.id("mateAvatars"), standing: v.string(), laptop: v.string(), phone: v.string() }));

/** What the Share dialog starts from: the copy the mate prepared (`prepared`) or the file as the mate is `now`, and what is out, if anything is. */
export const draft = query({
  args: { mateId: v.id("mates") },
  returns: v.union(v.null(), v.object({ text: v.string(), prepared: v.boolean(), now: v.string(), avatar, shared: v.union(v.null(), v.object({ token: v.string(), text: v.string() })) })),
  handler: async (ctx, { mateId }) => {
    const owned = await ownedMate(ctx, mateId);
    if (!owned) return null;
    const link = await linkOf(ctx, mateId);
    const copy = await copyOf(ctx, mateId), now = await fileOf(ctx, owned.mate);
    return { text: copy?.text ?? now, prepared: copy !== null, now, avatar: await avatarOf(ctx, owned.mate), shared: link && { token: link.token, text: link.text } };
  },
});

/** Shares exactly this text, and gives its link: the same one for as long as it is shared. */
export const publish = action({
  args: { mateId: v.id("mates"), text: v.string() },
  returns: v.object({ token: v.string() }),
  handler: async (ctx, { mateId, text }): Promise<{ token: string }> => {
    const from: Pictures | null = await ctx.runQuery(internal.mates.links.picturesToShare, { mateId, text });
    const pictures = from && (await copyPictures(ctx, from));
    try {
      return await ctx.runMutation(internal.mates.links.put, { mateId, text, ...(pictures ? { pictures } : {}) });
    } catch (error) {
      await ctx.runMutation(internal.mates.links.dropCopies, { pictures });
      throw error;
    }
  },
});

/** Its owner's mate and a text that can be shared, or the refusal. */
async function toShare(ctx: QueryCtx | MutationCtx, mateId: Id<"mates">, text: string) {
  const owned = await ownedMate(ctx, mateId);
  if (!owned) throw new ConvexError("Not authorized");
  const file = fileFrom(text);
  for (const lesson of file.lessons) lessonFrom(lesson);
  return { owned, file };
}

const picturesArg = v.object({ standing: v.id("_storage"), laptop: v.optional(v.id("_storage")), phone: v.optional(v.id("_storage")) });

export const picturesToShare = internalQuery({
  args: { mateId: v.id("mates"), text: v.string() },
  returns: v.union(v.null(), picturesArg),
  handler: async (ctx, { mateId, text }) => {
    const { owned, file } = await toShare(ctx, mateId, text);
    return file.picture ? await picturesOf(ctx, owned.mate) : null;
  },
});

/** Copies that were not put to use. */
export const dropCopies = internalMutation({
  args: { pictures: v.union(v.null(), picturesArg) },
  returns: v.null(),
  handler: async (ctx, { pictures }) => (await deletePictures(ctx, pictures), null),
});

export const put = internalMutation({
  args: { mateId: v.id("mates"), text: v.string(), pictures: v.optional(picturesArg) },
  returns: v.object({ token: v.string() }),
  handler: async (ctx, { mateId, text, pictures }) => {
    const { owned } = await toShare(ctx, mateId, text);
    // Shared, or left for another text: the prepared one has done its work.
    const copy = await copyOf(ctx, mateId);
    if (copy) await ctx.db.delete(copy._id);
    const link = await linkOf(ctx, mateId), updatedAt = Date.now();
    if (link) {
      await deletePictures(ctx, link.pictures);
      await ctx.db.patch(link._id, { text, pictures, updatedAt });
      return { token: link.token };
    }
    const userId = owned.user._id;
    const live = await ctx.db.query("mateLinks").withIndex("by_user", (q) => q.eq("userId", userId)).take(LINKS_MAX);
    if (live.length >= LINKS_MAX) throw new ConvexError(`You already share ${LINKS_MAX} mates. Stop sharing one of them first.`);
    const token = randomToken();
    await ctx.db.insert("mateLinks", { userId, mateId, token, text, ...(pictures ? { pictures } : {}), updatedAt });
    return { token };
  },
});

/** The link stops working at once. Shared again, the mate gets another. */
export const stop = mutation({
  args: { mateId: v.id("mates") },
  returns: v.null(),
  handler: async (ctx, { mateId }) => {
    if (!(await ownedMate(ctx, mateId))) throw new ConvexError("Not authorized");
    const link = await linkOf(ctx, mateId);
    if (link) await deleteMateLink(ctx, link);
    return null;
  },
});

const waitingOf = (ctx: QueryCtx | MutationCtx, mateId: Id<"mates">) => ctx.db.query("mateLinkLessons").withIndex("by_mate", (q) => q.eq("mateId", mateId)).unique();

/** All that somebody else wrote for this mate, for its owner to read before they allow it. */
export const toAllow = query({
  args: { mateId: v.id("mates") },
  returns: v.union(
    v.null(),
    v.object({
      job: v.string(),
      routines: v.array(v.object({ name: v.string(), when: v.string(), task: v.string() })),
      lessons: v.array(v.object({ title: v.string(), description: v.string(), body: v.string() })),
    }),
  ),
  handler: async (ctx, { mateId }) => {
    const owned = await ownedMate(ctx, mateId);
    if (!owned) return null;
    const routines = await ctx.db.query("mateRoutines").withIndex("by_mate", (q) => q.eq("mateId", mateId)).collect();
    return {
      job: owned.mate.instructions,
      routines: routines.map(({ title, prompt, schedule }) => ({ name: title, when: sayWhen(whenOf(schedule)), task: prompt })),
      lessons: ((await waitingOf(ctx, mateId))?.lessons ?? []).map(({ title, description, body }) => ({ title, description, body })),
    };
  },
});

/**
 * From here on it may use its owner's computer, sign-ins and the rest, as any
 * other mate, and its lessons are in their Library: as many as there is room
 * for. Only its owner's own sign-in does this: no tool of a mate reaches it.
 */
export const allow = mutation({
  args: { mateId: v.id("mates") },
  returns: v.object({ lessonsLeftOut: v.number() }),
  handler: async (ctx, { mateId }) => {
    const owned = await ownedMate(ctx, mateId);
    if (!owned) throw new ConvexError("Not authorized");
    if (!isLocked(owned.mate)) return { lessonsLeftOut: 0 };
    await ctx.db.patch(mateId, { allowedAt: Date.now() });
    const waiting = await waitingOf(ctx, mateId);
    if (!waiting) return { lessonsLeftOut: 0 };
    await ctx.db.delete(waiting._id);
    return { lessonsLeftOut: await addLessons(ctx, owned.user._id, waiting.lessons) };
  },
});

// ---- the other side of a link ----

/** The link as long as it stands. Not: made up, stopped, or of somebody who can no longer stop it. */
async function liveLink(ctx: QueryCtx | MutationCtx, token: string): Promise<Doc<"mateLinks"> | null> {
  const link = await ctx.db.query("mateLinks").withIndex("by_token", (q) => q.eq("token", token)).unique();
  const mate = link && (await ctx.db.get(link.mateId));
  if (!link || !mate || !(await ctx.db.get(link.userId))?.clerkId) return null;
  return (await isActiveMember(ctx, mate.organizationId, link.userId)) ? link : null;
}

/** The mark of all a link shows: its text, and its pictures by what is in them, so that the same ones shared again change nothing. */
async function seenOf(ctx: QueryCtx | MutationCtx, { text, pictures }: Doc<"mateLinks">): Promise<string> {
  const states = (["standing", "laptop", "phone"] as const).flatMap((state) => (pictures?.[state] ? [{ state, id: pictures[state] }] : []));
  return await markOf(text, await Promise.all(states.map(async ({ state, id }) => `${state} ${(await ctx.db.system.get(id))?.sha256 ?? ""}`)));
}

/** What is behind a link, for the web app's server: the text, the address of the mate's own picture if it goes along, and the mark of both. */
export const read = query({
  args: { secret: v.string(), token: v.string() },
  returns: v.union(v.null(), v.object({ text: v.string(), picture: v.union(v.string(), v.null()), seen: v.string() })),
  handler: async (ctx, { secret, token }) => {
    requireServerSecret(secret);
    const link = await liveLink(ctx, token);
    return link && { text: link.text, picture: link.pictures ? await ctx.storage.getUrl(link.pictures.standing) : null, seen: await seenOf(ctx, link) };
  },
});

function scheduleOf(when: When, timezone: string): Schedule {
  if (when.every === "minutes") return { kind: "interval", minutes: when.minutes };
  const [hour, minute] = when.at.split(":").map(Number);
  return { kind: "daily", hour, minute, timezone, ...(when.every === "day" ? {} : { on: when.every }) };
}

function zoneOf(timezone: string | undefined): string {
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone: timezone ?? "UTC" }).resolvedOptions().timeZone;
  } catch {
    return "UTC";
  }
}

/** Counts one more, or refuses. Kept apart from the mates, so that removing one gives no room for another. */
async function countAdd(ctx: MutationCtx, userId: Id<"users">): Promise<void> {
  const since = Date.now() - DAY_MS;
  const adds = await ctx.db.query("mateLinkAdds").withIndex("by_user_at", (q) => q.eq("userId", userId)).collect();
  for (const old of adds) if (old.at <= since) await ctx.db.delete(old._id);
  if (adds.filter(({ at }) => at > since).length >= ADDS_A_DAY) throw new ConvexError(`You added ${ADDS_A_DAY} mates from links today. Add this one tomorrow.`);
  await ctx.db.insert("mateLinkAdds", { userId, at: Date.now() });
}

const addArgs = {
  token: v.string(),
  seen: v.string(),
  organizationId: v.id("organizations"),
  timezone: v.optional(v.string()),
  locale: v.optional(v.string()),
  acceptLanguage: v.optional(v.string()),
};

/** Makes the person a mate of a link, or finds the one they made of it before. `seen` is the mark of what they looked at (`read`): of another they are asked to look again. */
export const add = action({
  args: addArgs,
  returns: v.id("mates"),
  handler: async (ctx, args): Promise<Id<"mates">> => {
    const { have, pictures: from }: { have: Id<"mates"> | null; pictures: Pictures | null } = await ctx.runQuery(internal.mates.links.toAdd, { token: args.token, seen: args.seen, organizationId: args.organizationId });
    if (have) return have;
    const pictures = from && (await copyPictures(ctx, from));
    try {
      return await ctx.runMutation(internal.mates.links.make, { ...args, ...(pictures ? { pictures } : {}) });
    } catch (error) {
      await ctx.runMutation(internal.mates.links.dropCopies, { pictures });
      throw error;
    }
  },
});

/** Who adds which link, and the mate they made of it before; or the refusal. */
async function adding(ctx: QueryCtx | MutationCtx, { token, seen, organizationId }: { token: string; seen: string; organizationId: Id<"organizations"> }) {
  const user = await activeMember(ctx, organizationId);
  if (!user) throw new ConvexError("Not authorized");
  const link = await liveLink(ctx, token);
  if (!link) throw new ConvexError("This mate is no longer shared.");
  const mine = await ctx.db.query("mates").withIndex("by_org_owner", (q) => q.eq("organizationId", organizationId).eq("ownerId", user._id)).collect();
  const have = mine.find((mate) => mate.fromLink === link._id)?._id ?? null;
  if (!have && seen !== (await seenOf(ctx, link))) throw new ConvexError({ code: "mate_changed", message: "This mate was changed. Look at it again." });
  return { user, link, have };
}

export const toAdd = internalQuery({
  args: { token: v.string(), seen: v.string(), organizationId: v.id("organizations") },
  returns: v.object({ have: v.union(v.null(), v.id("mates")), pictures: v.union(v.null(), picturesArg) }),
  handler: async (ctx, args) => {
    const { link, have } = await adding(ctx, args);
    return { have, pictures: link.pictures ?? null };
  },
});

export const make = internalMutation({
  args: { ...addArgs, pictures: v.optional(picturesArg) },
  returns: v.id("mates"),
  handler: async (ctx, { token, seen, organizationId, timezone: zone, pictures, ...browser }) => {
    const { user, link, have } = await adding(ctx, { token, seen, organizationId });
    if (have) {
      // Pressed twice at once.
      await deletePictures(ctx, pictures);
      return have;
    }
    await countAdd(ctx, user._id);

    const file = fileFrom(link.text), timezone = zoneOf(zone), now = Date.now();
    const color = AGENT_COLORS.find((c) => c === file.color), voice = VOICES.find((known) => known.id === file.voice)?.id;
    const mateId = await insertMate(
      ctx,
      organizationId,
      user._id,
      // An animal or a colour that is not one here is left to chance, as for any new mate.
      { name: file.name, instructions: jobOf(file), shape: mascotCharacter(file.face) ?? undefined, color, voice, timezone, ...browser },
      { fromLink: link._id, jobFromLink: true, ...(pictures ? { avatarId: await avatarFrom(ctx, pictures, organizationId, user._id) } : {}), ...(file.description ? { description: file.description } : {}) },
    );
    for (const { name, when, task } of file.routines) {
      const schedule = scheduleOf(when, timezone);
      await ctx.db.insert("mateRoutines", { mateId, organizationId, title: name, prompt: task, schedule, status: "paused", fromLink: true, nextRunAt: nextRunAfter(schedule, now) });
    }
    // Each with a key of the link and the lesson: added again it is the one they have, with what they changed in it.
    const lessons = await Promise.all(file.lessons.map(async (lesson) => ({ key: await sha256Hex(JSON.stringify([link._id, lesson.title, lesson.description, lesson.body])), ...lessonFrom(lesson) })));
    if (lessons.length) await ctx.db.insert("mateLinkLessons", { mateId, lessons });
    return mateId;
  },
});

/** What a person shared goes with their account. At most LINKS_MAX and ADDS_A_DAY of them, so at once. */
export async function dropMateLinksOf(ctx: MutationCtx, userId: Id<"users">): Promise<void> {
  const links = await ctx.db.query("mateLinks").withIndex("by_user", (q) => q.eq("userId", userId)).collect();
  const adds = await ctx.db.query("mateLinkAdds").withIndex("by_user_at", (q) => q.eq("userId", userId)).collect();
  for (const link of links) await deleteMateLink(ctx, link);
  for (const { _id } of adds) await ctx.db.delete(_id);
}
