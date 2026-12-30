import { v } from "convex/values";
import { mutation, query } from "../_generated/server";
import { requireServerSecret } from "../lib/serverSecret";

// Backups of the Chrome profiles on a person's desktop (schema: mateProfiles),
// so a desktop that is gone - killed, expired, or replaced by a new template -
// comes back with its mates still signed in. The Flue host takes them when a
// view's Chrome stops and before the desktop pauses, and restores one before
// a view's Chrome starts on a desktop that lacks it
// (apps/agents/flue src/sandboxes/browser.ts, snapshotProfile and restoreProfile).
// The archive goes from the sandbox straight to file storage and back; only
// its id, hash and size pass through here.

/** A one-time URL the sandbox uploads an archive to. */
export const uploadUrl = mutation({
  args: { secret: v.string() },
  handler: async (ctx, { secret }) => {
    requireServerSecret(secret);
    return await ctx.storage.generateUploadUrl();
  },
});

/**
 * The newest backup of one view: one row per workspace key and display, the
 * archive it replaces deleted from storage.
 */
export const record = mutation({
  args: {
    secret: v.string(),
    workspaceKey: v.string(),
    display: v.number(),
    storageId: v.id("_storage"),
    hash: v.string(),
    bytes: v.number(),
    chromeMajor: v.string(),
  },
  handler: async (ctx, { secret, ...row }) => {
    requireServerSecret(secret);
    const existing = await ctx.db
      .query("mateProfiles")
      .withIndex("by_workspace_display", (q) => q.eq("workspaceKey", row.workspaceKey).eq("display", row.display))
      .first();
    const fields = { ...row, at: Date.now() };
    if (!existing) return await ctx.db.insert("mateProfiles", fields);
    const replaced = existing.storageId;
    await ctx.db.patch(existing._id, fields);
    if (replaced !== row.storageId) await ctx.storage.delete(replaced);
    return existing._id;
  },
});

/** One view's backup with a download URL, or null when none was taken. */
export const get = query({
  args: { secret: v.string(), workspaceKey: v.string(), display: v.number() },
  handler: async (ctx, { secret, workspaceKey, display }) => {
    requireServerSecret(secret);
    const row = await ctx.db
      .query("mateProfiles")
      .withIndex("by_workspace_display", (q) => q.eq("workspaceKey", workspaceKey).eq("display", display))
      .first();
    if (!row) return null;
    const url = await ctx.storage.getUrl(row.storageId);
    if (!url) return null;
    return { hash: row.hash, bytes: row.bytes, chromeMajor: row.chromeMajor, at: row.at, url };
  },
});
