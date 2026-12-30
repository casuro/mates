import { ConvexError, v } from "convex/values";
import { internalQuery, mutation, query } from "../_generated/server";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import type { Doc, Id } from "../_generated/dataModel";
import { internal } from "../_generated/api";
import { spendBlockedReason } from "../billing/credits";
import { sealForApp } from "../vault/keys";
import { authenticatedUser, requireActiveMember } from "../lib/auth";
import { appManagerOrGone, appsDomain, isAppManager, randomToken, requireAppManager, sha256Hex } from "./access";
import { builderMate, mateFace, pickedMate } from "./builderMate";
import { microAppsEnabled, requireMicroApps } from "./flag";
import { armSchedules, jobsWin } from "./jobs";
import { putSecret, refreshPreviewSoon, space as spaceArg, type Space } from "./secrets";
import { openWebhooks } from "./webhooks";
import { slugFromName, validSlug, withSuffix } from "./slugs";
import { busyWith } from "./turnClaim";
import { PRODUCT_NAME } from "../lib/product";

// An app's row and its life: create, rename, pause, resume, delete, the
// Design step's approval, and what the gateway and the Flue proxy look up.
// Infrastructure is made by provision.ts, releases by releases.ts.

const MAX_NAME = 60;
const MAX_LIST = 200;
const RELEASES_SHOWN = 20;

export function cleanName(name: string): string {
  const trimmed = name.replace(/\s+/g, " ").trim();
  if (!trimmed) throw new ConvexError("An app needs a name");
  if (trimmed.length > MAX_NAME) throw new ConvexError(`An app's name is at most ${MAX_NAME} characters`);
  return trimmed;
}

async function slugTaken(ctx: MutationCtx, slug: string): Promise<boolean> {
  const row = await ctx.db
    .query("microApps")
    .withIndex("by_slug", (q) => q.eq("slug", slug))
    .first();
  return row !== null;
}

/** An unused slug from the name, numbered when the plain one is taken. Deleted apps keep theirs. */
export async function uniqueSlug(ctx: MutationCtx, name: string): Promise<string> {
  const base = slugFromName(name);
  if (!(await slugTaken(ctx, base))) return base;
  for (let n = 2; n < 50; n++) {
    const candidate = withSuffix(base, n);
    if (!(await slugTaken(ctx, candidate))) return candidate;
  }
  // Fifty of the same name: fall back to a random tail.
  const candidate = withSuffix(base, Number.parseInt((await sha256Hex(randomToken())).slice(0, 6), 16));
  if (await slugTaken(ctx, candidate)) throw new ConvexError("Could not find a free address for this app");
  return candidate;
}

export function appUrl(slug: string): string | null {
  const domain = appsDomain();
  return domain ? `https://${slug}.${domain}` : null;
}

/** The app as pages see it: no token hashes, no deploy lease. */
function publicApp(app: Doc<"microApps">) {
  // The tokens' hashes and the deploy lease stay on the server.
  const rest: Partial<Doc<"microApps">> = { ...app };
  delete rest.tokenHash;
  delete rest.previewTokenHash;
  delete rest.deployLease;
  return rest as Omit<Doc<"microApps">, "tokenHash" | "previewTokenHash" | "deployLease">;
}

/**
 * The signed-in person when they may create an app in this account
 *: an active admin or owner of the organization. An app gets a machine, a database and a budget on the
 * account's bill, so a plain member asks an admin.
 */
export async function requireAppCreator(ctx: QueryCtx | MutationCtx, organizationId: Id<"organizations">) {
  const { user, membership } = await requireActiveMember(ctx, organizationId);
  const organization = await ctx.db.get(organizationId);
  if (!organization) throw new ConvexError("Not authorized for this account");
  if (membership.role !== "admin" && membership.role !== "owner") throw new ConvexError("Only an admin of this account can create an app");
  return user;
}

/**
 * A new platform token for one space: its sha256 on the app (the field
 * that space's lookup reads) and its value, encrypted, as that space's
 * CASURO_APP_TOKEN. Each space has its own token, so the one in the
 * builder's sandbox can never spend as the live app.
 */
async function mintToken(ctx: MutationCtx, appId: Id<"microApps">, which: Space): Promise<void> {
  const token = randomToken();
  const hash = await sha256Hex(token);
  await ctx.db.patch(appId, which === "live" ? { tokenHash: hash } : { previewTokenHash: hash });
  await putSecret(ctx, { appId, space: which, name: "CASURO_APP_TOKEN", cipher: await sealForApp(ctx, appId, token), source: "platform" });
}

export const list = query({
  args: { organizationId: v.id("organizations") },
  handler: async (ctx, { organizationId }) => {
    requireMicroApps(organizationId);
    const { user } = await requireActiveMember(ctx, organizationId);
    const apps = await ctx.db
      .query("microApps")
      .withIndex("by_organization", (q) => q.eq("organizationId", organizationId))
      .order("desc")
      .take(MAX_LIST);
    const out = [];
    for (const app of apps) {
      if (app.status === "deleted") continue;
      const live = app.liveReleaseId ? await ctx.db.get(app.liveReleaseId) : null;
      const session = app.sessionId ? await ctx.db.get(app.sessionId) : null;
      const built = Boolean(session?.headCommit);
      out.push({
        _id: app._id,
        name: app.name,
        slug: app.slug,
        status: app.status,
        visibility: app.visibility,
        updatedAt: app.updatedAt,
        liveReleaseNumber: live?.number ?? null,
        // A cover from before the first saved version is of the bare starter.
        coverUrl: built ? (app.cover?.url ?? null) : null,
        // Whether the person asking made it: the phone lists only those.
        mine: app.createdBy === user._id,
        // Where its builder works, and which app of the asker's Mac it is
        // (localWork.ts): the Mac puts the two copies together by them.
        host: app.host ?? "dynamic",
        clientId: app.createdBy === user._id ? (app.clientId ?? null) : null,
        // Where people open it, while it is live.
        url: app.status === "live" ? appUrl(app.slug) : null,
      });
    }
    return out;
  },
});

export const get = query({
  args: { appId: v.id("microApps") },
  handler: async (ctx, { appId }) => {
    const managed = await appManagerOrGone(ctx, appId);
    if (!managed) return null;
    const { app } = managed;
    const session = app.sessionId ? await ctx.db.get(app.sessionId) : null;
    const releases = await ctx.db
      .query("microAppReleases")
      .withIndex("by_app_number", (q) => q.eq("appId", appId))
      .order("desc")
      .take(RELEASES_SHOWN);
    // The face the builder wears in this app's chat, when it works as a mate.
    const mate = session ? await mateFace(ctx, await builderMate(ctx, session)) : null;
    // Whether this account has put the app on the shelf as a playbook
    // (playbooks.ts): the page marks it and its menu manages it.
    const made = await ctx.db
      .query("microAppPlaybooks")
      .withIndex("by_source", (q) => q.eq("sourceAppId", appId))
      .take(10);
    const isPlaybook = made.some((p) => p.published && p.organizationId === app.organizationId);
    // What the gateway opens in each space, by its own rule (webhooks.ts),
    // for the Publish page's Webhooks tab.
    const live = app.liveReleaseId ? await ctx.db.get(app.liveReleaseId) : null;
    const webhooks = { live: openWebhooks(app, "live", live), preview: openWebhooks(app, "preview", null) };
    return { app: publicApp(app), session, releases, url: appUrl(app.slug), mate, isPlaybook, webhooks };
  },
});

/**
 * The most apps one person may have at once (deleted ones do not count),
 * from MICRO_APPS_MAX_PER_PERSON; unset means no limit. Each app holds a
 * machine, a database and a bucket.
 */
export function maxAppsPerPerson(env: Record<string, string | undefined> = process.env): number | null {
  const raw = env.MICRO_APPS_MAX_PER_PERSON?.trim();
  if (!raw) return null;
  const n = Number(raw);
  return Number.isInteger(n) && n >= 0 ? n : null;
}

/** Whether an organization's apps are outside that limit: MICRO_APPS_UNCAPPED_ORGS, ids separated by commas. */
export function appsUncapped(organizationId: Id<"organizations">, env: Record<string, string | undefined> = process.env): boolean {
  return (env.MICRO_APPS_UNCAPPED_ORGS ?? "").split(",").some((id) => id.trim() === organizationId);
}

async function requireRoomForAnotherApp(ctx: MutationCtx, userId: Id<"users">, organizationId: Id<"organizations">): Promise<void> {
  const max = maxAppsPerPerson();
  if (max === null || appsUncapped(organizationId)) return;
  // One person's apps are few, deleted ones included.
  const mine = (
    await ctx.db
      .query("microApps")
      .withIndex("by_creator", (q) => q.eq("createdBy", userId))
      .collect()
  ).filter((app) => app.status !== "deleted");
  if (mine.length >= max) {
    throw new ConvexError(
      `You have ${mine.length} apps, the most one person can have for now. Delete one in its Settings to make another.`,
    );
  }
}

/**
 * A new app in an account: its row, its builder session, a platform token
 * per space (Convex keeps their sha256; the values only encrypted, for the
 * machine and the sandbox) and a gateway secret per space; then
 * provisioning runs in the background.
 */
/**
 * An app's rows, its two spaces' tokens and gateway secrets, and its
 * provisioning, for someone already allowed to create it (create, and the
 * round trip's script in roundtrip.ts).
 */
export async function createAppRecords(
  ctx: MutationCtx,
  {
    organizationId,
    userId,
    name,
    prompt,
    mateId,
    host,
    clientId,
  }: {
    organizationId: Id<"organizations">;
    userId: Id<"users">;
    name: string;
    prompt?: string;
    mateId?: Id<"mates">;
    host?: Doc<"microApps">["host"];
    clientId?: string;
  },
): Promise<{ appId: Id<"microApps">; sessionId: Id<"microAppSessions"> }> {
    await requireRoomForAnotherApp(ctx, userId, organizationId);
    const clean = cleanName(name);
    const slug = await uniqueSlug(ctx, clean);
    if (!validSlug(slug)) throw new ConvexError("Could not make an address from that name");

    const now = Date.now();
    const appId = await ctx.db.insert("microApps", {
      organizationId,
      createdBy: userId,
      name: clean,
      slug,
      status: "draft",
      visibility: "private",
      // Replaced at once by mintToken; a hash no token has until then.
      tokenHash: await sha256Hex(randomToken()),
      repo: { kind: "casuro", key: "" },
      ...(host ? { host } : {}),
      ...(clientId ? { clientId } : {}),
      createdAt: now,
      updatedAt: now,
    });
    const sessionId = await ctx.db.insert("microAppSessions", {
      appId,
      organizationId,
      createdBy: userId,
      // The builder builds from the first message; the stage stays in the
      // schema for apps made before, which the builder treats the same.
      stage: "build",
      ...(prompt?.trim() ? { pendingPrompt: prompt.trim().slice(0, MAX_PROMPT) } : {}),
      ...(mateId ? { mateId } : {}),
      createdAt: now,
      updatedAt: now,
    });
    await ctx.db.patch(appId, { sessionId, repo: { kind: "casuro", key: `_platform/repos/${appId}.bundle` } });

    // Each space has its own token and its own gateway secret, so nothing
    // the preview sandbox holds opens or spends as the live app.
    for (const space of ["live", "preview"] as const) {
      await mintToken(ctx, appId, space);
      await putSecret(ctx, {
        appId,
        space,
        name: "CASURO_GATEWAY_SECRET",
        cipher: await sealForApp(ctx, appId, randomToken()),
        source: "platform",
      });
    }
    await ctx.scheduler.runAfter(0, internal.microApps.provision.run, { appId });
    return { appId, sessionId };
}

/**
 * Deleted at once for every reader (the gateway answers 404). Its builder,
 * machine, database and files go in the background (provision.ts,
 * teardown); its releases, commits and chat stay as a record.
 */
export async function removeApp(ctx: MutationCtx, app: Doc<"microApps">): Promise<void> {
  if (app.cover) await ctx.storage.delete(app.cover.storageId).catch(() => undefined);
  const now = Date.now();
  await ctx.db.patch(app._id, { status: "deleted", cover: undefined, deletedAt: now, teardownAt: now, updatedAt: now });
  await ctx.scheduler.runAfter(0, internal.microApps.provision.teardown, { appId: app._id });
  // Its schedules and job runs go with it.
  await ctx.scheduler.runAfter(0, internal.microApps.jobs.dropForApp, { appId: app._id });
}

/** As long as a first message from the Apps page may be. */
export const MAX_PROMPT = 4000;

export const create = mutation({
  args: {
    organizationId: v.id("organizations"),
    name: v.string(),
    // What the app is for, as typed on the Apps page: the builder's first message.
    prompt: v.optional(v.string()),
    // The maker's own mate, for the builder to work as (builderMate.ts).
    mateId: v.optional(v.id("mates")),
  },
  handler: async (
    ctx,
    { organizationId, name, prompt, mateId },
  ): Promise<{ appId: Id<"microApps">; sessionId: Id<"microAppSessions"> }> => {
    requireMicroApps(organizationId);
    const user = await requireAppCreator(ctx, organizationId);
    if (mateId) await pickedMate(ctx, mateId, organizationId, user._id);
    return await createAppRecords(ctx, { organizationId, userId: user._id, name, prompt, mateId });
  },
});

/**
 * The description an app was created with, taken once: the builder's chat
 * sends it as the first message, and it is cleared in the same step so a
 * second tab, or a reload, does not send it again.
 */
export const takePendingPrompt = mutation({
  args: { appId: v.id("microApps") },
  handler: async (ctx, { appId }): Promise<string | null> => {
    const { app } = await requireAppManager(ctx, appId);
    const session = app.sessionId ? await ctx.db.get(app.sessionId) : null;
    const prompt = session?.pendingPrompt;
    if (!session || !prompt) return null;
    // Being built on a Mac already: the prompt was asked there.
    if (busyWith(session, { by: "cloud" })) return null;
    await ctx.db.patch(session._id, { pendingPrompt: undefined });
    return prompt;
  },
});

/**
 * A new platform token for one space, the old one dead at once. The live
 * machine gets it by a redeploy; the preview sandbox reads its variables
 * again on the builder's next turn.
 */
export const rotateToken = mutation({
  args: { appId: v.id("microApps"), space: spaceArg },
  handler: async (ctx, { appId, space }) => {
    const { app } = await requireAppManager(ctx, appId);
    await mintToken(ctx, appId, space);
    if (space === "live" && app.liveReleaseId && app.status === "live") {
      await ctx.scheduler.runAfter(0, internal.microApps.releases.redeploy, { appId });
    }
    if (space === "preview") await refreshPreviewSoon(ctx, app);
    await ctx.db.patch(appId, { updatedAt: Date.now() });
    return null;
  },
});

export const rename = mutation({
  args: { appId: v.id("microApps"), name: v.string() },
  handler: async (ctx, { appId, name }) => {
    await requireAppManager(ctx, appId);
    // The slug stays: it is the address people already have.
    await ctx.db.patch(appId, { name: cleanName(name), updatedAt: Date.now() });
    return null;
  },
});

/** Closes a live app to visitors until it is resumed; nothing is lost. */
export async function pauseApp(ctx: MutationCtx, app: Doc<"microApps">): Promise<void> {
  if (app.status !== "live") throw new ConvexError("Only a live app can be paused");
  await ctx.db.patch(app._id, { status: "paused", updatedAt: Date.now() });
  // No schedule runs while paused; enqueued jobs wait for the resume.
  await armSchedules(ctx, app._id);
  // Stopped with autostart off, so a request cannot wake it.
  await ctx.scheduler.runAfter(0, internal.microApps.releases.pauseMachine, { appId: app._id });
}

/** Opens a paused app again. */
export async function resumeApp(ctx: MutationCtx, app: Doc<"microApps">): Promise<void> {
  if (app.status !== "paused") throw new ConvexError("This app is not paused");
  if (app.takenDown) throw new ConvexError(`This app was taken down by ${PRODUCT_NAME} and cannot be resumed`);
  await ctx.db.patch(app._id, { status: app.liveReleaseId ? "live" : "draft", updatedAt: Date.now() });
  // Its schedules again, and the jobs that waited while it was paused.
  await armSchedules(ctx, app._id, { wake: true });
  // A full redeploy rather than a start, so the machine comes back with
  // the secrets and bucket keys of now, not of when it was paused.
  if (app.liveReleaseId) await ctx.scheduler.runAfter(0, internal.microApps.releases.redeploy, { appId: app._id });
}

/** The page of the app its cover is a picture of; "/" is its first. */
export async function setCoverPage(ctx: MutationCtx, app: Doc<"microApps">, path: string): Promise<string> {
  const clean = path.trim();
  if (!/^\/[A-Za-z0-9\-._~%/]*$/.test(clean) || clean.startsWith("//") || clean.length > 200) {
    throw new ConvexError("A cover's page is a path of the app, like /careers");
  }
  await ctx.db.patch(app._id, { coverPath: clean === "/" ? undefined : clean, updatedAt: Date.now() });
  return clean;
}

export const pause = mutation({
  args: { appId: v.id("microApps") },
  handler: async (ctx, { appId }) => {
    const { app } = await requireAppManager(ctx, appId);
    await pauseApp(ctx, app);
    return null;
  },
});

export const resume = mutation({
  args: { appId: v.id("microApps") },
  handler: async (ctx, { appId }) => {
    const { app } = await requireAppManager(ctx, appId);
    await resumeApp(ctx, app);
    return null;
  },
});

/**
 * Runs provisioning again after it failed. Nothing retries on its own
 * (provision.ts), so the page offers this beside the error; run finishes
 * whatever an earlier attempt left half made.
 */
export const retrySetup = mutation({
  args: { appId: v.id("microApps") },
  handler: async (ctx, { appId }) => {
    const { app } = await requireAppManager(ctx, appId);
    if (app.status === "deleted") throw new ConvexError("This app was deleted");
    if (!app.provisionError) throw new ConvexError("This app's setup has not failed");
    await ctx.scheduler.runAfter(0, internal.microApps.provision.run, { appId });
    return null;
  },
});

export const remove = mutation({
  args: { appId: v.id("microApps") },
  handler: async (ctx, { appId }) => {
    const { app } = await requireAppManager(ctx, appId);
    await removeApp(ctx, app);
    return null;
  },
});

/** A page of the builder's commits, newest first. */
export const commits = query({
  args: { appId: v.id("microApps"), cursor: v.optional(v.union(v.string(), v.null())) },
  handler: async (ctx, { appId, cursor }) => {
    await requireAppManager(ctx, appId);
    return await ctx.db
      .query("microAppCommits")
      .withIndex("by_app_at", (q) => q.eq("appId", appId))
      .order("desc")
      .paginate({ numItems: 30, cursor: cursor ?? null });
  },
});

/**
 * For the web app's proxy in front of the Flue app builder
 * (/api/flue/apps/<sessionId>): the conversation, which is the session id,
 * and the seed its first turn starts from; null when the caller may not
 * use the session. Never throws, so a bad id is a 403 there.
 */
/** The person and the app's builder session, for someone who may manage the app; null otherwise. */
async function managerOfSession(ctx: QueryCtx | MutationCtx, sessionId: Id<"microAppSessions">) {
  const session = await ctx.db.get(sessionId);
  if (!session) return null;
  const app = await ctx.db.get(session.appId);
  if (!app || app.status === "deleted" || app.sessionId !== sessionId || !microAppsEnabled(app.organizationId)) return null;
  let user: Doc<"users">;
  try {
    user = await authenticatedUser(ctx);
  } catch {
    return null;
  }
  if (!(await isAppManager(ctx, app, user._id))) return null;
  return { session, app, user };
}

/** The signed-in person sent this message to the app's builder (api/flue/apps, once Flue admitted it). */
export const recordSender = mutation({
  args: { sessionId: v.id("microAppSessions"), submissionId: v.string(), unprompted: v.optional(v.boolean()) },
  handler: async (ctx, { sessionId, submissionId, unprompted }) => {
    const found = await managerOfSession(ctx, sessionId);
    if (!found) throw new ConvexError("Not authorized");
    await ctx.db.patch(sessionId, { unprompted: unprompted ? true : undefined });
    const recorded = await ctx.db
      .query("microAppMessageSenders")
      .withIndex("by_session_submission", (q) => q.eq("sessionId", sessionId).eq("submissionId", submissionId))
      .first();
    if (!recorded) await ctx.db.insert("microAppMessageSenders", { sessionId, submissionId, userId: found.user._id });
    return null;
  },
});

/**
 * A mate on the signed-in person's Mac is about to send the app's builder
 * something they did not ask it for (api/flue/apps): said before it is sent,
 * and again by recordSender. What it holds the builder to is in manage.ts.
 */
export const unpromptedLeaving = mutation({
  args: { sessionId: v.id("microAppSessions") },
  handler: async (ctx, { sessionId }) => {
    if (!(await managerOfSession(ctx, sessionId))) throw new ConvexError("Not authorized");
    await ctx.db.patch(sessionId, { unprompted: true });
    return null;
  },
});

/**
 * Who sent the builder's messages, by submission, for the chat to put a
 * name and face on each; and who started the conversation, for messages
 * sent before senders were kept.
 */
export const messageSenders = query({
  args: { sessionId: v.id("microAppSessions") },
  handler: async (ctx, { sessionId }) => {
    const found = await managerOfSession(ctx, sessionId);
    if (!found) return null;
    const rows = await ctx.db
      .query("microAppMessageSenders")
      .withIndex("by_session_submission", (q) => q.eq("sessionId", sessionId))
      .take(2000);
    const people = new Map<Id<"users">, { name: string; imageUrl?: string }>();
    const person = async (userId: Id<"users">) => {
      const known = people.get(userId);
      if (known) return known;
      const user = await ctx.db.get(userId);
      const name = [user?.firstName, user?.lastName].filter(Boolean).join(" ").trim() || user?.email || "Someone";
      const entry = { name, ...(user?.imageUrl ? { imageUrl: user.imageUrl } : {}) };
      people.set(userId, entry);
      return entry;
    };
    const bySubmission: Record<string, { name: string; imageUrl?: string }> = {};
    for (const row of rows) bySubmission[row.submissionId] = await person(row.userId);
    return { bySubmission, creator: await person(found.session.createdBy) };
  },
});

export const proxyTarget = query({
  args: { sessionId: v.string() },
  handler: async (ctx, { sessionId }) => {
    const id = ctx.db.normalizeId("microAppSessions", sessionId);
    if (!id) return null;
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) return null;
    const session = await ctx.db.get(id);
    if (!session) return null;
    const app = await ctx.db.get(session.appId);
    if (!app || app.status === "deleted" || app.sessionId !== id) return null;
    if (!microAppsEnabled(app.organizationId)) return null;
    let user: Doc<"users">;
    try {
      user = await authenticatedUser(ctx);
    } catch {
      return null;
    }
    if (!(await isAppManager(ctx, app, user._id))) return null;
    // Being worked on from a Mac: a message would start a second builder on it.
    const busy = busyWith(session, { by: "cloud" });
    return { conversationId: id as string, seed: builderSeed(app, session, user), ...(busy ? { busyWith: busy.by } : {}) };
  },
});

function builderSeed(app: Doc<"microApps">, session: Doc<"microAppSessions">, user: Doc<"users">) {
  return {
    appId: app._id,
    sessionId: session._id,
    organizationId: app.organizationId,
    name: app.name,
    slug: app.slug,
    stage: session.stage,
    // The person sending, for the co-author line on the turn's commit
    //; Flue falls back to the app's requester without it.
    sender: { name: [user.firstName, user.lastName].filter(Boolean).join(" ") || null, email: user.email },
  };
}

/** The same seed for a mate's message (mateAsks.ts), while the mate's owner may still manage the app. */
export const seedForMate = internalQuery({
  args: { sessionId: v.id("microAppSessions"), mateId: v.id("mates") },
  handler: async (ctx, { sessionId, mateId }) => {
    const session = await ctx.db.get(sessionId);
    const mate = await ctx.db.get(mateId);
    if (!session || !mate || session.organizationId !== mate.organizationId) return null;
    const app = await ctx.db.get(session.appId);
    const user = await ctx.db.get(mate.ownerId);
    if (!app || !user || app.status === "deleted" || !microAppsEnabled(app.organizationId)) return null;
    return (await isAppManager(ctx, app, user._id)) ? builderSeed(app, session, user) : null;
  },
});

// Who a voice call with an app's builder is for (mates/voice.ts openForApp):
// the signed-in person, if they may manage the app, the organization that
// pays, and why it may not go ahead.
export const voiceCaller = internalQuery({
  args: { appId: v.id("microApps") },
  handler: async (ctx, { appId }) => {
    const managed = await appManagerOrGone(ctx, appId);
    if (!managed) return null;
    const userId = managed.user._id;
    const { organizationId } = managed.app;
    const blocked = await spendBlockedReason(ctx, organizationId, userId);
    return { userId, organizationId, ...(blocked ? { blocked } : {}) };
  },
});

/**
 * What the gateway needs to route a host (http.ts, GET route): null for an
 * unknown or deleted app, or one whose account no longer has Apps. The
 * gateway secret comes encrypted; http.ts decrypts it for the response.
 */
export const routeForGateway = internalQuery({
  args: { slug: v.string() },
  handler: async (ctx, { slug }) => {
    const app = await ctx.db
      .query("microApps")
      .withIndex("by_slug", (q) => q.eq("slug", slug))
      .unique();
    if (!app || app.status === "deleted") return null;
    if (!microAppsEnabled(app.organizationId)) return null;
    const secret = await ctx.db
      .query("microAppSecrets")
      .withIndex("by_app_space_name", (q) =>
        q.eq("appId", app._id).eq("space", "live").eq("name", "CASURO_GATEWAY_SECRET")
      )
      .unique();
    if (!secret) return null;
    const live = app.liveReleaseId ? await ctx.db.get(app.liveReleaseId) : null;
    return {
      appId: app._id,
      name: app.name,
      status: app.status,
      visibility: app.visibility,
      takenDown: Boolean(app.takenDown),
      origin: app.infra?.machine.url ?? null,
      releaseNumber: live?.number ?? null,
      gatewaySecretCipher: secret.cipher,
      // The live release's job routes: the gateway lets only Casuro's clock call them.
      jobPaths: (live?.jobs ?? []).map((job) => job.path),
      webhooks: jobsWin(openWebhooks(app, "live", live), live?.jobs ?? []),
    };
  },
});
