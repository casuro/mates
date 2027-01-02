import { v } from "convex/values";
import { mutation, query } from "../_generated/server";
import { authenticatedUser } from "../lib/auth";
import { requireServerSecret } from "../lib/serverSecret";
import { randomToken } from "../microApps/access";
import { lessonBase, lessonText, ownLesson, saveLesson } from "./lessons";

// Lessons (lessons.ts) shared by link. Whoever has the link reads the lesson,
// signed in or not:
//
//   GET /lesson/<token>       the page
//   GET /api/lesson/<token>   the same for the Mac app, as JSON
//
// Both ask `read` with the server's secret, so Convex itself answers nobody
// else. What a lesson says is a stranger's text: shown as plain text only.

/** Saves the lesson and gives its link, the same one for as long as it is shared. */
export const share = mutation({
  args: { key: v.string(), ...lessonText, ...lessonBase },
  returns: v.object({ token: v.string(), updatedAt: v.number() }),
  handler: async (ctx, { key, ...lesson }) => {
    const user = await authenticatedUser(ctx);
    // Whoever has it can read the lesson, so it is never logged.
    const token = (await ownLesson(ctx, user._id, key))?.token ?? randomToken();
    return { token, ...(await saveLesson(ctx, user._id, key, lesson, token)) };
  },
});

/** The link stops working at once; the lesson stays its owner's. Shared again, it gets another. */
export const stop = mutation({
  args: { key: v.string() },
  returns: v.null(),
  handler: async (ctx, { key }) => {
    const lesson = await ownLesson(ctx, (await authenticatedUser(ctx))._id, key);
    if (lesson?.token) await ctx.db.patch(lesson._id, { token: undefined });
    return null;
  },
});

/** The lesson behind a link, for the web app's server. Null: made up, no longer shared, or its owner can no longer sign in to stop it. */
export const read = query({
  args: { secret: v.string(), token: v.string() },
  returns: v.union(v.null(), v.object(lessonText)),
  handler: async (ctx, { secret, token }) => {
    requireServerSecret(secret);
    const lesson = await ctx.db.query("lessons").withIndex("by_token", (q) => q.eq("token", token)).unique();
    if (!lesson || !(await ctx.db.get(lesson.userId))?.clerkId) return null;
    return { title: lesson.title, description: lesson.description, body: lesson.body };
  },
});
