import { v } from "convex/values";
import { mutation, type MutationCtx } from "../../_generated/server";
import { ConvexError } from "convex/values";
import type { Id } from "../../_generated/dataModel";
import { UPLOAD_CLAIM_WINDOW_MS } from "../../lib/hiringAccess";

export const generateUploadUrl = mutation({
  args: {
    fileName: v.string(),
    fileType: v.string(),
  },
  handler: async (ctx) => {
    const userId = await ctx.auth.getUserIdentity();
    if (!userId) {
      throw new ConvexError("Unauthorized");
    }

    // Generate the upload URL
    const uploadUrl = await ctx.storage.generateUploadUrl();

    return { uploadUrl };
  },
});

/**
 * A file's URL, for whoever may see the file: the person who uploaded it
 * (their `storage` row, written by storeFileMetadata). A storage id alone
 * opens nothing.
 */
export const getStorageUrl = mutation({
  args: {
    storageId: v.id("_storage"),
  },
  handler: async (ctx, { storageId }) => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) {
      throw new ConvexError("Unauthorized");
    }

    const upload = await uploadRecord(ctx, storageId);
    if (!upload || upload.ownerId !== identity.subject) {
      throw new ConvexError("Not authorized for this file");
    }

    const url = await ctx.storage.getUrl(storageId);
    if (!url) {
      throw new ConvexError("File not found in storage");
    }

    return url;
  },
});

async function uploadRecord(ctx: MutationCtx, storageId: Id<"_storage">) {
  return await ctx.db
    .query("storage")
    .withIndex("by_storage_id", (q) => q.eq("storageId", storageId))
    .first();
}

export const storeFileMetadata = mutation({
  args: {
    storageId: v.id("_storage"),
    fileName: v.string(),
    fileType: v.string(),
  },
  handler: async (ctx, args) => {
    const userId = await ctx.auth.getUserIdentity();
    if (!userId) {
      throw new ConvexError("Unauthorized");
    }

    // The row is what makes a file someone's (getStorageUrl, deleteFile),
    // so only a fresh upload nobody has recorded yet can be recorded.
    const existing = await uploadRecord(ctx, args.storageId);
    if (existing) {
      if (existing.ownerId !== userId.subject) throw new ConvexError("Not authorized for this file");
      return args.storageId;
    }
    const file = await ctx.db.system.get(args.storageId);
    if (!file) throw new ConvexError("File not found in storage");
    if (Date.now() - file._creationTime > UPLOAD_CLAIM_WINDOW_MS) throw new ConvexError("Not authorized for this file");

    const organizationId = (userId.organization_id ?? undefined) as
      | string
      | undefined;

    // Store the file metadata
    await ctx.db.insert("storage", {
      storageId: args.storageId,
      ownerId: userId.subject,
      organizationId,
      fileName: args.fileName,
      fileType: args.fileType,
    });

    return args.storageId;
  },
});

export const deleteFile = mutation({
  args: {
    storageId: v.id("_storage"),
  },
  handler: async (ctx, args) => {
    const userId = await ctx.auth.getUserIdentity();
    if (!userId) {
      throw new ConvexError("Unauthorized");
    }

    // Find the storage metadata to verify ownership
    const storageMetadata = await ctx.db
      .query("storage")
      .filter((q) => q.eq(q.field("storageId"), args.storageId))
      .first();

    if (!storageMetadata) {
      throw new ConvexError("File metadata not found");
    }

    // Check if user owns the file
    if (storageMetadata.ownerId !== userId.subject) {
      throw new ConvexError("Unauthorized - not file owner");
    }

    // Delete the file from storage
    try {
      await ctx.storage.delete(args.storageId);
    } catch (error) {
      console.warn("Failed to delete file from storage:", error);
      // Continue to delete metadata even if storage deletion fails
    }

    // Delete storage metadata
    await ctx.db.delete(storageMetadata._id);

    return { success: true };
  },
});
