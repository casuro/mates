import { ConvexError, v } from "convex/values";
import { internalAction, internalMutation, internalQuery, mutation, query } from "../_generated/server";
import type { ActionCtx, MutationCtx } from "../_generated/server";
import type { Doc, Id } from "../_generated/dataModel";
import { internal } from "../_generated/api";
import { flueTarget } from "../mates/routines";
import { queuePush } from "./github";
import { checkAgainIfPublic } from "./publicApps";
import { releaseEnded } from "./mateAsks";
import { requireAppManager } from "./access";
import { providersFromEnv } from "./providers";
import type { MachineSize } from "./providers";
import { KEY_PROXY_VARIABLE, keyProxyFromEnv, lockLiveSpace } from "./keyLock";
import { cleanWebhooks } from "./webhooks";
import { decryptedSpace, ownerSecretNames } from "./secrets";
import { armSchedules, jobsForCommit } from "./jobs";

// Releases: a tagged commit built into
// an image, migrated on a branch of live, then started.
//
//   building --built--> migrating --migrated--> starting --activate--> live
//        \___________________\______________________\-----> failed
//
// Flue's release job (POST /jobs/micro-app-release) does the building and
// migrating and reports each step through builder.reportRelease; Convex
// starts the machine itself (activate), so live values never pass through
// the job. A failed release changes nothing that is serving: the live one
// stays live until another reaches live and supersedes it.
//
// A release that ends,
// live or failed, has its scratch branch deleted; one that fails after its
// migrations ran on live puts live's database back to the restore point;
// and every deploy of an app's machine holds the app's deploy lease, so
// two deploys never race and the last one to finish is never an older one.

const SIZE: MachineSize = "shared-1x-512";
const IN_FLIGHT = new Set(["building", "migrating", "starting"]);
// A release stuck in flight this long (a lost job) no longer blocks the next.
const STALE_MS = 60 * 60 * 1000;

// How long a deploy may hold the app's lease. A deploy action that crashes
// never releases it; after this the next one takes it anyway. Longer than
// an action may run, so a live holder is never overtaken.
export const DEPLOY_LEASE_MS = 15 * 60 * 1000;
// A deploy that finds the lease taken tries again this much later, up to
// LEASE_ATTEMPTS times, which outlasts any lease.
const LEASE_RETRY_MS = 20 * 1000;
const LEASE_ATTEMPTS = Math.ceil((DEPLOY_LEASE_MS * 1.5) / LEASE_RETRY_MS);

// What the machine reads as plain configuration; everything else is a Fly secret.
const PLAIN = new Set([
  "CASURO_APP_ID",
  "CASURO_SPACE",
  "CASURO_APP_ORIGIN",
  "CASURO_PLATFORM_URL",
  KEY_PROXY_VARIABLE,
  "S3_ENDPOINT",
  "S3_REGION",
  "S3_BUCKET",
  "S3_PREFIX",
]);

/** What the live machine gets: the live space, with each key the app routes sealed for this machine (./keyLock.ts). */
async function liveMachineSpace(ctx: Pick<ActionCtx, "runQuery">, app: Doc<"microApps">, flyApp: string) {
  return lockLiveSpace(
    await decryptedSpace(ctx, app, "live"),
    app.neededSecrets ?? [],
    await ownerSecretNames(ctx, app, "live"),
    flyApp,
    keyProxyFromEnv(),
  );
}

async function latest(ctx: MutationCtx, appId: Id<"microApps">) {
  return await ctx.db
    .query("microAppReleases")
    .withIndex("by_app_number", (q) => q.eq("appId", appId))
    .order("desc")
    .first();
}

async function nextNumber(ctx: MutationCtx, app: Doc<"microApps">): Promise<number> {
  const last = await latest(ctx, app._id);
  if (last && IN_FLIGHT.has(last.status) && Date.now() - last.updatedAt < STALE_MS) {
    throw new ConvexError(`Version ${last.number} is still going out`);
  }
  return (last?.number ?? 0) + 1;
}

function requireProvisioned(app: Doc<"microApps">) {
  if (!app.infra) {
    throw new ConvexError(app.provisionError ? `This app was not set up: ${app.provisionError}` : "This app is still being set up");
  }
  return app.infra;
}

/**
 * Whether this release would change a published app's data model: the
 * live release recorded one, and what the builder has written down since
 * differs. Its owner confirms the new one before the release starts.
 */
export function dataModelChanges(live: Doc<"microAppReleases"> | null, current: string | undefined): boolean {
  if (!live?.dataModel || current === undefined) return false;
  return live.dataModel.trim() !== current.trim();
}

export const release = mutation({
  args: {
    appId: v.id("microApps"),
    commit: v.optional(v.string()),
    // The newest version as the caller knows it: refused when the app has
    // moved on, so nobody puts live what they have not seen.
    expectedCommit: v.optional(v.string()),
    // The owner saw and accepted the data model this release would bring.
    acceptDataModel: v.optional(v.boolean()),
  },
  handler: async (ctx, { appId, commit, expectedCommit, acceptDataModel }): Promise<{ releaseId: Id<"microAppReleases"> }> => {
    const { app, user } = await requireAppManager(ctx, appId);
    const session = app.sessionId ? await ctx.db.get(app.sessionId) : null;
    if (expectedCommit !== undefined && expectedCommit !== session?.headCommit) {
      throw new ConvexError("The app has a newer version than the one you have. Take it in, then publish.");
    }
    return await startRelease(ctx, app, user._id, { commit, acceptDataModel });
  },
});

/**
 * The webhook routes a saved version declared, from its commit's row; none
 * for a commit saved before webhook routes, or one Casuro never recorded.
 */
export async function commitWebhooks(ctx: MutationCtx, appId: Id<"microApps">, sha: string): Promise<string[]> {
  const commits = await ctx.db
    .query("microAppCommits")
    .withIndex("by_app_sha", (q) => q.eq("appId", appId).eq("sha", sha))
    .take(5);
  // The latest row for the sha: a playbook's copy and a later turn can both name it.
  commits.sort((a, b) => b.at - a.at);
  return cleanWebhooks(commits[0]?.webhooks ?? []);
}

/** A release of the app's latest saved version (or `commit`), for someone allowed to make one. */
export async function startRelease(
  ctx: MutationCtx,
  app: Doc<"microApps">,
  userId: Id<"users">,
  { commit, acceptDataModel }: { commit?: string; acceptDataModel?: boolean } = {},
): Promise<{ releaseId: Id<"microAppReleases"> }> {
  const appId = app._id;
  requireProvisioned(app);
  const session = app.sessionId ? await ctx.db.get(app.sessionId) : null;
  const sha = commit?.trim() || session?.headCommit;
  if (!sha) throw new ConvexError("There is nothing to publish yet");
  if (!/^[0-9a-f]{40}$/.test(sha)) throw new ConvexError("A release names a full commit sha");
  const live = app.liveReleaseId ? await ctx.db.get(app.liveReleaseId) : null;
  if (dataModelChanges(live, session?.dataModel) && !acceptDataModel) {
    throw new ConvexError("This update changes what the app keeps. Confirm the new data model to update.");
  }
  const number = await nextNumber(ctx, app);
  const now = Date.now();
  const webhooks = await commitWebhooks(ctx, appId, sha);
  const releaseId = await ctx.db.insert("microAppReleases", {
    appId,
    number,
    commit: sha,
    tag: `release-${number}`,
    status: "building",
    ...(session?.dataModel ? { dataModel: session.dataModel } : {}),
    // The job routes of this commit: its schedules run once it is live.
    jobs: await jobsForCommit(ctx, app, sha),
    ...(webhooks.length ? { webhooks } : {}),
    createdBy: userId,
    createdAt: now,
    updatedAt: now,
  });
  await ctx.scheduler.runAfter(0, internal.microApps.releases.startJob, { releaseId });
  return { releaseId };
}

/** A new release of an earlier one's image: no build, no migrations, straight to starting. */
/** How much of a release's log is kept: this many pieces of this many characters. */
export const RELEASE_LOG_PIECES = 400;
export const RELEASE_LOG_PIECE_CHARS = 6000;

/**
 * What a release printed while it was built and put live, for whoever
 * manages the app: the pieces in order, as one text. Live while the
 * release runs, since each piece is a row. Null for anyone else.
 */
export const logs = query({
  args: { releaseId: v.id("microAppReleases") },
  handler: async (ctx, { releaseId }): Promise<{ text: string; cut: boolean } | null> => {
    const release = await ctx.db.get(releaseId);
    if (!release) return null;
    try {
      await requireAppManager(ctx, release.appId);
    } catch {
      return null;
    }
    const pieces = await ctx.db
      .query("microAppReleaseLogs")
      .withIndex("by_release_seq", (q) => q.eq("releaseId", releaseId))
      .take(RELEASE_LOG_PIECES);
    // By their place in the log, whatever order they arrived or were read in.
    pieces.sort((a, b) => a.seq - b.seq);
    // A log kept before lines carried their own time gets the time its
    // piece arrived, so every line of every log has one.
    const text = pieces
      .map((p) =>
        /^\d{10,16}\t/.test(p.text)
          ? p.text
          : p.text.replace(/\n$/, "").split("\n").map((line) => `${p.at}\t${line}`).join("\n") + "\n",
      )
      .join("");
    return { text, cut: pieces.length >= RELEASE_LOG_PIECES };
  },
});

export const rollback = mutation({
  args: { appId: v.id("microApps"), releaseId: v.id("microAppReleases") },
  handler: async (ctx, { appId, releaseId }): Promise<{ releaseId: Id<"microAppReleases"> }> => {
    const { app, user } = await requireAppManager(ctx, appId);
    requireProvisioned(app);
    const target = await ctx.db.get(releaseId);
    if (!target || target.appId !== appId) throw new ConvexError("Release not found");
    if (!target.image || (target.status !== "live" && target.status !== "superseded")) {
      throw new ConvexError("Only a version that went live can be restored");
    }
    if (target._id === app.liveReleaseId) throw new ConvexError("That version is already live");
    const number = await nextNumber(ctx, app);
    const now = Date.now();
    const id = await ctx.db.insert("microAppReleases", {
      appId,
      number,
      commit: target.commit,
      tag: `release-${number}`,
      image: target.image,
      status: "starting",
      rollbackOf: target._id,
      ...(target.dataModel ? { dataModel: target.dataModel } : {}),
      ...(target.jobs ? { jobs: target.jobs } : {}),
      ...(target.webhooks?.length ? { webhooks: target.webhooks } : {}),
      createdBy: user._id,
      createdAt: now,
      updatedAt: now,
    });
    await ctx.scheduler.runAfter(0, internal.microApps.releases.activate, { releaseId: id });
    return { releaseId: id };
  },
});

/**
 * Marks a release failed unless it already finished one way or the other,
 * and schedules what a finished release leaves to clean up: its scratch
 * branch, and live's database when the release had already migrated it.
 */
export async function failRelease(ctx: MutationCtx, releaseId: Id<"microAppReleases">, error: string): Promise<void> {
  const release = await ctx.db.get(releaseId);
  if (!release || !IN_FLIGHT.has(release.status)) return;
  await ctx.db.patch(releaseId, { status: "failed", error: error.slice(0, 1000), updatedAt: Date.now() });
  await ctx.scheduler.runAfter(0, internal.microApps.releases.cleanup, { releaseId });
  await releaseEnded(ctx, releaseId);
}

export const markFailed = internalMutation({
  args: { releaseId: v.id("microAppReleases"), error: v.string(), leaseOwner: v.optional(v.string()) },
  handler: async (ctx, { releaseId, error, leaseOwner }) => {
    await failRelease(ctx, releaseId, error);
    if (leaseOwner) {
      const release = await ctx.db.get(releaseId);
      if (release) await dropLease(ctx, release.appId, leaseOwner);
    }
    return null;
  },
});

/** Records the branch releaseContext made for the migrations; one that ended meanwhile cleans it up at once. */
export const recordScratch = internalMutation({
  args: { releaseId: v.id("microAppReleases"), branchId: v.string() },
  handler: async (ctx, { releaseId, branchId }) => {
    const release = await ctx.db.get(releaseId);
    if (!release) return null;
    await ctx.db.patch(releaseId, { scratchBranchId: branchId, updatedAt: Date.now() });
    if (!IN_FLIGHT.has(release.status)) await ctx.scheduler.runAfter(0, internal.microApps.releases.cleanup, { releaseId });
    return null;
  },
});

export const cleanupState = internalQuery({
  args: { releaseId: v.id("microAppReleases") },
  handler: async (ctx, { releaseId }) => {
    const release = await ctx.db.get(releaseId);
    if (!release) return null;
    const app = await ctx.db.get(release.appId);
    return { release, database: app?.infra?.database ?? null };
  },
});

export const cleanedUp = internalMutation({
  args: { releaseId: v.id("microAppReleases"), scratchDeleted: v.boolean(), databaseRestored: v.boolean() },
  handler: async (ctx, { releaseId, scratchDeleted, databaseRestored }) => {
    const release = await ctx.db.get(releaseId);
    if (!release) return null;
    await ctx.db.patch(releaseId, {
      ...(scratchDeleted ? { scratchBranchId: undefined } : {}),
      ...(databaseRestored ? { databaseRestored: true } : {}),
      updatedAt: Date.now(),
    });
    return null;
  },
});

/** Whether a failed release's migrations had run on live, so live must go back to the restore point. */
function needsRestore(release: Doc<"microAppReleases">): boolean {
  // A rollback runs no migrations; restorePoint is reported only once the
  // job took it, right before migrating live.
  return release.status === "failed" && release.restorePoint !== undefined && !release.rollbackOf && !release.databaseRestored;
}

/**
 * After a release ends: deletes its scratch branch, and for a failed one
 * that had migrated live, resets live's branch to the restore point. Each
 * step that fails is logged and left for the release row to show; neither
 * blocks the other.
 */
export const cleanup = internalAction({
  args: { releaseId: v.id("microAppReleases") },
  handler: async (ctx, { releaseId }): Promise<null> => {
    const state: { release: Doc<"microAppReleases">; database: NonNullable<Doc<"microApps">["infra"]>["database"] | null } | null =
      await ctx.runQuery(internal.microApps.releases.cleanupState, { releaseId });
    if (!state?.database) return null;
    const { release, database } = state;
    if (IN_FLIGHT.has(release.status)) return null;
    const providers = providersFromEnv();
    let scratchDeleted = false;
    let databaseRestored = false;
    if (release.scratchBranchId) {
      try {
        await providers.databases.deleteBranch({ projectId: database.projectId, branchId: release.scratchBranchId });
        scratchDeleted = true;
      } catch (error) {
        // eslint-disable-next-line no-console -- the deployment's log is where an operator finds this failure
        console.error(`[apps] deleting the scratch branch of release ${releaseId} failed: ${message(error)}`);
      }
    }
    if (needsRestore(release)) {
      try {
        await providers.databases.resetBranch({
          projectId: database.projectId,
          branchId: database.liveBranchId,
          toTimestamp: release.restorePoint as number,
        });
        databaseRestored = true;
      } catch (error) {
        // eslint-disable-next-line no-console -- the deployment's log is where an operator finds this failure
        console.error(`[apps] restoring live's database after release ${releaseId} failed: ${message(error)}`);
      }
    }
    if (scratchDeleted || databaseRestored) {
      await ctx.runMutation(internal.microApps.releases.cleanedUp, { releaseId, scratchDeleted, databaseRestored });
    }
    return null;
  },
});

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// ---------------------------------------------------------------------------
// The deploy lease: one deploy of an app's machine at a time.

async function dropLease(ctx: MutationCtx, appId: Id<"microApps">, owner: string): Promise<void> {
  const app = await ctx.db.get(appId);
  if (app?.deployLease?.owner === owner) await ctx.db.patch(appId, { deployLease: undefined });
}

/** Takes the app's deploy lease for `owner`; false while another holds one that has not expired. */
export const takeLease = internalMutation({
  args: { appId: v.id("microApps"), owner: v.string() },
  handler: async (ctx, { appId, owner }): Promise<boolean> => {
    const app = await ctx.db.get(appId);
    if (!app) return false;
    const now = Date.now();
    const held = app.deployLease;
    if (held && held.owner !== owner && held.until > now) return false;
    await ctx.db.patch(appId, { deployLease: { owner, until: now + DEPLOY_LEASE_MS } });
    return true;
  },
});

export const releaseLease = internalMutation({
  args: { appId: v.id("microApps"), owner: v.string() },
  handler: async (ctx, { appId, owner }) => {
    await dropLease(ctx, appId, owner);
    return null;
  },
});

/** A deploy that was not a new release finished: what the machine runs now, and the lease back. */
export const deployed = internalMutation({
  args: {
    appId: v.id("microApps"),
    owner: v.string(),
    releaseId: v.optional(v.id("microAppReleases")),
    machineId: v.optional(v.string()),
  },
  handler: async (ctx, { appId, owner, releaseId, machineId }) => {
    const app = await ctx.db.get(appId);
    if (!app) return null;
    await ctx.db.patch(appId, {
      ...(releaseId ? { deployedReleaseId: releaseId } : {}),
      ...(machineId && app.infra ? { infra: { ...app.infra, machine: { ...app.infra.machine, machineId } } } : {}),
      ...(app.deployLease?.owner === owner ? { deployLease: undefined } : {}),
    });
    return null;
  },
});

function leaseOwner(): string {
  return crypto.randomUUID();
}

/** Asks Flue to build and migrate the release; Flue answers at once and reports through reportRelease. */
export const startJob = internalAction({
  args: { releaseId: v.id("microAppReleases") },
  handler: async (ctx, { releaseId }): Promise<null> => {
    const target = flueTarget();
    if (!target) {
      await ctx.runMutation(internal.microApps.releases.markFailed, {
        releaseId,
        error: "The release service is not configured (FLUE_MATE_URL / FLUE_EVAL_URL)",
      });
      return null;
    }
    try {
      const response = await fetch(`${target.url}/jobs/micro-app-release`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(target.token ? { Authorization: `Bearer ${target.token}` } : {}),
        },
        body: JSON.stringify({ releaseId }),
      });
      if (!response.ok) {
        const text = await response.text().catch(() => "");
        throw new Error(`HTTP ${response.status} ${text.slice(0, 200)}`);
      }
    } catch (error) {
      await ctx.runMutation(internal.microApps.releases.markFailed, {
        releaseId,
        error: `The release job did not start: ${error instanceof Error ? error.message : String(error)}`,
      });
    }
    return null;
  },
});

export const activationState = internalQuery({
  args: { releaseId: v.id("microAppReleases") },
  handler: async (ctx, { releaseId }) => {
    const release = await ctx.db.get(releaseId);
    if (!release) return null;
    const app = await ctx.db.get(release.appId);
    if (!app) return null;
    return { release, app };
  },
});

/** The live space split as Fly wants it, without the deploy token. */
function machineConfig(all: Record<string, string>) {
  const env: Record<string, string> = {};
  const secrets: Record<string, string> = {};
  for (const [name, value] of Object.entries(all)) (PLAIN.has(name) ? env : secrets)[name] = value;
  return { env, secrets };
}

/**
 * Starts a release's image as the app's machine, with the live space's
 * values, then makes it the live release. Holds the app's deploy lease
 * throughout; while another deploy holds it, tries again shortly.
 */
export const activate = internalAction({
  args: { releaseId: v.id("microAppReleases"), attempt: v.optional(v.number()) },
  handler: async (ctx, { releaseId, attempt = 0 }): Promise<null> => {
    const first: { release: Doc<"microAppReleases">; app: Doc<"microApps"> } | null = await ctx.runQuery(
      internal.microApps.releases.activationState,
      { releaseId }
    );
    if (!first || first.release.status !== "starting") return null;
    const owner = leaseOwner();
    if (!(await ctx.runMutation(internal.microApps.releases.takeLease, { appId: first.app._id, owner }))) {
      if (attempt + 1 >= LEASE_ATTEMPTS) {
        await ctx.runMutation(internal.microApps.releases.markFailed, {
          releaseId,
          error: "Another deploy of this app did not finish",
        });
      } else {
        await ctx.scheduler.runAfter(LEASE_RETRY_MS, internal.microApps.releases.activate, { releaseId, attempt: attempt + 1 });
      }
      return null;
    }
    try {
      // Read again under the lease: the release or the app may have changed while waiting.
      const state: { release: Doc<"microAppReleases">; app: Doc<"microApps"> } | null = await ctx.runQuery(
        internal.microApps.releases.activationState,
        { releaseId }
      );
      if (!state || state.release.status !== "starting") {
        await ctx.runMutation(internal.microApps.releases.releaseLease, { appId: first.app._id, owner });
        return null;
      }
      const { release, app } = state;
      if (app.status === "deleted") throw new Error("The app was deleted");
      if (!app.infra) throw new Error("The app has no machine");
      if (!release.image) throw new Error("The release has no image");
      const paused = app.status === "paused";
      const { env, secrets } = machineConfig(await liveMachineSpace(ctx, app, app.infra.machine.appName));
      const machines = providersFromEnv().machines;
      const { machineId } = await machines.deploy({
        appName: app.infra.machine.appName,
        image: release.image,
        env,
        secrets,
        size: SIZE,
        // A paused app takes the release but stays down until resumed.
        autostart: !paused,
      });
      if (paused) await machines.stop({ appName: app.infra.machine.appName });
      await ctx.runMutation(internal.microApps.releases.markLive, { releaseId, machineId, leaseOwner: owner });
    } catch (error) {
      await ctx.runMutation(internal.microApps.releases.markFailed, {
        releaseId,
        error: message(error),
        leaseOwner: owner,
      });
    }
    return null;
  },
});

export const markLive = internalMutation({
  args: { releaseId: v.id("microAppReleases"), machineId: v.string(), leaseOwner: v.optional(v.string()) },
  handler: async (ctx, { releaseId, machineId, leaseOwner }) => {
    const release = await ctx.db.get(releaseId);
    if (!release) return null;
    const app = await ctx.db.get(release.appId);
    if (!app) return null;
    const lease = leaseOwner && app.deployLease?.owner === leaseOwner ? { deployLease: undefined } : {};
    if (release.status !== "starting") {
      if (leaseOwner) await ctx.db.patch(app._id, lease);
      return null;
    }
    const now = Date.now();
    if (app.liveReleaseId && app.liveReleaseId !== releaseId) {
      const previous = await ctx.db.get(app.liveReleaseId);
      if (previous?.status === "live") await ctx.db.patch(previous._id, { status: "superseded", updatedAt: now });
    }
    await ctx.db.patch(releaseId, { status: "live", error: undefined, updatedAt: now });
    await ctx.db.patch(app._id, {
      liveReleaseId: releaseId,
      deployedReleaseId: releaseId,
      // A paused app stays paused; its next resume starts this release.
      status: app.status === "paused" || app.status === "deleted" ? app.status : "live",
      infra: app.infra ? { ...app.infra, machine: { ...app.infra.machine, machineId } } : app.infra,
      ...lease,
      updatedAt: now,
    });
    await ctx.scheduler.runAfter(0, internal.microApps.releases.cleanup, { releaseId });
    // Its schedules, and the gateway's job paths, are this release's now.
    await armSchedules(ctx, app._id);
    // Its tag, with the others, to the app's GitHub copy.
    await queuePush(ctx, app._id);
    // A public app's new version is checked again before it stays public.
    if (!release.rollbackOf) await checkAgainIfPublic(ctx, app._id);
    await releaseEnded(ctx, releaseId);
    return null;
  },
});

export type RedeployOutcome = "deployed" | "not-live" | "busy" | "failed";

/**
 * Deploys the app's live release again with the live space as it is now,
 * under the deploy lease. Does nothing when `releaseId` is no longer the
 * live release (a newer one went out meanwhile and deployed itself), or
 * when the app is not live. While the lease is held elsewhere it schedules
 * itself again and answers "busy".
 */
export async function redeployLive(
  ctx: ActionCtx,
  appId: Id<"microApps">,
  releaseId: Id<"microAppReleases"> | undefined,
  attempt = 0
): Promise<RedeployOutcome> {
  const current: { app: Doc<"microApps"> } | null = await ctx.runQuery(internal.microApps.provision.state, { appId });
  const app = current?.app;
  const target = releaseId ?? app?.liveReleaseId;
  if (!app?.infra || !target || app.liveReleaseId !== target || app.status !== "live") return "not-live";
  const owner = leaseOwner();
  if (!(await ctx.runMutation(internal.microApps.releases.takeLease, { appId, owner }))) {
    if (attempt + 1 < LEASE_ATTEMPTS) {
      // Pinned to the release asked for, so a release that goes live in
      // the meantime is not deployed twice.
      await ctx.scheduler.runAfter(LEASE_RETRY_MS, internal.microApps.releases.redeploy, {
        appId,
        releaseId: target,
        attempt: attempt + 1,
      });
    }
    return "busy";
  }
  try {
    const again: { app: Doc<"microApps"> } | null = await ctx.runQuery(internal.microApps.provision.state, { appId });
    const fresh = again?.app;
    if (!fresh?.infra || fresh.liveReleaseId !== target || fresh.status !== "live") {
      await ctx.runMutation(internal.microApps.releases.releaseLease, { appId, owner });
      return "not-live";
    }
    const state: { release: Doc<"microAppReleases"> } | null = await ctx.runQuery(
      internal.microApps.releases.activationState,
      { releaseId: target }
    );
    if (!state?.release.image) {
      await ctx.runMutation(internal.microApps.releases.releaseLease, { appId, owner });
      return "not-live";
    }
    const { env, secrets } = machineConfig(await liveMachineSpace(ctx, fresh, fresh.infra.machine.appName));
    const { machineId } = await providersFromEnv().machines.deploy({
      appName: fresh.infra.machine.appName,
      image: state.release.image,
      env,
      secrets,
      size: SIZE,
    });
    await ctx.runMutation(internal.microApps.releases.deployed, { appId, owner, releaseId: target, machineId });
    return "deployed";
  } catch (error) {
    // eslint-disable-next-line no-console -- the deployment's log is where an operator finds this failure
    console.error(`[apps] redeploying ${appId} failed: ${message(error)}`);
    await ctx.runMutation(internal.microApps.releases.releaseLease, { appId, owner });
    return "failed";
  }
}

/**
 * Starts the live release again with the live space as it is now: an owner
 * secret changed, a token was rotated, the app was resumed, or provisioning
 * ran again and replaced its bucket keys. The release rows stay as they are.
 */
export const redeploy = internalAction({
  args: { appId: v.id("microApps"), releaseId: v.optional(v.id("microAppReleases")), attempt: v.optional(v.number()) },
  handler: async (ctx, { appId, releaseId, attempt }): Promise<RedeployOutcome> =>
    await redeployLive(ctx, appId, releaseId, attempt ?? 0),
});

/**
 * A paused app's machine: deployed again with autostart off, so a request
 * through Fly's own address cannot wake it, then stopped. Under the deploy
 * lease like any deploy; resume is a full redeploy, which turns it back on.
 */
export const pauseMachine = internalAction({
  args: { appId: v.id("microApps"), attempt: v.optional(v.number()) },
  handler: async (ctx, { appId, attempt = 0 }): Promise<null> => {
    const current: { app: Doc<"microApps"> } | null = await ctx.runQuery(internal.microApps.provision.state, { appId });
    if (!current?.app.infra || current.app.status !== "paused") return null;
    const owner = leaseOwner();
    if (!(await ctx.runMutation(internal.microApps.releases.takeLease, { appId, owner }))) {
      if (attempt + 1 < LEASE_ATTEMPTS) {
        await ctx.scheduler.runAfter(LEASE_RETRY_MS, internal.microApps.releases.pauseMachine, { appId, attempt: attempt + 1 });
      }
      return null;
    }
    try {
      const again: { app: Doc<"microApps"> } | null = await ctx.runQuery(internal.microApps.provision.state, { appId });
      const app = again?.app;
      if (!app?.infra || app.status !== "paused") return null;
      const machines = providersFromEnv().machines;
      const runningId = app.deployedReleaseId ?? app.liveReleaseId;
      const running: { release: Doc<"microAppReleases"> } | null = runningId
        ? await ctx.runQuery(internal.microApps.releases.activationState, { releaseId: runningId })
        : null;
      if (running?.release.image) {
        const { env, secrets } = machineConfig(await liveMachineSpace(ctx, app, app.infra.machine.appName));
        await machines.deploy({
          appName: app.infra.machine.appName,
          image: running.release.image,
          env,
          secrets,
          size: SIZE,
          autostart: false,
        });
      }
      await machines.stop({ appName: app.infra.machine.appName });
    } catch (error) {
      // eslint-disable-next-line no-console -- the deployment's log is where an operator finds this failure
      console.error(`[apps] pausing ${appId}'s machine failed: ${message(error)}`);
    } finally {
      await ctx.runMutation(internal.microApps.releases.releaseLease, { appId, owner });
    }
    return null;
  },
});
