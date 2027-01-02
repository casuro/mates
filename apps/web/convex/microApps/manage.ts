import { ConvexError, v } from "convex/values";
import { action, internalQuery, mutation, query } from "../_generated/server";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import type { Doc, Id } from "../_generated/dataModel";
import { internal } from "../_generated/api";
import { requireServerSecret } from "../lib/serverSecret";
import { appsDomain, isAppManager, spaceHost } from "./access";
import { pauseApp, resumeApp, setCoverPage } from "./apps";
import { microAppsEnabled } from "./flag";
import { playbookOfApp, saveAsPlaybook, takeOffShelf } from "./playbooks";
import { changeVisibility } from "./publicApps";
import { startRelease } from "./releases";

// What the builder does to an app for its owner, when the owner asks it
// to in the chat: publish, pause, open to everyone or close, keep a
// playbook of it, choose the page on its cover. Each is the same thing the
// app's pages do (Publish, Settings, Playbook), with the same rules.
//
// The server secret says one of our servers is calling, not for whom
// (builder.ts). So each of these acts for the person the builder's
// conversation belongs to, and only while that person may still manage
// the app: a builder cannot do for someone what they could not do
// themselves.
//
// Each of these except the cover is also refused while the builder works on
// something a mate asked for on its own (the session's `unprompted`,
// mateAsks.ts): a mate misled by a page or a mail cannot have the builder do
// what it may not do itself (Flue, app-tools.ts manage_app).

type Ctx = Pick<QueryCtx, "db">;

export async function forOwner(ctx: QueryCtx | MutationCtx, secret: string, sessionId: Id<"microAppSessions">) {
  requireServerSecret(secret);
  const session = await ctx.db.get(sessionId);
  if (!session) throw new ConvexError("Session not found");
  const app = await ctx.db.get(session.appId);
  if (!app || app.status === "deleted" || !microAppsEnabled(app.organizationId)) throw new ConvexError("App not found");
  const user = await ctx.db.get(session.createdBy);
  if (!user || !(await isAppManager(ctx, app, user._id))) {
    throw new ConvexError("The person this conversation belongs to can no longer manage this app");
  }
  return { session, app, user };
}

/** forOwner, for what only the owner's own asking may start. */
async function askedByOwner(ctx: QueryCtx | MutationCtx, secret: string, sessionId: Id<"microAppSessions">) {
  const found = await forOwner(ctx, secret, sessionId);
  if (found.session.unprompted) {
    throw new ConvexError(
      "This needs the owner's own message, and this work was not started by one. Say in your answer what you would do, so they can ask for it",
    );
  }
  return found;
}

const address = (app: Doc<"microApps">): string | null => {
  const domain = appsDomain();
  return domain ? `https://${spaceHost(app.slug, "live", domain)}` : null;
};

async function latestRelease(ctx: Ctx, appId: Id<"microApps">) {
  return await ctx.db
    .query("microAppReleases")
    .withIndex("by_app_number", (q) => q.eq("appId", appId))
    .order("desc")
    .first();
}

/** Where the app stands: what is published, who can open it, its playbook, its cover. */
export const status = query({
  args: { secret: v.string(), sessionId: v.id("microAppSessions") },
  handler: async (ctx, { secret, sessionId }) => {
    const { session, app } = await forOwner(ctx, secret, sessionId);
    const live = app.liveReleaseId ? await ctx.db.get(app.liveReleaseId) : null;
    const latest = await latestRelease(ctx, app._id);
    const playbook = await playbookOfApp(ctx, app);
    return {
      name: app.name,
      address: address(app),
      status: app.status,
      visibility: app.visibility,
      // Going public waits on a check of the published version.
      publicCheck: app.launch?.state ?? null,
      takenDown: Boolean(app.takenDown),
      savedVersion: session.headCommit ?? null,
      live: live ? { number: live.number, commit: live.commit } : null,
      // The last publish, which may still be going or have failed.
      latestRelease: latest ? { number: latest.number, status: latest.status, error: latest.error ?? null } : null,
      unpublishedChanges: Boolean(session.headCommit && session.headCommit !== live?.commit),
      playbook: playbook
        ? {
            title: playbook.title,
            about: playbook.about,
            visibility: playbook.visibility,
            inLibrary: playbook.published,
            behind: playbook.headCommit !== session.headCommit,
          }
        : null,
      fromPlaybook: Boolean(session.playbook),
      hasReadme: Boolean(app.readme),
      coverPath: app.coverPath ?? "/",
    };
  },
});

/** Publish the latest saved version. A change to what the app keeps is the owner's to accept, on the Publish page. */
export const publish = mutation({
  args: { secret: v.string(), sessionId: v.id("microAppSessions") },
  handler: async (ctx, { secret, sessionId }) => {
    const { session, app, user } = await askedByOwner(ctx, secret, sessionId);
    const live = app.liveReleaseId ? await ctx.db.get(app.liveReleaseId) : null;
    if (live && live.commit === session.headCommit && app.status === "live") {
      return { started: false as const, number: live.number, address: address(app) };
    }
    const latest = await latestRelease(ctx, app._id);
    if (latest && (latest.status === "building" || latest.status === "migrating" || latest.status === "starting")) {
      throw new ConvexError(`Version ${latest.number} is still being published`);
    }
    const { releaseId } = await startRelease(ctx, app, user._id);
    const release = await ctx.db.get(releaseId);
    return { started: true as const, number: release?.number ?? null, address: address(app) };
  },
});

/** Pause closes a live app to visitors; resume opens it again. */
export const setRunning = mutation({
  args: { secret: v.string(), sessionId: v.id("microAppSessions"), running: v.boolean() },
  handler: async (ctx, { secret, sessionId, running }) => {
    const { app } = await askedByOwner(ctx, secret, sessionId);
    if (running) await resumeApp(ctx, app);
    else await pauseApp(ctx, app);
    return null;
  },
});

/** Private at once; public once the published version passes its check. */
export const setVisibility = mutation({
  args: {
    secret: v.string(),
    sessionId: v.id("microAppSessions"),
    visibility: v.union(v.literal("private"), v.literal("public")),
  },
  handler: async (ctx, { secret, sessionId, visibility }) => {
    const { app, user } = await askedByOwner(ctx, secret, sessionId);
    await changeVisibility(ctx, app, user._id, visibility);
    const after = await ctx.db.get(app._id);
    return { visibility: after?.visibility ?? app.visibility, publicCheck: after?.launch?.state ?? null };
  },
});

/** For savePlaybook, an action: who it saves for. */
export const owner = internalQuery({
  args: { secret: v.string(), sessionId: v.id("microAppSessions") },
  handler: async (ctx, { secret, sessionId }) => {
    const { app, user } = await askedByOwner(ctx, secret, sessionId);
    return { appId: app._id, userId: user._id };
  },
});

/** Save the app as a playbook, or bring its playbook up to the latest saved version. */
export const savePlaybook = action({
  args: {
    secret: v.string(),
    sessionId: v.id("microAppSessions"),
    title: v.string(),
    about: v.string(),
    visibility: v.union(v.literal("organization"), v.literal("public")),
  },
  handler: async (ctx, { secret, sessionId, title, about, visibility }): Promise<null> => {
    requireServerSecret(secret);
    const who: { appId: Id<"microApps">; userId: Id<"users"> } = await ctx.runQuery(internal.microApps.manage.owner, {
      secret,
      sessionId,
    });
    await saveAsPlaybook(ctx, { appId: who.appId, title, about, visibility, asUser: who.userId });
    return null;
  },
});

/** Take the app's playbook out of the library; apps started from it keep everything. */
export const removePlaybook = mutation({
  args: { secret: v.string(), sessionId: v.id("microAppSessions") },
  handler: async (ctx, { secret, sessionId }) => {
    const { app } = await askedByOwner(ctx, secret, sessionId);
    return { removed: await takeOffShelf(ctx, app) };
  },
});

/** The page the app's cover is a picture of: a path of the app, "/" for its first page. */
export const setCoverPath = mutation({
  args: { secret: v.string(), sessionId: v.id("microAppSessions"), path: v.string() },
  handler: async (ctx, { secret, sessionId, path }) => {
    const { app } = await forOwner(ctx, secret, sessionId);
    return { path: await setCoverPage(ctx, app, path) };
  },
});
