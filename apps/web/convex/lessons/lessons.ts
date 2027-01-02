import { ConvexError, v } from "convex/values";
import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { internalMutation, mutation, query, type MutationCtx, type QueryCtx } from "../_generated/server";
import { stepsRefusal } from "../../src/lib/lesson-steps";
import { withoutUnseen } from "../../src/lib/mate-file";
import { authenticatedUser } from "../lib/auth";

// A person's lessons: a title, a description and Markdown whose numbered lines
// are the steps, which Wingmate teaches in the Mac app (its
// electron/lessons.cjs reads them). They are personal: an organization gives
// nobody a look at another's. A link opens one to anybody (shared.ts).

/** As long as the Mac app lets them be. */
export const TITLE_MAX = 120;
export const DESCRIPTION_MAX = 300;
export const BODY_MAX = 20_000;
/** Lessons one person has. With all of them at their longest, `list` still reads less than Convex lets a query read (16 MiB). */
export const LESSONS_MAX = 200;
const KEY = /^[A-Za-z0-9-]{8,64}$/;
const DROP_BATCH = 50;

export const lessonText = { title: v.string(), description: v.string(), body: v.string() };

/** What a lesson was made from: its `updatedAt`, or null when there must be none yet. Without it, whatever is there is replaced. */
export const lessonBase = { base: v.optional(v.union(v.number(), v.null())) };

/** In one line, without control characters. */
export const line = (text: string) => withoutUnseen(text).replace(/[\s\p{Cc}]+/gu, " ").trim();
const lines = (text: string) => withoutUnseen(text).replace(/\r\n?/g, "\n").replace(/(?![\n\t])\p{Cc}/gu, "").trim();

/** A lesson as it is kept, or why it cannot be. */
export function cleaned(lesson: { title: string; description: string; body: string }) {
  const title = line(lesson.title), description = line(lesson.description), body = lines(lesson.body);
  if (!title) throw new ConvexError("The title is empty.");
  if (title.length > TITLE_MAX) throw new ConvexError(`The title is longer than ${TITLE_MAX} characters.`);
  if (description.length > DESCRIPTION_MAX) throw new ConvexError(`The description is longer than ${DESCRIPTION_MAX} characters.`);
  if (!body) throw new ConvexError("The lesson is empty.");
  if (body.length > BODY_MAX) throw new ConvexError(`The lesson is longer than ${BODY_MAX.toLocaleString("en-US")} characters.`);
  const refusal = stepsRefusal(body);
  if (refusal) throw new ConvexError(refusal);
  return { title, description, body };
}

export const ownLesson = (ctx: Pick<QueryCtx, "db">, userId: Id<"users">, key: string): Promise<Doc<"lessons"> | null> =>
  ctx.db.query("lessons").withIndex("by_user_key", (q) => q.eq("userId", userId).eq("key", key)).unique();

/** Writes a person's lesson, new or not. A link it has stays, and shows the new text. */
export async function saveLesson(
  ctx: MutationCtx,
  userId: Id<"users">,
  key: string,
  { base, ...lesson }: { title: string; description: string; body: string; base?: number | null },
  token?: string,
) {
  if (!KEY.test(key)) throw new ConvexError("That is not the id of a lesson.");
  const old = await ownLesson(ctx, userId, key);
  if (base !== undefined && base !== (old?.updatedAt ?? null)) throw new ConvexError({ code: "lesson_changed", message: "This lesson was changed somewhere else." });
  // Never the same twice, or `base` would not tell two texts apart.
  const row = { ...cleaned(lesson), ...(token ? { token } : {}), updatedAt: Math.max(Date.now(), (old?.updatedAt ?? 0) + 1) };
  if (old) await ctx.db.patch(old._id, row);
  else {
    const others = await ctx.db.query("lessons").withIndex("by_user_key", (q) => q.eq("userId", userId)).take(LESSONS_MAX);
    if (others.length >= LESSONS_MAX) throw new ConvexError(`You already have ${LESSONS_MAX} lessons. Delete one of them first.`);
    await ctx.db.insert("lessons", { userId, key, ...row });
  }
  return { updatedAt: row.updatedAt };
}

/** Adds as many of these as there is room for, leaving alone those the person has, and says how many were left out. Their lessons are read once: fifty new ones at a time are more than a mutation could read them for. */
export async function addLessons(ctx: MutationCtx, userId: Id<"users">, added: { key: string; title: string; description: string; body: string }[]): Promise<number> {
  const have = new Set((await ctx.db.query("lessons").withIndex("by_user_key", (q) => q.eq("userId", userId)).take(LESSONS_MAX)).map(({ key }) => key));
  let left = 0;
  for (const { key, ...lesson } of added) {
    if (have.has(key)) continue;
    if (have.size >= LESSONS_MAX) {
      left++;
      continue;
    }
    await ctx.db.insert("lessons", { userId, key, ...cleaned(lesson), updatedAt: Date.now() });
    have.add(key);
  }
  return left;
}

const listed = { key: v.string(), title: v.string(), description: v.string(), token: v.union(v.string(), v.null()), updatedAt: v.number() };

/** The signed-in person's lessons, the latest first, without their texts: `get` has those. */
export const list = query({
  args: {},
  returns: v.array(v.object(listed)),
  handler: async (ctx) => {
    const user = await authenticatedUser(ctx);
    const lessons = await ctx.db.query("lessons").withIndex("by_user_key", (q) => q.eq("userId", user._id)).take(LESSONS_MAX);
    return lessons
      .map(({ key, title, description, token, updatedAt }) => ({ key, title, description, token: token ?? null, updatedAt }))
      .sort((a, b) => b.updatedAt - a.updatedAt);
  },
});

/** One of them with its text, or null when there is none. */
export const get = query({
  args: { key: v.string() },
  returns: v.union(v.null(), v.object({ ...listed, body: v.string() })),
  handler: async (ctx, { key }) => {
    const lesson = await ownLesson(ctx, (await authenticatedUser(ctx))._id, key);
    if (!lesson) return null;
    const { title, description, body, token, updatedAt } = lesson;
    return { key, title, description, body, token: token ?? null, updatedAt };
  },
});

export const save = mutation({
  args: { key: v.string(), ...lessonText, ...lessonBase },
  returns: v.object({ updatedAt: v.number() }),
  handler: async (ctx, { key, ...lesson }) => await saveLesson(ctx, (await authenticatedUser(ctx))._id, key, lesson),
});

/** Its link goes with it. */
export const remove = mutation({
  args: { key: v.string() },
  returns: v.null(),
  handler: async (ctx, { key }) => {
    const lesson = await ownLesson(ctx, (await authenticatedUser(ctx))._id, key);
    if (lesson) await ctx.db.delete(lesson._id);
    return null;
  },
});

/** They go with their owner's account, a batch at a time: the texts can be long. */
export async function dropLessonsOf(ctx: MutationCtx, userId: Id<"users">): Promise<void> {
  const lessons = await ctx.db.query("lessons").withIndex("by_user_key", (q) => q.eq("userId", userId)).take(DROP_BATCH);
  for (const { _id } of lessons) await ctx.db.delete(_id);
  if (lessons.length === DROP_BATCH) await ctx.scheduler.runAfter(0, internal.lessons.lessons.dropRest, { userId });
}
export const dropRest = internalMutation({
  args: { userId: v.id("users") },
  returns: v.null(),
  handler: async (ctx, { userId }) => {
    await dropLessonsOf(ctx, userId);
    return null;
  },
});
