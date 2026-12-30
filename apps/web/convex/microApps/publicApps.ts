import { ConvexError, v } from "convex/values";
import { action, internalAction, internalMutation, internalQuery, mutation, query } from "../_generated/server";
import type { MutationCtx } from "../_generated/server";
import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { requireServerSecret } from "../lib/serverSecret";
import { flueTarget } from "../mates/routines";
import { appManagerOrGone, requireAppManager } from "./access";
import { armSchedules } from "./jobs";
import { launchDecided } from "./mateAsks";
import { providersFromEnv } from "./providers";

// Public apps. An app opens to anyone only after its published version
// passes a safety check: a model reads its source and a picture of it,
// looking for a look-alike sign-in page, password or card fields, an
// impersonated brand, or anything else built to deceive or harm (Flue's
// /jobs/micro-app-launch-check). A pass makes it public; a doubt waits for
// a person at Casuro (reviewLaunch).
// Every update of a public app is checked again, and a doubt then takes it
// back to private until someone has looked.
//
// Visitors report an app from its /_casuro/report page (the gateway); a
// report is kept here for Casuro to read, and takeDown closes the app to
// everyone with a page saying why.

const MAX_REASONS = 8;
const MAX_REASON_CHARS = 400;
const MAX_DETAILS = 2000;

/** Starts the check of the version that is live now; the app stays as it is until it answers. */
async function startCheck(ctx: MutationCtx, app: Doc<"microApps">, requestedBy?: Id<"users">): Promise<void> {
  const live = app.liveReleaseId ? await ctx.db.get(app.liveReleaseId) : null;
  if (!live) throw new ConvexError("Publish the app first: the published version is what is checked");
  await ctx.db.patch(app._id, {
    launch: { state: "checking", commit: live.commit, at: Date.now(), ...(requestedBy ? { requestedBy } : {}) },
    updatedAt: Date.now(),
  });
  await ctx.scheduler.runAfter(0, internal.microApps.publicApps.runCheck, { appId: app._id, commit: live.commit });
}

/** Private at once; public once the check passes. */
export async function changeVisibility(
  ctx: MutationCtx,
  app: Doc<"microApps">,
  userId: Id<"users">,
  visibility: "private" | "public",
): Promise<void> {
  if (visibility === "private") {
    await ctx.db.patch(app._id, { visibility: "private", launch: undefined, updatedAt: Date.now() });
    return;
  }
  if (app.takenDown) throw new ConvexError("This app was taken down and cannot be made public");
  if (app.visibility === "public" || app.launch?.state === "checking") return;
  await startCheck(ctx, app, userId);
}

export const setVisibility = mutation({
  args: { appId: v.id("microApps"), visibility: v.union(v.literal("private"), v.literal("public")) },
  handler: async (ctx, { appId, visibility }) => {
    const { app, user } = await requireAppManager(ctx, appId);
    await changeVisibility(ctx, app, user._id, visibility);
    return null;
  },
});

/** A release went live (releases.markLive): a public app's new version is checked again. */
export async function checkAgainIfPublic(ctx: MutationCtx, appId: Id<"microApps">): Promise<void> {
  const app = await ctx.db.get(appId);
  if (app?.visibility === "public") await startCheck(ctx, app);
}

/** Asks Flue to run the check; it answers at once and reports through reportCheck. */
export const runCheck = internalAction({
  args: { appId: v.id("microApps"), commit: v.string() },
  handler: async (ctx, { appId, commit }): Promise<null> => {
    const target = flueTarget();
    let problem: string | null = null;
    if (!target) problem = "The checking service is not configured";
    else {
      try {
        const res = await fetch(`${target.url}/jobs/micro-app-launch-check`, {
          method: "POST",
          headers: { "Content-Type": "application/json", ...(target.token ? { Authorization: `Bearer ${target.token}` } : {}) },
          body: JSON.stringify({ appId, commit }),
        });
        if (!res.ok) problem = `The check did not start (HTTP ${res.status})`;
      } catch (error) {
        problem = `The check did not start: ${error instanceof Error ? error.message : String(error)}`;
      }
    }
    // A check that cannot run is not a pass: a person looks instead.
    if (problem) await ctx.runMutation(internal.microApps.publicApps.settle, { appId, commit, verdict: "doubt", reasons: [problem] });
    return null;
  },
});

/** What the check reads: the app's name, its code at the commit, and a picture of it. */
export const checkContext = action({
  args: { secret: v.string(), appId: v.id("microApps"), commit: v.string() },
  handler: async (ctx, { secret, appId, commit }): Promise<{ name: string; repoUrl: string; coverUrl: string | null }> => {
    requireServerSecret(secret);
    const app: Doc<"microApps"> | null = await ctx.runQuery(internal.microApps.publicApps.appRow, { appId });
    if (!app || app.status === "deleted") throw new ConvexError("App not found");
    if (app.launch?.commit !== commit) throw new ConvexError("This check is no longer wanted");
    const repoUrl = await providersFromEnv().files.presignGet({ key: app.repo.key });
    return { name: app.name, repoUrl, coverUrl: app.cover?.url ?? null };
  },
});

export const appRow = internalQuery({
  args: { appId: v.id("microApps") },
  handler: async (ctx, { appId }) => await ctx.db.get(appId),
});

const verdict = v.union(v.literal("pass"), v.literal("doubt"));

/** Flue's answer. */
export const reportCheck = mutation({
  args: { secret: v.string(), appId: v.id("microApps"), commit: v.string(), verdict, reasons: v.array(v.string()) },
  handler: async (ctx, { secret, ...result }) => {
    requireServerSecret(secret);
    await settleCheck(ctx, result);
    return null;
  },
});

export const settle = internalMutation({
  args: { appId: v.id("microApps"), commit: v.string(), verdict, reasons: v.array(v.string()) },
  handler: async (ctx, result) => {
    await settleCheck(ctx, result);
    return null;
  },
});

async function settleCheck(
  ctx: MutationCtx,
  { appId, commit, verdict, reasons }: { appId: Id<"microApps">; commit: string; verdict: "pass" | "doubt"; reasons: string[] },
): Promise<void> {
  const app = await ctx.db.get(appId);
  // An answer for a check since replaced or withdrawn changes nothing.
  if (!app || app.status === "deleted" || app.launch?.state !== "checking" || app.launch.commit !== commit) return;
  const kept = reasons.slice(0, MAX_REASONS).map((r) => r.slice(0, MAX_REASON_CHARS));
  const passed = verdict === "pass" && !app.takenDown;
  await ctx.db.patch(appId, {
    launch: {
      ...app.launch,
      state: passed ? "passed" : "review",
      reasons: kept,
      at: Date.now(),
    },
    visibility: passed ? "public" : "private",
    updatedAt: Date.now(),
  });
  await launchDecided(ctx, appId);
}

/** A person at Casuro decides an app waiting for review (`npx convex run`). */
export const reviewLaunch = internalMutation({
  args: { appId: v.id("microApps"), approve: v.boolean(), note: v.optional(v.string()) },
  handler: async (ctx, { appId, approve, note }) => {
    const app = await ctx.db.get(appId);
    if (!app?.launch) throw new ConvexError("This app has not asked to be public");
    await ctx.db.patch(appId, {
      launch: { ...app.launch, state: approve ? "passed" : "refused", ...(note ? { reasons: [note] } : {}), at: Date.now() },
      visibility: approve && !app.takenDown ? "public" : "private",
      updatedAt: Date.now(),
    });
    await launchDecided(ctx, appId);
    return null;
  },
});

/** Apps waiting for a person, oldest first (`npx convex run microApps/publicApps:waiting`). */
export const waiting = internalQuery({
  args: {},
  handler: async (ctx) => {
    // Apps are few next to everything else; the newest thousand are read.
    const apps = await ctx.db.query("microApps").order("desc").take(1000);
    return apps
      .flatMap((app) =>
        app.launch?.state === "review" && app.status !== "deleted"
          ? [{ appId: app._id, name: app.name, slug: app.slug, reasons: app.launch.reasons ?? [], at: app.launch.at }]
          : [],
      )
      .sort((a, b) => a.at - b.at);
  },
});

// ---------------------------------------------------------------------------
// Reports and takedown

export const reportReason = v.union(v.literal("phishing"), v.literal("spam"), v.literal("illegal"), v.literal("other"));

/** A visitor's report, from the gateway (http.ts, POST /api/micro-apps/report). */
export const recordReport = internalMutation({
  args: { appId: v.id("microApps"), reason: reportReason, details: v.optional(v.string()), contact: v.optional(v.string()) },
  handler: async (ctx, { appId, reason, details, contact }) => {
    const app = await ctx.db.get(appId);
    if (!app || app.status === "deleted") return null;
    await ctx.db.insert("microAppReports", {
      appId,
      reason,
      ...(details?.trim() ? { details: details.trim().slice(0, MAX_DETAILS) } : {}),
      ...(contact?.trim() ? { contact: contact.trim().slice(0, 200) } : {}),
      status: "open",
      createdAt: Date.now(),
    });
    return null;
  },
});

/** Open reports, newest first (`npx convex run microApps/publicApps:openReports`). */
export const openReports = internalQuery({
  args: {},
  handler: async (ctx) => {
    const reports = await ctx.db
      .query("microAppReports")
      .withIndex("by_status", (q) => q.eq("status", "open"))
      .order("desc")
      .take(100);
    return await Promise.all(
      reports.map(async (r) => {
        const app = await ctx.db.get(r.appId);
        return { reportId: r._id, app: app?.name ?? null, slug: app?.slug ?? null, reason: r.reason, details: r.details ?? null, at: r.createdAt };
      }),
    );
  },
});

/** Closes an app to everyone (`npx convex run microApps/publicApps:takeDown`). */
export const takeDown = internalMutation({
  args: { appId: v.id("microApps"), reason: v.string() },
  handler: async (ctx, { appId, reason }) => {
    const app = await ctx.db.get(appId);
    if (!app || app.status === "deleted") throw new ConvexError("App not found");
    await ctx.db.patch(appId, {
      takenDown: { at: Date.now(), reason: reason.slice(0, MAX_REASON_CHARS) },
      visibility: "private",
      updatedAt: Date.now(),
    });
    // Nothing of a taken down app runs, schedules or jobs.
    await armSchedules(ctx, appId);
    return null;
  },
});

/** Undoes a takedown; the app comes back private. */
export const restoreTakenDown = internalMutation({
  args: { appId: v.id("microApps") },
  handler: async (ctx, { appId }) => {
    await ctx.db.patch(appId, { takenDown: undefined, updatedAt: Date.now() });
    await armSchedules(ctx, appId, { wake: true });
    return null;
  },
});

/** For the app's Settings: where going public stands. */
export const launchState = query({
  args: { appId: v.id("microApps") },
  handler: async (ctx, { appId }) => {
    const managed = await appManagerOrGone(ctx, appId);
    if (!managed) return null;
    const { app } = managed;
    return {
      visibility: app.visibility,
      launch: app.launch ? { state: app.launch.state, reasons: app.launch.reasons ?? [], at: app.launch.at } : null,
      takenDown: app.takenDown ? { reason: app.takenDown.reason, at: app.takenDown.at } : null,
      published: Boolean(app.liveReleaseId),
    };
  },
});
