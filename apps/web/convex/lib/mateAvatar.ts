import { ConvexError } from "convex/values";
import type { ActionCtx, MutationCtx, QueryCtx } from "../_generated/server";
import type { Doc, Id } from "../_generated/dataModel";

// A mate's own avatar as everything else sees it: what a mate is drawn
// with, and how a mate takes one, lets go of it, and how one is deleted
// with its files. Making one is mates/avatars.ts.

export const AVATAR_STATES = ["standing", "laptop", "phone"] as const;
export type AvatarState = (typeof AVATAR_STATES)[number];

/** Addresses to draw a mate from; a state not made yet is `standing`. */
export interface MateAvatar {
  avatarId: Id<"mateAvatars">;
  standing: string;
  laptop: string;
  phone: string;
}

/** The mate's own avatar, or null: it has none, or the avatar is gone, and the animal in `shape` is drawn. */
export async function avatarOf(ctx: Pick<QueryCtx, "db" | "storage">, mate: Pick<Doc<"mates">, "avatarId">): Promise<MateAvatar | null> {
  const states = mate.avatarId ? (await ctx.db.get(mate.avatarId))?.states : undefined;
  if (!mate.avatarId || !states?.standing.storageId) return null;
  const [standing, laptop, phone] = await Promise.all(
    AVATAR_STATES.map((state) => (states[state].storageId ? ctx.storage.getUrl(states[state].storageId) : null)),
  );
  return standing ? { avatarId: mate.avatarId, standing, laptop: laptop ?? standing, phone: phone ?? standing } : null;
}

/** Every file a row holds, once each. */
const filesOf = (avatar: Doc<"mateAvatars">) =>
  new Set(
    [...avatar.references, ...avatar.drafts.map((draft) => draft.storageId), avatar.master, ...AVATAR_STATES.map((state) => avatar.states?.[state].storageId)].filter(
      (id) => id !== undefined,
    ),
  );

/** Deletes the files `before` held that `after` does not; a file already gone is no trouble. */
export async function deleteLeftFiles(ctx: Pick<MutationCtx, "db" | "storage">, before: Doc<"mateAvatars">, after?: Doc<"mateAvatars"> | null): Promise<void> {
  const kept = after ? filesOf(after) : new Set();
  for (const id of filesOf(before)) if (!kept.has(id) && (await ctx.db.system.get(id))) await ctx.storage.delete(id);
}

/** Deletes an avatar with every file it holds. Whoever calls sees to the mates wearing it. */
export async function deleteAvatar(ctx: Pick<MutationCtx, "db" | "storage">, avatar: Doc<"mateAvatars">): Promise<void> {
  await deleteLeftFiles(ctx, avatar);
  await ctx.db.delete(avatar._id);
}

/** Before a mate's `avatarId` is written: it is its owner's, in this organization, and has a picture. Marks it used, and lets go of the drafts not picked. */
export async function takeAvatar(ctx: MutationCtx, avatarId: Id<"mateAvatars">, organizationId: Id<"organizations">, ownerId: Id<"users">): Promise<void> {
  const avatar = await ctx.db.get(avatarId);
  if (!avatar || avatar.organizationId !== organizationId || avatar.userId !== ownerId) throw new ConvexError("This avatar is gone");
  if (!avatar.states?.standing.storageId) throw new ConvexError("This avatar is not made yet");
  if (avatar.usedAt !== undefined) return;
  await ctx.db.patch(avatarId, { usedAt: Date.now(), drafts: [], references: [] });
  await deleteLeftFiles(ctx, avatar, await ctx.db.get(avatarId));
}

/** After a mate stopped wearing an avatar (another one, an animal, or the mate removed): deleted unless another mate of its maker wears it. */
export async function releaseAvatar(ctx: MutationCtx, avatarId: Id<"mateAvatars">): Promise<void> {
  const avatar = await ctx.db.get(avatarId);
  if (!avatar) return;
  const mates = await ctx.db
    .query("mates")
    .withIndex("by_org_owner", (q) => q.eq("organizationId", avatar.organizationId).eq("ownerId", avatar.userId))
    .collect();
  if (!mates.some((mate) => mate.avatarId === avatarId)) await deleteAvatar(ctx, avatar);
}

// ---- a mate's pictures that go along with its link (mates/links.ts) ----

/** One file for each state; one not made yet is left out. */
export type Pictures = NonNullable<Doc<"mateLinks">["pictures"]>;

/** What the mate wears now, or null for an animal. */
export async function picturesOf(ctx: Pick<QueryCtx, "db">, mate: Pick<Doc<"mates">, "avatarId">): Promise<Pictures | null> {
  const states = mate.avatarId ? (await ctx.db.get(mate.avatarId))?.states : undefined;
  if (!states?.standing.storageId) return null;
  const { laptop, phone } = states;
  return { standing: states.standing.storageId, ...(laptop.storageId ? { laptop: laptop.storageId } : {}), ...(phone.storageId ? { phone: phone.storageId } : {}) };
}

/** New files with the same pictures, so that neither side's end is the other's. Null when `standing` is gone. */
export async function copyPictures(ctx: Pick<ActionCtx, "storage">, from: Pictures): Promise<Pictures | null> {
  const copy = async (id: Id<"_storage"> | undefined) => {
    const file = id && (await ctx.storage.get(id));
    return file ? await ctx.storage.store(file) : undefined;
  };
  const standing = await copy(from.standing);
  if (!standing) return null;
  const [laptop, phone] = [await copy(from.laptop), await copy(from.phone)];
  return { standing, ...(laptop ? { laptop } : {}), ...(phone ? { phone } : {}) };
}

export async function deletePictures(ctx: Pick<MutationCtx, "db" | "storage">, pictures: Pictures | null | undefined): Promise<void> {
  for (const id of Object.values(pictures ?? {})) if (await ctx.db.system.get(id)) await ctx.storage.delete(id);
}

/** A link with the pictures it holds. */
export async function deleteMateLink(ctx: Pick<MutationCtx, "db" | "storage">, link: Doc<"mateLinks">): Promise<void> {
  await deletePictures(ctx, link.pictures);
  await ctx.db.delete(link._id);
}

/** An avatar of a person from pictures that are theirs from here on, for a mate they are given. */
export async function avatarFrom(ctx: MutationCtx, { standing, laptop, phone }: Pictures, organizationId: Id<"organizations">, userId: Id<"users">): Promise<Id<"mateAvatars">> {
  const now = Date.now();
  // One that was not made yet can be asked for, as after a failed call.
  const state = (storageId: Id<"_storage"> | undefined) => (storageId ? { status: "ready" as const, storageId } : { status: "failed" as const });
  return await ctx.db.insert("mateAvatars", {
    organizationId, userId, by: "mac", words: "", references: [], drafts: [], master: standing,
    states: { standing: state(standing), laptop: state(laptop), phone: state(phone) },
    status: "ready", usedAt: now, createdAt: now, updatedAt: now,
  });
}
