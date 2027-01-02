import { ConvexError, v } from "convex/values";
import { mutation, query, type QueryCtx } from "../_generated/server";
import type { Doc } from "../_generated/dataModel";
import { STEPS_MAX } from "../../src/lib/lesson-steps";
import { LESSONS_MAX, line, ownLesson, saveLesson } from "../lessons/lessons";
import { mateOf } from "./boardTools";

// A mate's side of its owner's lessons (lessons/lessons.ts): what its lesson
// tools in Flue call, the same three a mate on a Mac has (the Mac app's
// electron/lesson-tools.cjs). It writes and reads them, and never starts one
// or makes a link to one. A refusal is a ConvexError with a sentence the
// mate reads.

/** Words that stay words in the lesson, and make no step, heading or block of code of their own. */
const calm = (text: string): string => line(text).replace(/^(?=[#>*+-]|`{3}|~{3}|\d+[.)])/, "\\").replace(/^\\(\d+)([.)])/, "$1\\$2");

/** The steps as the text of a lesson. */
export function bodyOf(about: string, steps: { do: string; notes: string }[]): string {
  const written = steps.map((step, i) => `${i + 1}. ${calm(step.do)}${line(step.notes) ? `\n\n   ${calm(step.notes)}` : ""}`);
  return [...(line(about) ? [`${calm(about)}\n`] : []), ...written].join("\n");
}

async function lessonOf(ctx: Pick<QueryCtx, "db">, mate: Doc<"mates">, key: string): Promise<Doc<"lessons">> {
  const lesson = await ownLesson(ctx, mate.ownerId, key);
  if (!lesson) throw new ConvexError("There is no such lesson. Its id is what lesson_list calls lesson.");
  return lesson;
}

/** What a mate sees of any lesson. That it is shared, never its link. */
const shown = ({ key, title, description, token }: Doc<"lessons">) => ({ lesson: key, title, ...(description ? { description } : {}), ...(token ? { shared: true as const } : {}) });

const who = { secret: v.string(), mateId: v.id("mates") };

/** lesson_list: the latest first. */
export const list = query({
  args: who,
  handler: async (ctx, { secret, mateId }) => {
    const mate = await mateOf(ctx, secret, mateId);
    const lessons = await ctx.db.query("lessons").withIndex("by_user_key", (q) => q.eq("userId", mate.ownerId)).take(LESSONS_MAX);
    return lessons.sort((a, b) => b.updatedAt - a.updatedAt).map(shown);
  },
});

/** lesson_read: one with its text, in Markdown. */
export const read = query({
  args: { ...who, lesson: v.string() },
  handler: async (ctx, { secret, mateId, lesson: key }) => {
    const lesson = await lessonOf(ctx, await mateOf(ctx, secret, mateId), key);
    return { ...shown(lesson), body: lesson.body };
  },
});

/** lesson_write: a new one, or with `lesson` all of one that is there. Never of one shared by link: others open it, and only its owner speaks to them. */
export const write = mutation({
  args: {
    ...who,
    title: v.string(),
    description: v.optional(v.string()),
    about: v.optional(v.string()),
    steps: v.array(v.object({ do: v.string(), notes: v.string() })),
    lesson: v.optional(v.string()),
  },
  handler: async (ctx, { secret, mateId, title, description = "", about = "", steps, lesson }): Promise<{ lesson: string; title: string; steps: number }> => {
    const mate = await mateOf(ctx, secret, mateId);
    if (!steps.length) throw new ConvexError("A lesson has at least one step.");
    if (steps.length > STEPS_MAX) throw new ConvexError(`A lesson has at most ${STEPS_MAX} steps. This one has ${steps.length}.`);
    if (steps.some((step) => !line(step.do))) throw new ConvexError("Each step says what to do.");
    // Only ever one that is there: a mate does not choose the id of a new one.
    const old = lesson === undefined ? null : await lessonOf(ctx, mate, lesson);
    if (old?.token) throw new ConvexError("This lesson is shared by link, so you cannot change it. Your owner can change it themselves in the Library, or you write it as a new one.");
    const key = old?.key ?? crypto.randomUUID();
    await saveLesson(ctx, mate.ownerId, key, { title, description, body: bodyOf(about, steps), base: old?.updatedAt ?? null });
    return { lesson: key, title: line(title), steps: steps.length };
  },
});
