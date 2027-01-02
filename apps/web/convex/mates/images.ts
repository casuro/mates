import { v } from "convex/values";
import { internalMutation, mutation, query, type MutationCtx } from "../_generated/server";
import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { requireServerSecret } from "../lib/serverSecret";
import { ownedMate } from "./index";
import { pictureModelLabel } from "../lib/ai/imageModel";
import { requireAllowed } from "./locked";

// The pictures a mate made with generate_image (schema: mateImages; the
// tool is apps/agents/flue src/image-tools.ts). The
// Flue host uploads the bytes straight to file storage and records the
// row here; the reply shows the picture from storage's own address, which
// nobody can guess and which stops working when the row is swept with its
// mate.
//
// Nothing stays in storage without a row. A picture a model drew in its
// own reply is uploaded before its mate is known: it is staged
// (stagedMateImages) until `save` names the mate, and a staged picture
// nobody claims within the hour is deleted (sweepStaged, hourly).

/** What a kept picture may be, and how large (the host checks the same: src/image-tools.ts). */
export const PICTURE_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"];
export const MAX_PICTURE_BYTES = 20 * 1024 * 1024;

async function mateOf(ctx: MutationCtx, mateId: string) {
  const id = ctx.db.normalizeId("mates", mateId);
  const mate = id ? await ctx.db.get(id) : null;
  if (!mate) throw new Error("No such mate");
  requireAllowed(mate);
  return mate;
}

/**
 * The address of an uploaded picture, once the file is seen to be one: a
 * picture type, of a size that is kept. Anything else is deleted from
 * storage and refused, so the host's secret cannot park other files at an
 * address the chat links to.
 */
async function addressOf(ctx: MutationCtx, storageId: Id<"_storage">): Promise<string> {
  const file = await ctx.db.system.get(storageId);
  const url = file ? await ctx.storage.getUrl(storageId) : null;
  if (!file || !url) throw new Error("The picture is not in storage");
  if (!PICTURE_TYPES.includes(file.contentType ?? "") || file.size > MAX_PICTURE_BYTES) {
    await ctx.storage.delete(storageId);
    throw new Error("Not a picture that can be kept");
  }
  return url;
}

async function unstage(ctx: MutationCtx, storageId: Id<"_storage">) {
  const staged = await ctx.db
    .query("stagedMateImages")
    .withIndex("by_storage", (q) => q.eq("storageId", storageId))
    .first();
  if (staged) await ctx.db.delete(staged._id);
}

/**
 * A one-time URL the Flue host uploads one picture to. A picture a model
 * drew in its own reply (apps/agents/flue src/drawn-images.ts) is uploaded
 * before the host knows whose reply it is, so the mate is optional here:
 * `stage` holds it and `save` names the mate afterwards.
 */
export const uploadUrl = mutation({
  args: { secret: v.string(), mateId: v.optional(v.string()) },
  handler: async (ctx, { secret, mateId }) => {
    requireServerSecret(secret);
    if (mateId !== undefined) await mateOf(ctx, mateId);
    return await ctx.storage.generateUploadUrl();
  },
});

/**
 * Holds an uploaded picture whose mate is not known yet, and answers the
 * address it is shown from. It is deleted within the hour unless `save`
 * claims it.
 */
export const stage = mutation({
  args: { secret: v.string(), storageId: v.id("_storage") },
  handler: async (ctx, { secret, storageId }): Promise<string> => {
    requireServerSecret(secret);
    const url = await addressOf(ctx, storageId);
    await ctx.db.insert("stagedMateImages", { storageId, stagedAt: Date.now() });
    return url;
  },
});

/** Records an uploaded picture under its mate and answers the address it is shown from. */
export const save = mutation({
  args: {
    secret: v.string(),
    mateId: v.string(),
    storageId: v.id("_storage"),
    prompt: v.string(),
    model: v.string(),
    mediaType: v.string(),
    bytes: v.number(),
    width: v.optional(v.number()),
    height: v.optional(v.number()),
  },
  handler: async (ctx, { secret, mateId, storageId, prompt, ...rest }): Promise<string> => {
    requireServerSecret(secret);
    const mate = await mateOf(ctx, mateId);
    const url = await addressOf(ctx, storageId);
    await unstage(ctx, storageId);
    await ctx.db.insert("mateImages", {
      mateId: mate._id,
      organizationId: mate.organizationId,
      ownerId: mate.ownerId,
      storageId,
      prompt: prompt.slice(0, 4000),
      ...rest,
      createdAt: Date.now(),
      url,
    });
    return url;
  },
});

/**
 * Deletes an upload that could not be saved (the host calls this when
 * `save` fails). A picture that has its row is left alone.
 */
export const discard = mutation({
  args: { secret: v.string(), storageId: v.id("_storage") },
  handler: async (ctx, { secret, storageId }) => {
    requireServerSecret(secret);
    const kept = await ctx.db
      .query("mateImages")
      .withIndex("by_storage", (q) => q.eq("storageId", storageId))
      .first();
    if (kept) return;
    await unstage(ctx, storageId);
    if (await ctx.db.system.get(storageId)) await ctx.storage.delete(storageId);
  },
});

/**
 * What is behind the pictures in a mate's reply: the model each was made
 * with and the description it was made from (its sources, and the caption
 * under the open picture), and its size when known. Asked by
 * the mate's owner with the pictures' addresses; one that is not this
 * mate's picture is left out.
 */
export const details = query({
  args: { mateId: v.id("mates"), urls: v.array(v.string()) },
  handler: async (ctx, { mateId, urls }): Promise<{ url: string; model: string; modelLabel: string; prompt: string; width?: number; height?: number }[]> => {
    if (!(await ownedMate(ctx, mateId))) return [];
    const found = [];
    for (const url of urls.slice(0, 20)) {
      const row = await ctx.db
        .query("mateImages")
        .withIndex("by_url", (q) => q.eq("url", url))
        .first();
      if (!row || row.mateId !== mateId) continue;
      const model = await ctx.db
        .query("aiModels")
        .withIndex("by_model", (q) => q.eq("modelId", row.model))
        .first();
      found.push({
        url,
        model: row.model,
        modelLabel: pictureModelLabel(row.model, model?.name),
        prompt: row.prompt,
        ...(row.width && row.height ? { width: row.width, height: row.height } : {}),
      });
    }
    return found;
  },
});

const SWEEP_BATCH = 100;

/** A removed mate's pictures, deleted from storage a batch at a time (mates/index.ts remove). */
export const sweep = internalMutation({
  args: { mateId: v.id("mates") },
  handler: async (ctx, { mateId }) => {
    const rows = await ctx.db
      .query("mateImages")
      .withIndex("by_mate", (q) => q.eq("mateId", mateId))
      .take(SWEEP_BATCH);
    for (const row of rows) {
      await ctx.storage.delete(row.storageId);
      await ctx.db.delete(row._id);
    }
    if (rows.length === SWEEP_BATCH) await ctx.scheduler.runAfter(0, internal.mates.images.sweep, { mateId });
  },
});

/** How long a staged picture waits for its mate: a reply is long over by then. */
export const STAGED_FOR_MS = 60 * 60 * 1000;

/** Staged pictures nobody claimed, deleted from storage a batch at a time (crons.ts, hourly). */
export const sweepStaged = internalMutation({
  args: {},
  handler: async (ctx) => {
    const cutoff = Date.now() - STAGED_FOR_MS;
    const rows = await ctx.db
      .query("stagedMateImages")
      .withIndex("by_staged", (q) => q.lt("stagedAt", cutoff))
      .take(SWEEP_BATCH);
    for (const row of rows) {
      if (await ctx.db.system.get(row.storageId)) await ctx.storage.delete(row.storageId);
      await ctx.db.delete(row._id);
    }
    if (rows.length === SWEEP_BATCH) await ctx.scheduler.runAfter(0, internal.mates.images.sweepStaged, {});
  },
});
