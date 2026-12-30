import { ConvexError } from "convex/values";
import type { Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { AccessDeniedError } from "./accessControl";

// Uploads. A storage id is a bearer handle to a file: whoever can name one
// on a record can later read it (download) or destroy it (remove). So a
// record may only take a file its caller uploaded, recorded as theirs right
// after the upload (core/storage `storeFileMetadata`, which the upload
// flows call with the id the upload returned), and only while the upload is
// fresh: the first record of a storage id is the uploader's, and a stranger
// who learns an id later is too late to be first.

/** How long after an upload its uploader may still attach it to a record. */
export const UPLOAD_CLAIM_WINDOW_MS = 60 * 60 * 1000;

/** Whether the signed-in person is who uploaded a stored file (its first upload record is theirs). */
export async function isOwnUpload(ctx: QueryCtx | MutationCtx, storageId: Id<"_storage">): Promise<boolean> {
  const identity = await ctx.auth.getUserIdentity();
  if (!identity) return false;
  const first = await ctx.db
    .query("storage")
    .withIndex("by_storage_id", (q) => q.eq("storageId", storageId))
    .first();
  return first?.ownerId === identity.subject;
}

/**
 * Refuses a storage id the signed-in person did not just upload: it must
 * exist, be at most UPLOAD_CLAIM_WINDOW_MS old, and its first upload
 * record must be theirs.
 */
export async function requireOwnFreshUpload(
  ctx: QueryCtx | MutationCtx,
  storageId: Id<"_storage">,
): Promise<void> {
  const identity = await ctx.auth.getUserIdentity();
  if (!identity) throw new AccessDeniedError("not_authenticated");
  const file = await ctx.db.system.get(storageId);
  if (!file) throw new ConvexError("File not found");
  if (Date.now() - file._creationTime > UPLOAD_CLAIM_WINDOW_MS) {
    throw new ConvexError("This upload has expired. Upload the file again.");
  }
  if (!(await isOwnUpload(ctx, storageId))) {
    throw new ConvexError("Only a file you uploaded can be attached.");
  }
}
