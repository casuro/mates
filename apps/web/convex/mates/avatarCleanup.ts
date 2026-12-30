import { internalMutation } from "../_generated/server";
import { internal } from "../_generated/api";
import { deleteAvatar } from "../lib/mateAvatar";

// Avatars somebody began and no mate wears (mateAvatars without usedAt):
// kept a day after their last change, so a person can come back to them,
// then deleted with their pictures.

export const UNUSED_FOR_MS = 24 * 60 * 60 * 1000;
/** Each row holds up to a dozen files, so fewer at once than other sweeps. */
export const SWEEP_BATCH = 25;

/** A batch at a time (crons.ts, hourly). */
export const sweep = internalMutation({
  args: {},
  handler: async (ctx): Promise<void> => {
    const cutoff = Date.now() - UNUSED_FOR_MS;
    const rows = await ctx.db
      .query("mateAvatars")
      .withIndex("by_used", (q) => q.eq("usedAt", undefined).lt("updatedAt", cutoff))
      .take(SWEEP_BATCH);
    for (const row of rows) await deleteAvatar(ctx, row);
    if (rows.length === SWEEP_BATCH) await ctx.scheduler.runAfter(0, internal.mates.avatarCleanup.sweep, {});
  },
});
