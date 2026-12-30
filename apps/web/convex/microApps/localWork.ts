import { ConvexError, v } from "convex/values";
import { action, internalMutation, internalQuery, mutation, query } from "../_generated/server";
import type { ActionCtx, QueryCtx } from "../_generated/server";
import type { Doc, Id } from "../_generated/dataModel";
import { internal } from "../_generated/api";
import { flueTarget } from "../mates/routines";
import { isAppManager } from "./access";
import { createAppRecords, MAX_PROMPT, requireAppCreator } from "./apps";
import { keepCover, newRepoKey, repoPrefix, saveVersion, versionFields, versionRow } from "./builder";
import { microAppsEnabled, requireMicroApps } from "./flag";
import { providersFromEnv } from "./providers";
import { busyWith, claimName, dropClaim, liveClaim, takeClaim } from "./turnClaim";
import { authenticatedUser } from "../lib/auth";
import { PRODUCT_NAME } from "../lib/product";

// Working on an app away from Casuro's sandbox: on someone's Mac.
// Casuro's saved history, the
// session's headCommit and the bundle that holds it, is the truth; a Mac
// and the sandbox are working copies. Every save names the version it was
// made on and is refused ("moved") when that is no longer the newest, so
// nothing is ever written over: its maker takes the newer version in and
// saves again.
//
// A Mac's bundle is uploaded to a place of its own first (saveUrls). Flue
// reads it there, checks it, and writes a bundle of its own from what it
// checked (apps/agents/flue src/sandboxes/app-save.ts); only that one
// becomes the app's.

const host = v.union(v.literal("dynamic"), v.literal("mac"), v.literal("cloud"));

const gone = v.object({ refused: v.literal("gone") });
const busy = v.object({ refused: v.literal("busy"), by: v.string(), until: v.number() });
const moved = v.object({ refused: v.literal("moved"), head: v.union(v.string(), v.null()) });
// The upload never came: upload and save again.
const missing = v.object({ refused: v.literal("missing") });
// The version itself cannot be taken; `why` is for the person.
const check = v.object({ refused: v.literal("check"), why: v.string() });

const claimed = v.union(v.object({ ok: v.literal(true), until: v.number(), head: v.union(v.string(), v.null()) }), busy, gone);
const saved = v.union(v.object({ ok: v.literal(true), head: v.string() }), gone, busy, moved, missing, check);

type Gone = { refused: "gone" };
type Refusal = Gone | { refused: "busy"; by: string; until: number } | { refused: "moved"; head: string | null };
type SaveResult = { ok: true; head: string } | Refusal | { refused: "missing" } | { refused: "check"; why: string };

const SHA = /^[0-9a-f]{40}$/;
const MAX_ID = 200;
const MAX_LABEL = 60;
const CHECK_TIMEOUT_MS = 8 * 60_000;

function requireSha(sha: string): void {
  if (!SHA.test(sha)) throw new ConvexError("A commit is named by its full sha");
}

function requireDevice(device: string): void {
  if (!device || device.length > MAX_ID) throw new ConvexError("Not a device's id");
}

const label = (text: string | undefined) => text?.replace(/\s+/g, " ").trim().slice(0, MAX_LABEL) || undefined;

/** The app and its session for someone who manages it; null when it is gone or not theirs, which a Mac must tell from trouble. Throws for no one signed in. */
async function managed(
  ctx: QueryCtx,
  appId: Id<"microApps">,
): Promise<{ app: Doc<"microApps">; session: Doc<"microAppSessions">; user: Doc<"users"> } | null> {
  const user = await authenticatedUser(ctx);
  const app = await ctx.db.get(appId);
  if (!app || app.status === "deleted" || !microAppsEnabled(app.organizationId)) return null;
  if (!(await isAppManager(ctx, app, user._id))) return null;
  const session = app.sessionId ? await ctx.db.get(app.sessionId) : null;
  return session ? { app, session, user } : null;
}

/** An app that is built on a Mac: its records and its setup, and no sandbox. */
export const create = mutation({
  args: {
    organizationId: v.id("organizations"),
    name: v.string(),
    prompt: v.optional(v.string()),
    // The app's id on the Mac that asks: asked again, it is the same app.
    clientId: v.optional(v.string()),
    host: v.optional(host),
  },
  returns: v.object({ appId: v.id("microApps"), sessionId: v.id("microAppSessions") }),
  handler: async (ctx, { organizationId, name, prompt, clientId, host: where }): Promise<{ appId: Id<"microApps">; sessionId: Id<"microAppSessions"> }> => {
    requireMicroApps(organizationId);
    const user = await requireAppCreator(ctx, organizationId);
    if (clientId !== undefined) {
      if (!clientId || clientId.length > MAX_ID) throw new ConvexError("Not an app's id");
      const made = await ctx.db
        .query("microApps")
        .withIndex("by_creator_client", (q) => q.eq("organizationId", organizationId).eq("createdBy", user._id).eq("clientId", clientId))
        .first();
      // The row of a deleted app stays, so a Mac that was away cannot bring it back.
      if (made?.status === "deleted") throw new ConvexError("This app was removed.");
      if (made?.sessionId) return { appId: made._id, sessionId: made.sessionId };
    }
    return await createAppRecords(ctx, {
      organizationId,
      userId: user._id,
      name,
      // The first message of a cloud builder, should one take over before anything is saved.
      prompt: prompt?.slice(0, MAX_PROMPT),
      clientId,
      host: where ?? "dynamic",
    });
  },
});

export const setHost = mutation({
  args: { appId: v.id("microApps"), host },
  returns: v.union(v.object({ ok: v.literal(true) }), gone),
  handler: async (ctx, { appId, host: where }): Promise<{ ok: true } | Gone> => {
    const found = await managed(ctx, appId);
    if (!found) return { refused: "gone" };
    await ctx.db.patch(appId, { host: where, updatedAt: Date.now() });
    return { ok: true };
  },
});

export const claim = mutation({
  args: { appId: v.id("microApps"), device: v.string(), deviceName: v.optional(v.string()) },
  returns: claimed,
  handler: async (ctx, { appId, device, deviceName }) => {
    requireDevice(device);
    const found = await managed(ctx, appId);
    if (!found) return { refused: "gone" as const };
    const taken = await takeClaim(ctx, found.session, { by: "mac", device, name: label(deviceName) });
    if (!taken.ok) return { refused: "busy" as const, by: taken.by, until: taken.until };
    return { ok: true as const, until: taken.until, head: found.session.headCommit ?? null };
  },
});

/** Every minute or so while the turn goes on. One that ran out is taken again when nobody else has it. */
export const renew = mutation({
  args: { appId: v.id("microApps"), device: v.string() },
  returns: claimed,
  handler: async (ctx, { appId, device }) => {
    requireDevice(device);
    const found = await managed(ctx, appId);
    if (!found) return { refused: "gone" as const };
    const taken = await takeClaim(ctx, found.session, { by: "mac", device });
    if (!taken.ok) return { refused: "busy" as const, by: taken.by, until: taken.until };
    return { ok: true as const, until: taken.until, head: found.session.headCommit ?? null };
  },
});

export const release = mutation({
  args: { appId: v.id("microApps"), device: v.string() },
  returns: v.null(),
  handler: async (ctx, { appId, device }) => {
    const found = await managed(ctx, appId);
    if (found) await dropClaim(ctx, found.session, { by: "mac", device });
    return null;
  },
});

/** Where an app stands, to watch. `restores`: this server can restore a version. */
export const state = query({
  args: { appId: v.id("microApps") },
  returns: v.union(
    v.null(),
    v.object({
      commit: v.union(v.string(), v.null()),
      host,
      claim: v.union(v.null(), v.object({ by: v.string(), device: v.union(v.string(), v.null()), until: v.number() })),
      restores: v.literal(true),
    }),
  ),
  handler: async (ctx, { appId }) => {
    const found = await managed(ctx, appId);
    if (!found) return null;
    const held = liveClaim(found.session);
    return {
      commit: found.session.headCommit ?? null,
      host: found.app.host ?? "dynamic",
      claim: held ? { by: claimName(held), device: held.device ?? null, until: held.until } : null,
      restores: true as const,
    };
  },
});

/** For the actions below: whether this save may go ahead, before anything is uploaded or checked. */
export const saveContext = internalQuery({
  args: {
    appId: v.id("microApps"),
    // Absent for a restore, which is made on whatever is newest.
    parent: v.optional(v.union(v.string(), v.null())),
    commit: v.string(),
    device: v.optional(v.string()),
  },
  handler: async (
    ctx,
    { appId, parent, commit, device },
  ): Promise<Refusal | { ok: true; head: string | null; already: boolean; repoKey: string; message: string | null }> => {
    const found = await managed(ctx, appId);
    if (!found) return { refused: "gone" };
    const { app, session } = found;
    const head = session.headCommit ?? null;
    const version = await versionRow(ctx, appId, commit);
    const context = { ok: true as const, head, already: version !== null, repoKey: app.repo.key, message: version?.message ?? null };
    // Asked again after its answer was lost: it is in the history.
    if (parent !== undefined && version) return context;
    // A turn under way elsewhere finishes first. Without a device only the
    // cloud's turn is known to be another's.
    const other = busyWith(session, { by: "mac", device: device ?? session.turnClaim?.device ?? "" });
    if (other) return { refused: "busy", ...other };
    if (parent !== undefined && parent !== head) return { refused: "moved", head };
    return context;
  },
});

/** The newest saved version, and where to read the history that holds it. */
export const head = action({
  args: { appId: v.id("microApps") },
  returns: v.union(v.null(), v.object({ commit: v.union(v.string(), v.null()), bundleUrl: v.union(v.string(), v.null()) })),
  handler: async (ctx, { appId }): Promise<{ commit: string | null; bundleUrl: string | null } | null> => {
    const found: { commit: string | null; repoKey: string } | null = await ctx.runQuery(internal.microApps.localWork.newest, { appId });
    if (!found) return null;
    return {
      commit: found.commit,
      bundleUrl: found.commit ? await providersFromEnv().files.presignGet({ key: found.repoKey }) : null,
    };
  },
});

export const newest = internalQuery({
  args: { appId: v.id("microApps") },
  handler: async (ctx, { appId }): Promise<{ commit: string | null; repoKey: string } | null> => {
    const found = await managed(ctx, appId);
    return found ? { commit: found.session.headCommit ?? null, repoKey: found.app.repo.key } : null;
  },
});

/** Where a Mac's upload waits to be checked. Never what the app is read from. */
const incomingKey = (appId: Id<"microApps">, commit: string) => `${repoPrefix(appId)}in/${commit}.bundle`;

const saveArgs = {
  appId: v.id("microApps"),
  // The saved version this one was made on; null when nothing was ever saved.
  parent: v.union(v.string(), v.null()),
  commit: v.string(),
  device: v.optional(v.string()),
};

export const saveUrls = action({
  args: saveArgs,
  returns: v.union(v.object({ ok: v.literal(true), head: v.union(v.string(), v.null()), putUrl: v.union(v.string(), v.null()) }), gone, busy, moved),
  handler: async (ctx, args): Promise<Refusal | { ok: true; head: string | null; putUrl: string | null }> => {
    requireSha(args.commit);
    const may = await ctx.runQuery(internal.microApps.localWork.saveContext, args);
    if ("refused" in may) return may;
    return {
      ok: true,
      head: may.head,
      putUrl: may.already
        ? null
        : await providersFromEnv().files.presignPut({ key: incomingKey(args.appId, args.commit), contentType: "application/octet-stream" }),
    };
  },
});

export const save = action({
  args: { ...saveArgs, message: v.string(), by: v.optional(v.string()) },
  returns: saved,
  handler: async (ctx, { message, by, ...args }): Promise<SaveResult> => {
    requireSha(args.commit);
    if (args.parent !== null) requireSha(args.parent);
    const may = await ctx.runQuery(internal.microApps.localWork.saveContext, args);
    if ("refused" in may) return may;
    if (may.already) return { ok: true, head: may.head ?? args.commit };
    const { files } = providersFromEnv();
    const incoming = incomingKey(args.appId, args.commit);
    const result = await keep(ctx, args.appId, args.parent, { message: message.trim() || "Saved", by: label(by) ?? "Mac" }, async (putUrl) => ({
      kind: "save",
      bundleUrl: await files.presignGet({ key: incoming }),
      putUrl,
      parent: args.parent,
      commit: args.commit,
    }));
    // Kept when it can still be used: another save of it may follow.
    if ("ok" in result) await files.deletePlatformObject({ key: incoming }).catch(() => undefined);
    return result;
  },
});

/** The files of an earlier version, as a new version on top of the newest. The history keeps both. */
export const restore = action({
  args: { appId: v.id("microApps"), commit: v.string(), device: v.optional(v.string()) },
  returns: saved,
  handler: async (ctx, { appId, commit, device }): Promise<SaveResult> => {
    requireSha(commit);
    const may = await ctx.runQuery(internal.microApps.localWork.saveContext, { appId, commit, device });
    if ("refused" in may) return may;
    if (!may.already || !may.head) return { refused: "check", why: "This app has no such version." };
    if (may.head === commit) return { ok: true, head: commit };
    const parent = may.head;
    const subject = (may.message ?? "").split("\n")[0].slice(0, 80) || commit.slice(0, 7);
    const message = `Back to: ${subject}`;
    const { files } = providersFromEnv();
    return await keep(ctx, appId, parent, { message, by: PRODUCT_NAME }, async (putUrl) => ({
      kind: "restore",
      bundleUrl: await files.presignGet({ key: may.repoKey }),
      putUrl,
      parent,
      commit,
      message,
    }));
  },
});

type Checked = { ok: true; commit: string; files: string[]; neededSecrets: unknown; jobs: unknown; webhooks: unknown; readme: string | null };

/** Has Flue check (or make) the version and write its bundle, then moves the app on to it if its parent is still the newest. */
async function keep(
  ctx: ActionCtx,
  appId: Id<"microApps">,
  parent: string | null,
  about: { message: string; by?: string },
  job: (putUrl: string) => Promise<Record<string, unknown>>,
): Promise<SaveResult> {
  const { files } = providersFromEnv();
  const bundle = newRepoKey(appId);
  const target = flueTarget();
  if (!target) throw new ConvexError("Saving is not set up on this server");
  const response = await fetch(`${target.url}/jobs/micro-app-save`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(target.token ? { Authorization: `Bearer ${target.token}` } : {}) },
    body: JSON.stringify(await job(await files.presignPut({ key: bundle, contentType: "application/octet-stream" }))),
    signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
  }).catch(() => null);
  if (!response?.ok) throw new ConvexError(`${PRODUCT_NAME} could not check this version just now. Try again in a minute.`);
  const checked = (await response.json()) as Checked | { refused: "missing" } | { refused: "check"; why: string };
  if ("refused" in checked) return checked;
  const result: SaveResult = await ctx.runMutation(internal.microApps.localWork.record, {
    appId,
    parent,
    commit: checked.commit,
    files: checked.files,
    // As Flue read them; checked by the mutation's own validators.
    neededSecrets: checked.neededSecrets as never,
    jobs: checked.jobs as never,
    webhooks: checked.webhooks as never,
    readme: checked.readme,
    bundle,
    ...about,
  });
  // Not the app's after all: someone saved while this one was checked.
  if ("refused" in result) await files.deletePlatformObject({ key: bundle }).catch(() => undefined);
  return result;
}

export const record = internalMutation({
  args: {
    appId: v.id("microApps"),
    parent: v.union(v.string(), v.null()),
    commit: v.string(),
    message: v.string(),
    by: v.optional(v.string()),
    files: v.array(v.string()),
    bundle: v.string(),
    ...versionFields,
  },
  handler: async (ctx, { appId, commit, ...version }): Promise<SaveResult> => {
    // Asked again: the person may have lost the app while it was checked.
    const found = await managed(ctx, appId);
    if (!found) return { refused: "gone" };
    const result = await saveVersion(ctx, found.app, found.session, { ...version, sha: commit });
    // The app exists now: its description is not a first message any more.
    if ("ok" in result && found.session.pendingPrompt) await ctx.db.patch(found.session._id, { pendingPrompt: undefined });
    return result;
  },
});

/** Where a picture of the app on this Mac goes, to be its cover; null when the app is gone. */
export const coverUpload = mutation({
  args: { appId: v.id("microApps") },
  returns: v.union(v.string(), v.null()),
  handler: async (ctx, { appId }): Promise<string | null> => ((await managed(ctx, appId)) ? await ctx.storage.generateUploadUrl() : null),
});

export const setCover = mutation({
  args: { appId: v.id("microApps"), commit: v.string(), storageId: v.id("_storage") },
  returns: v.union(v.object({ ok: v.literal(true) }), gone),
  handler: async (ctx, { appId, commit, storageId }): Promise<{ ok: true } | Gone> => {
    const found = await managed(ctx, appId);
    if (!found) return { refused: "gone" };
    await keepCover(ctx, found.app, { storageId, commit });
    return { ok: true };
  },
});
