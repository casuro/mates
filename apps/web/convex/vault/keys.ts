import { v } from "convex/values";
import { internalMutation, internalQuery } from "../_generated/server";
import type { ActionCtx, MutationCtx } from "../_generated/server";
import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { legacyEncrypt } from "../lib/legacyKeycrypto";
import { globalLock, newAppLock, sealTo, vaultEnabled, type LockLookup, type WrappedLock } from "../lib/vault";

// One lock per app: every secret of an app, platform or
// owner, preview or live, is sealed to it. Deleting the app deletes its
// locks, and with them every way to open what they sealed.

/** The app's current lock, made the first time it is needed. Null when the vault is not set up. */
export async function appLock(ctx: MutationCtx, appId: Id<"microApps">): Promise<{ ref: string; publicKey: string } | null> {
  const shared = globalLock();
  if (!shared || !vaultEnabled()) return null;
  // An app has its current lock and, mid-rotation, a retired one or two.
  const rows = await ctx.db
    .query("vaultKeys")
    .withIndex("by_app", (q) => q.eq("appId", appId))
    .take(100);
  const current = rows.filter((row) => !row.retiredAt).at(-1);
  if (current) return { ref: `a-${current._id}`, publicKey: current.publicKey };
  const lock = newAppLock(shared);
  const id = await ctx.db.insert("vaultKeys", { appId, ...lock, createdAt: Date.now() });
  return { ref: `a-${id}`, publicKey: lock.publicKey };
}

/** Seals an app's secret with its own lock (in the first format before the vault is set up). */
export async function sealForApp(ctx: MutationCtx, appId: Id<"microApps">, plain: string): Promise<string> {
  const lock = await appLock(ctx, appId);
  return lock ? sealTo(lock, plain) : await legacyEncrypt(plain);
}

/** For an action that seals: the app's lock, by way of a mutation. */
export const ensureAppLock = internalMutation({
  args: { appId: v.id("microApps") },
  handler: async (ctx, { appId }) => await appLock(ctx, appId),
});

/** An app's lock as stored (wrapped), for openSecret. */
export const lockRow = internalQuery({
  args: { keyId: v.string() },
  handler: async (ctx, { keyId }): Promise<WrappedLock | null> => {
    const id = ctx.db.normalizeId("vaultKeys", keyId);
    const row = id ? await ctx.db.get(id) : null;
    return row ? { wrapped: row.wrapped, wrappedBy: row.wrappedBy, publicKey: row.publicKey } : null;
  },
});

/** How an action finds app locks: pass to decryptSecret / openSecret. */
export function lockLookup(ctx: Pick<ActionCtx, "runQuery">): LockLookup {
  return async (keyId) => await ctx.runQuery(internal.vault.keys.lockRow, { keyId });
}

/** Seals in an action: the app's lock comes from a mutation, the sealing happens here. */
export async function sealForAppInAction(ctx: Pick<ActionCtx, "runMutation">, appId: Id<"microApps">, plain: string): Promise<string> {
  const lock = await ctx.runMutation(internal.vault.keys.ensureAppLock, { appId });
  return lock ? sealTo(lock, plain) : await legacyEncrypt(plain);
}

/** Deletes an app's locks: called last when the app is torn down. */
export async function deleteAppLocks(ctx: MutationCtx, appId: Id<"microApps">): Promise<void> {
  const rows = await ctx.db
    .query("vaultKeys")
    .withIndex("by_app", (q) => q.eq("appId", appId))
    .take(100);
  for (const row of rows) await ctx.db.delete(row._id);
}
