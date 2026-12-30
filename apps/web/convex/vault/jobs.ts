import { v } from "convex/values";
import { internalAction, internalMutation, internalQuery } from "../_generated/server";
import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { kmsFromEnv, kmsUnwrap, kmsWrap } from "../lib/kms";
import { fromBase64, fromHex, keyPairFromSecret, sealedBox, toBase64, toHex } from "../lib/sealedBox";
import { forgetUnwrappedLocks, globalLock, newSharedLock, openSecret, parseCipher, sealTo, unwrapLock, vaultEnabled } from "../lib/vault";
import { appLock, lockLookup } from "./keys";

// The vault's upkeep. All internal: run them with
// `npx convex run vault/jobs:<name>`.
//
// - createSharedLock: first setup; prints the value for VAULT_GLOBAL_KEY.
// - reseal: puts every stored secret under its current lock: the first
//   format, a retired shared lock, a retired app lock. Safe to run again.
// - rewrapSharedLock: after switching the master key (a new KMS key),
//   prints the shared lock re-wrapped with it, for VAULT_GLOBAL_KEY. App
//   locks hang off the shared lock and do not change.
// - rewrapAppLocks: after switching to a new shared lock, seals every app
//   lock to it.
// - rotateAppLock: a new lock for one app, then reseal of its secrets.

const PAGE = 50;

// Every field holding a secret, and whose lock seals it.
type Field = "microAppSecrets.cipher" | "microAppSessions.previewTrafficCipher" | "matePluginConnections.access" | "matePluginConnections.refresh";
const FIELDS: Field[] = [
  "microAppSecrets.cipher",
  "microAppSessions.previewTrafficCipher",
  "matePluginConnections.access",
  "matePluginConnections.refresh",
];

type Item = { id: string; cipher: string; appId: Id<"microApps"> | null };

/** One page of one field's secrets: id, cipher, and the app whose lock it belongs under (null: the shared lock). */
export const page = internalQuery({
  args: { field: v.string(), cursor: v.union(v.string(), v.null()) },
  handler: async (ctx, { field, cursor }): Promise<{ items: Item[]; cursor: string; done: boolean }> => {
    const opts = { cursor, numItems: PAGE };
    const pick = <T,>(r: { page: T[]; continueCursor: string; isDone: boolean }, f: (row: T) => Item | null) => ({
      items: r.page.map(f).filter((x): x is Item => x !== null),
      cursor: r.continueCursor,
      done: r.isDone,
    });
    switch (field as Field) {
      case "microAppSecrets.cipher":
        return pick(await ctx.db.query("microAppSecrets").paginate(opts), (r) => ({ id: r._id, cipher: r.cipher, appId: r.appId }));
      case "microAppSessions.previewTrafficCipher":
        return pick(await ctx.db.query("microAppSessions").paginate(opts), (r) =>
          r.previewTrafficCipher ? { id: r._id, cipher: r.previewTrafficCipher, appId: r.appId } : null,
        );
      case "matePluginConnections.access":
        return pick(await ctx.db.query("matePluginConnections").paginate(opts), (r) => ({ id: r._id, cipher: r.encryptedAccessToken, appId: null }));
      case "matePluginConnections.refresh":
        return pick(await ctx.db.query("matePluginConnections").paginate(opts), (r) =>
          r.encryptedRefreshToken ? { id: r._id, cipher: r.encryptedRefreshToken, appId: null } : null,
        );
    }
    throw new Error(`Unknown field ${field}`);
  },
});

/** Writes a re-sealed secret, only if it still holds what was read (a newer write wins). */
export const replace = internalMutation({
  // `to` null clears the field (a deleted app's leftover; only optional fields).
  args: { field: v.string(), id: v.string(), from: v.string(), to: v.union(v.string(), v.null()) },
  handler: async (ctx, { field, id, from, to }): Promise<boolean> => {
    // Patches one field of one row, only if it still holds `from`.
    const swap = async (
      table: "microAppSecrets" | "microAppSessions" | "matePluginConnections",
      key: string,
    ): Promise<boolean> => {
      const rowId = ctx.db.normalizeId(table, id);
      const row = rowId ? ((await ctx.db.get(rowId)) as Record<string, unknown> | null) : null;
      if (!rowId || !row || row[key] !== from) return false;
      await ctx.db.patch(rowId, { [key]: to ?? undefined });
      return true;
    };
    switch (field as Field) {
      case "microAppSecrets.cipher":
        return await swap("microAppSecrets", "cipher");
      case "microAppSessions.previewTrafficCipher":
        return await swap("microAppSessions", "previewTrafficCipher");
      case "matePluginConnections.access":
        return await swap("matePluginConnections", "encryptedAccessToken");
      case "matePluginConnections.refresh":
        return await swap("matePluginConnections", "encryptedRefreshToken");
    }
    throw new Error(`Unknown field ${field}`);
  },
});

/** The current lock an item belongs under: an app's (made if missing) or the shared one. */
export const currentLock = internalMutation({
  args: { appId: v.union(v.id("microApps"), v.null()) },
  handler: async (ctx, { appId }): Promise<{ ref: string; publicKey: string } | null> => {
    if (appId) {
      const app = await ctx.db.get(appId);
      // A deleted app's secrets are deleted with it; nothing to re-seal.
      if (!app || app.status === "deleted") return null;
      return await appLock(ctx, appId);
    }
    const g = globalLock();
    return g ? { ref: `g-${g.id}`, publicKey: g.publicKey } : null;
  },
});

/**
 * Re-seals every secret not under its current lock, one field and one page
 * at a time, scheduling itself until done. Reports what it changed.
 */
export const reseal = internalAction({
  args: {
    fieldIndex: v.optional(v.number()),
    cursor: v.optional(v.union(v.string(), v.null())),
    onlyApp: v.optional(v.id("microApps")),
    resealed: v.optional(v.number()),
    failed: v.optional(v.number()),
  },
  handler: async (ctx, args): Promise<{ resealed: number; failed: number; done: boolean }> => {
    if (!vaultEnabled()) throw new Error("The vault is not set up (VAULT_* settings): nothing to re-seal into");
    const fieldIndex = args.fieldIndex ?? 0;
    let resealed = args.resealed ?? 0;
    let failed = args.failed ?? 0;
    const field = FIELDS[fieldIndex];
    if (!field) {
      // eslint-disable-next-line no-console -- the job's only report, read in the deployment's logs
      console.log(`[vault] reseal done: ${resealed} re-sealed, ${failed} could not be opened`);
      return { resealed, failed, done: true };
    }
    const batch = await ctx.runQuery(internal.vault.jobs.page, { field, cursor: args.cursor ?? null });
    const locks = new Map<string, { ref: string; publicKey: string } | null>();
    const lookup = lockLookup(ctx);
    for (const item of batch.items) {
      if (args.onlyApp && item.appId !== args.onlyApp) continue;
      const key = item.appId ?? "shared";
      if (!locks.has(key)) locks.set(key, await ctx.runMutation(internal.vault.jobs.currentLock, { appId: item.appId }));
      const lock = locks.get(key);
      if (!lock) {
        // A deleted app's preview token, left behind before teardown cleared it.
        if (item.appId && field === "microAppSessions.previewTrafficCipher") {
          if (await ctx.runMutation(internal.vault.jobs.replace, { field, id: item.id, from: item.cipher, to: null })) resealed++;
        }
        continue;
      }
      const parsed = parseCipher(item.cipher);
      const ref = parsed.kind === "legacy" ? null : parsed.kind === "global" ? `g-${parsed.id}` : `a-${parsed.keyId}`;
      if (ref === lock.ref) continue;
      let plain: string;
      try {
        plain = await openSecret(item.cipher, lookup);
      } catch (error) {
        failed++;
        // eslint-disable-next-line no-console -- the job's only report, read in the deployment's logs
        console.warn(`[vault] ${field} ${item.id} could not be opened: ${error instanceof Error ? error.message : String(error)}`);
        continue;
      }
      if (await ctx.runMutation(internal.vault.jobs.replace, { field, id: item.id, from: item.cipher, to: sealTo(lock, plain) })) resealed++;
    }
    const next = batch.done ? { fieldIndex: fieldIndex + 1, cursor: null } : { fieldIndex, cursor: batch.cursor };
    await ctx.scheduler.runAfter(0, internal.vault.jobs.reseal, { ...next, onlyApp: args.onlyApp, resealed, failed });
    return { resealed, failed, done: false };
  },
});

/** First setup: a new shared lock, wrapped by the master key. Prints the value for VAULT_GLOBAL_KEY. */
export const createSharedLock = internalAction({
  args: {},
  handler: async (): Promise<string> => {
    const kms = kmsFromEnv();
    if (!kms) throw new Error("Set the VAULT_KMS_* and VAULT_AWS_* settings first");
    const lock = await newSharedLock(kms);
    return JSON.stringify({ id: Date.now().toString(36), ...lock });
  },
});

export const lockPage = internalQuery({
  args: { cursor: v.union(v.string(), v.null()) },
  handler: async (ctx, { cursor }) => {
    const r = await ctx.db.query("vaultKeys").paginate({ cursor, numItems: PAGE });
    return { rows: r.page.map((k) => ({ id: k._id, wrapped: k.wrapped, wrappedBy: k.wrappedBy, publicKey: k.publicKey })), cursor: r.continueCursor, done: r.isDone };
  },
});

export const setWrapped = internalMutation({
  args: { id: v.id("vaultKeys"), from: v.string(), wrapped: v.string(), wrappedBy: v.string() },
  handler: async (ctx, { id, from, wrapped, wrappedBy }) => {
    const row = await ctx.db.get(id);
    if (row?.wrapped === from) await ctx.db.patch(id, { wrapped, wrappedBy });
    return null;
  },
});

/**
 * After switching to a new master key (VAULT_KMS_KEY_ID and
 * VAULT_KMS_PUBLIC_KEY set to the new KMS key, the access key allowed to
 * Decrypt with both): returns the shared lock wrapped with the new key, for
 * VAULT_GLOBAL_KEY. Once that is set, the old KMS key can be removed from
 * the access key's policy and scheduled for deletion.
 */
export const rewrapSharedLock = internalAction({
  args: {},
  handler: async (): Promise<string | null> => {
    const kms = kmsFromEnv();
    const g = globalLock();
    if (!kms || !g) throw new Error("The vault is not set up");
    if (g.kmsKeyId === kms.keyId) return null;
    const secret = await kmsUnwrap(kms, g.kmsKeyId, fromBase64(g.wrapped));
    try {
      if (toHex(keyPairFromSecret(secret).publicKey) !== g.publicKey) throw new Error("The shared lock does not match its public key");
      forgetUnwrappedLocks();
      return JSON.stringify({ ...g, wrapped: toBase64(await kmsWrap(kms.publicKey, secret)), kmsKeyId: kms.keyId });
    } finally {
      secret.fill(0);
    }
  },
});

/** After switching to a new shared lock: seals every app lock still held by an older one to the current one. */
export const rewrapAppLocks = internalAction({
  args: { cursor: v.optional(v.union(v.string(), v.null())) },
  handler: async (ctx, { cursor }): Promise<null> => {
    const g = globalLock();
    if (!g) throw new Error("The vault is not set up");
    const page = await ctx.runQuery(internal.vault.jobs.lockPage, { cursor: cursor ?? null });
    for (const row of page.rows) {
      if (row.wrappedBy === `g-${g.id}`) continue;
      const pair = await unwrapLock({ wrapped: row.wrapped, wrappedBy: row.wrappedBy, publicKey: row.publicKey });
      await ctx.runMutation(internal.vault.jobs.setWrapped, {
        id: row.id,
        from: row.wrapped,
        wrapped: toBase64(sealedBox(pair.secretKey, fromHex(g.publicKey))),
        wrappedBy: `g-${g.id}`,
      });
    }
    if (!page.done) await ctx.scheduler.runAfter(0, internal.vault.jobs.rewrapAppLocks, { cursor: page.cursor });
    return null;
  },
});

export const retireAppLocks = internalMutation({
  args: { appId: v.id("microApps") },
  handler: async (ctx, { appId }) => {
    const rows = await ctx.db
      .query("vaultKeys")
      .withIndex("by_app", (q) => q.eq("appId", appId))
      .take(100);
    for (const row of rows) if (!row.retiredAt) await ctx.db.patch(row._id, { retiredAt: Date.now() });
    // The new lock, now, so every write from here on uses it.
    await appLock(ctx, appId);
    return null;
  },
});

/** Removes an app's retired locks once nothing is sealed with them (after its reseal). */
export const dropRetiredLocks = internalMutation({
  args: { appId: v.id("microApps") },
  handler: async (ctx, { appId }) => {
    const rows = await ctx.db
      .query("vaultKeys")
      .withIndex("by_app", (q) => q.eq("appId", appId))
      .take(100);
    let dropped = 0;
    for (const row of rows) {
      if (!row.retiredAt) continue;
      const ref = `v2.a-${row._id}.`;
      const secrets = await ctx.db
        .query("microAppSecrets")
        .withIndex("by_app_space_name", (q) => q.eq("appId", appId))
        .take(400);
      const sessions = await ctx.db
        .query("microAppSessions")
        .withIndex("by_app", (q) => q.eq("appId", appId))
        .take(50);
      const inUse = secrets.some((s) => s.cipher.startsWith(ref)) || sessions.some((s) => s.previewTrafficCipher?.startsWith(ref));
      if (!inUse) {
        await ctx.db.delete(row._id);
        dropped++;
      }
    }
    return dropped;
  },
});

/** A new lock for one app: retire the old, re-seal its secrets (then run dropRetiredLocks). */
export const rotateAppLock = internalAction({
  args: { appId: v.id("microApps") },
  handler: async (ctx, { appId }): Promise<null> => {
    await ctx.runMutation(internal.vault.jobs.retireAppLocks, { appId });
    await ctx.scheduler.runAfter(0, internal.vault.jobs.reseal, { onlyApp: appId, fieldIndex: 0 });
    return null;
  },
});

/**
 * Opens every stored secret and reports how many opened, by field: a check
 * after setup or a rotation. Never returns or logs a value.
 */
export const check = internalAction({
  args: {},
  handler: async (ctx): Promise<Record<string, { opened: number; failed: number; firstFormat: number }>> => {
    const out: Record<string, { opened: number; failed: number; firstFormat: number }> = {};
    const lookup = lockLookup(ctx);
    for (const field of FIELDS) {
      const tally = { opened: 0, failed: 0, firstFormat: 0 };
      let cursor: string | null = null;
      for (;;) {
        const batch: { items: Item[]; cursor: string; done: boolean } = await ctx.runQuery(internal.vault.jobs.page, { field, cursor });
        for (const item of batch.items) {
          if (parseCipher(item.cipher).kind === "legacy") tally.firstFormat++;
          try {
            await openSecret(item.cipher, lookup);
            tally.opened++;
          } catch {
            tally.failed++;
          }
        }
        if (batch.done) break;
        cursor = batch.cursor;
      }
      out[field] = tally;
    }
    return out;
  },
});
