import { v } from "convex/values";
import { internalAction, internalMutation, internalQuery } from "../_generated/server";
import type { MutationCtx } from "../_generated/server";
import type { Doc, Id } from "../_generated/dataModel";
import { internal } from "../_generated/api";
import { flueTarget } from "../mates/routines";
import { deleteAppLocks, sealForApp, sealForAppInAction } from "../vault/keys";
import { appsDomain, randomToken, sha256Hex, spaceHost } from "./access";
import { oldRepoKey, repoPrefix } from "./builder";
import { providersFromEnv, type Providers } from "./providers";
import { resourceName } from "./providers/types";
import { setupFailed, setupFinished } from "./mateAsks";
import { FLY_DEPLOY_TOKEN, putSecret } from "./secrets";
import { PRODUCT_NAME } from "../lib/product";

// Making, pausing and removing an app's infrastructure: a Fly app for its
// machine, a Neon project with a live and a preview branch, and a Tigris
// bucket per space, each with its own key.
//
// run is safe to call again at any point: every provider create is
// idempotent by name, and the rows are upserted, so a run that failed half
// way is finished by the next one. A failure is written on the app
// (provisionError) for the page to show; setup is not retried by itself.
// Removing is: see "Teardown" below.
//
// Provider resources are named from the app id (providers/types.ts
// resourceName), not the slug; apps provisioned before that keep the
// slug-named ones they have.

type Infra = NonNullable<Doc<"microApps">["infra"]>;

const infraValidator = v.object({
  machine: v.object({
    provider: v.literal("fly"),
    appName: v.string(),
    machineId: v.optional(v.string()),
    url: v.optional(v.string()),
  }),
  database: v.object({
    provider: v.literal("neon"),
    projectId: v.string(),
    liveBranchId: v.string(),
    previewBranchId: v.string(),
  }),
  files: v.object({ bucket: v.string(), prefix: v.string() }),
});
type SecretWrite = { space: "live" | "preview"; name: string; cipher: string };

/** Platform names every space must end up with; with them and infra, provisioning is done. */
const REQUIRED = ["DATABASE_URL", "CASURO_APP_ID", "CASURO_APP_TOKEN", "CASURO_GATEWAY_SECRET", "S3_PREFIX"];
// Set only where the apps domain is known; an app made before it existed
// gets it on its next provisioning run.
const APP_ORIGIN = "CASURO_APP_ORIGIN";

export const state = internalQuery({
  args: { appId: v.id("microApps") },
  handler: async (ctx, { appId }) => {
    const app = await ctx.db.get(appId);
    if (!app) return null;
    const creator = await ctx.db.get(app.createdBy);
    const missing: string[] = [];
    for (const space of ["live", "preview"] as const) {
      const names = [...REQUIRED, ...(space === "live" ? [FLY_DEPLOY_TOKEN] : []), ...(appsDomain() ? [APP_ORIGIN] : [])];
      for (const name of names) {
        const row = await ctx.db
          .query("microAppSecrets")
          .withIndex("by_app_space_name", (q) => q.eq("appId", appId).eq("space", space).eq("name", name))
          .unique();
        if (!row) missing.push(`${space}:${name}`);
      }
    }
    return {
      app,
      creator: creator
        ? { id: creator._id, email: creator.email, name: [creator.firstName, creator.lastName].filter(Boolean).join(" ") || null }
        : null,
      missing,
    };
  },
});

export const store = internalMutation({
  args: {
    appId: v.id("microApps"),
    infra: infraValidator,
    secrets: v.array(v.object({ space: v.union(v.literal("live"), v.literal("preview")), name: v.string(), cipher: v.string() })),
  },
  handler: async (ctx, { appId, infra, secrets }) => {
    const app = await ctx.db.get(appId);
    if (!app) return null;
    if (app.status === "deleted") {
      // Removed while this ran: keep where things are and tear them down
      // again, since a pass that already ran did not know of them.
      await ctx.db.patch(appId, { infra });
      await teardownAgain(ctx, appId);
      return null;
    }
    for (const s of secrets) await putSecret(ctx, { appId, ...s, source: "platform" });
    await ctx.db.patch(appId, { infra, provisionError: undefined, updatedAt: Date.now() });
    // A run over an app that already had its infrastructure replaced the
    // spaces' bucket keys (Tigris shows a secret only once), and the old
    // ones no longer work: a running machine is started again with the new.
    if (app.infra && app.status === "live") {
      await ctx.scheduler.runAfter(0, internal.microApps.releases.redeploy, { appId });
    }
    // What a mate asked for while the app was being set up goes to its builder now.
    await setupFinished(ctx, appId);
    return null;
  },
});

/**
 * Gives an app made before tokens were per space its own
 * preview token: until now the preview space held the live token, so the
 * builder's sandbox could act as the launched app. Same encoding and hash
 * as apps.create. Nothing to do once previewTokenHash is set.
 */
export const ensurePreviewToken = internalMutation({
  args: { appId: v.id("microApps") },
  handler: async (ctx, { appId }) => {
    const app = await ctx.db.get(appId);
    if (!app || app.status === "deleted" || app.previewTokenHash) return null;
    const token = randomToken();
    await putSecret(ctx, { appId, space: "preview", name: "CASURO_APP_TOKEN", cipher: await sealForApp(ctx, appId, token), source: "platform" });
    await ctx.db.patch(appId, { previewTokenHash: await sha256Hex(token), updatedAt: Date.now() });
    return null;
  },
});

export const fail = internalMutation({
  args: { appId: v.id("microApps"), error: v.string() },
  handler: async (ctx, { appId, error }) => {
    const app = await ctx.db.get(appId);
    if (!app) return null;
    // Removed while it was being set up: what was made before this goes too.
    if (app.status === "deleted") {
      await teardownAgain(ctx, appId);
      return null;
    }
    await ctx.db.patch(appId, { provisionError: error.slice(0, 500), updatedAt: Date.now() });
    await setupFailed(ctx, appId, error);
    return null;
  },
});

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * What each of these made, or every failure as one. Unlike Promise.all it
 * waits for all of them either way: a failure is only written on the app
 * once nothing is being made any more, so the next run never works beside
 * this one and makes a second of something.
 */
async function allDone<T extends unknown[]>(work: { [K in keyof T]: Promise<T[K]> }): Promise<T> {
  const ended = await Promise.allSettled(work);
  const failed = ended.flatMap((one) => (one.status === "rejected" ? [message(one.reason)] : []));
  if (failed.length > 0) throw new Error(failed.join("; "));
  return ended.map((one) => (one as PromiseFulfilledResult<unknown>).value) as T;
}

export const run = internalAction({
  args: { appId: v.id("microApps") },
  handler: async (ctx, { appId }): Promise<null> => {
    type Current = { app: Doc<"microApps">; creator: { id: Id<"users">; email: string; name: string | null } | null; missing: string[] };
    const before: Current | null = await ctx.runQuery(internal.microApps.provision.state, { appId });
    if (!before || before.app.status === "deleted") return null;
    if (!before.app.previewTokenHash) await ctx.runMutation(internal.microApps.provision.ensurePreviewToken, { appId });
    const current: Current | null = await ctx.runQuery(internal.microApps.provision.state, { appId });
    if (!current || current.app.status === "deleted") return null;
    const { app, creator } = current;
    if (app.infra && current.missing.length === 0) return null;

    try {
      const providers = providersFromEnv();
      // An app provisioned before names came from the id has slug-named
      // resources; asking for the new name would make a second set.
      const name = app.infra?.machine.appName === app.slug ? app.slug : resourceName(appId);
      // A bucket and a key per space, each key reaching only its own bucket.
      // Each bucket accepts browser uploads from its own space's address only.
      const domain = appsDomain();
      const origin = (host: string) => (domain ? { origins: [`https://${host}.${domain}`] } : {});
      const [machine, database, liveFiles, previewFiles] = await allDone([
        providers.machines.createApp({ name }),
        providers.databases.createProject({ name }),
        providers.files.createPrefix({ appId, space: "live", ...origin(app.slug) }),
        providers.files.createPrefix({ appId, space: "preview", ...origin(`${app.slug}--preview`) }),
      ]);
      const spaceFiles = { live: liveFiles, preview: previewFiles };

      const infra: Infra = {
        machine: {
          provider: "fly",
          appName: machine.appName,
          url: machine.url,
          ...(app.infra?.machine.machineId ? { machineId: app.infra.machine.machineId } : {}),
        },
        database: {
          provider: "neon",
          projectId: database.projectId,
          liveBranchId: database.live.branchId,
          previewBranchId: database.preview.branchId,
        },
        // The live space's bucket; preview's is named the same, ending in
        // -preview. Teardown names both from the app id.
        files: { bucket: spaceFiles.live.bucket, prefix: spaceFiles.live.prefix },
      };

      const platformUrl = process.env.CONVEX_SITE_URL ?? "";
      const writes: SecretWrite[] = [];
      const put = async (space: "live" | "preview", name: string, value: string) => {
        writes.push({ space, name, cipher: await sealForAppInAction(ctx, appId, value) });
      };
      for (const space of ["live", "preview"] as const) {
        await put(space, "DATABASE_URL", space === "live" ? database.live.connectionUri : database.preview.connectionUri);
        await put(space, "CASURO_APP_ID", appId);
        await put(space, "CASURO_PLATFORM_URL", platformUrl);
        await put(space, "CASURO_SPACE", space);
        // The space's public address. Every request reaches the app through
        // the gateway and then the host's own proxy (the sandbox provider's for preview),
        // which rewrites Host and X-Forwarded-Host, so Next.js cannot tell
        // its Server Actions' Origin is its own: the starter's next.config
        // allows this origin explicitly.
        if (domain) await put(space, APP_ORIGIN, `https://${spaceHost(app.slug, space, domain)}`);
        for (const [name, value] of filesVariables(spaceFiles[space])) await put(space, name, value);
      }
      if (creator) {
        await put("preview", "CASURO_DEV_VISITOR", JSON.stringify({ id: creator.id, email: creator.email, name: creator.name, role: "admin" }));
      }
      // For the release job and activate only; secrets.ts keeps it off the machine.
      await put("live", FLY_DEPLOY_TOKEN, machine.deployToken);

      await ctx.runMutation(internal.microApps.provision.store, { appId, infra, secrets: writes });
    } catch (error) {
      await ctx.runMutation(internal.microApps.provision.fail, { appId, error: message(error) });
    }
    return null;
  },
});

export const dropSecrets = internalMutation({
  args: { appId: v.id("microApps") },
  handler: async (ctx, { appId }): Promise<{ more: boolean }> => {
    const rows = await ctx.db
      .query("microAppSecrets")
      .withIndex("by_app_space_name", (q) => q.eq("appId", appId))
      .take(100);
    for (const row of rows) await ctx.db.delete(row._id);
    // Last, the preview's traffic token and the app's locks: anything sealed
    // with them, anywhere (a backup, a copy of the database), can no longer
    // be opened.
    if (rows.length < 100) {
      const sessions = await ctx.db
        .query("microAppSessions")
        .withIndex("by_app", (q) => q.eq("appId", appId))
        .take(50);
      for (const session of sessions) if (session.previewTrafficCipher) await ctx.db.patch(session._id, { previewTrafficCipher: undefined });
      await deleteAppLocks(ctx, appId);
    }
    return { more: rows.length === 100 };
  },
});

// ---------------------------------------------------------------------------
// Teardown: what a deleted app holds outside this database goes.
//
// A pass stops the builder, removes everything and drops the secrets; every
// step tolerates a thing already gone, one that fails does not keep the
// others from running, and two passes at once do no harm. The first runs as
// the app is deleted. The app counts as torn down (tornDownAt) only after a
// pass that began SETTLE_MS later, when nothing started before the delete can
// still be making things, has removed whatever appeared since and found
// nothing left. A pass that fails is run again by the cron
// (sweepTeardowns), later each time, and a person is told.

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/**
 * How long after the delete something begun before it may still act: a
 * setup under way (an action runs 10 minutes at most), a repository upload
 * (its presigned address lasts 15), a sandbox being opened.
 */
const SETTLE_MS = 15 * MINUTE;
/** A pass holds its app this long: longer than an action can run, so one that died is picked up again. */
const PASS_LEASE_MS = 12 * MINUTE;
/** The waits after each failed pass; then one a day. */
const TEARDOWN_RETRY_MS = [5 * MINUTE, 15 * MINUTE, HOUR, 6 * HOUR];
/** Failed passes in a row after which a person is told, and after which it stops trying. */
export const TEARDOWN_ALERT_AFTER = 5;
export const TEARDOWN_GIVE_UP_AFTER = 30;
/** Later than any clock: given up, until retryTeardown. */
const NEVER = Number.MAX_SAFE_INTEGER;
/** Apps the cron starts at once, so a backlog does not reach the vendors all together. */
const TEARDOWN_BATCH = 5;
const FLUE_TIMEOUT_MS = 30_000;

interface TeardownPass {
  app: Doc<"microApps">;
  builders: { sessionId: Id<"microAppSessions">; sandboxId: string | null }[];
  /** Whether this pass may find the app torn down. */
  settled: boolean;
}

/** Something was made for an app after it was deleted: the next pass is due now. */
async function teardownAgain(ctx: MutationCtx, appId: Id<"microApps">): Promise<void> {
  await ctx.db.patch(appId, { teardownAt: Date.now(), teardownRunning: undefined, tornDownAt: undefined });
  await ctx.scheduler.runAfter(0, internal.microApps.provision.teardown, { appId });
}

/** A pass that did not do it all: when the next is, and a person told when it keeps failing. */
async function passFailed(ctx: MutationCtx, app: Doc<"microApps">, error: string): Promise<void> {
  const failures = (app.teardownFailures ?? 0) + 1;
  const teardownError = error.slice(0, 1000);
  const givenUp = failures >= TEARDOWN_GIVE_UP_AFTER;
  await ctx.db.patch(app._id, {
    teardownRunning: undefined,
    teardownFailures: failures,
    teardownError,
    teardownAt: givenUp ? NEVER : Date.now() + (TEARDOWN_RETRY_MS[failures - 1] ?? 24 * HOUR),
  });
  if (failures === TEARDOWN_ALERT_AFTER || givenUp) {
    const text =
      `Deleted app ${app._id} still holds something after ${failures} tries: ${teardownError}. ` +
      (givenUp ? `${PRODUCT_NAME} has stopped trying` : "It is tried once a day from now") +
      "; once fixed, run microApps/provision:retryTeardown.";
    // eslint-disable-next-line no-console -- the ALERT line the logs are watched for: something of a deleted app is left running
    console.error(`ALERT [apps] ${text}`);
    await ctx.scheduler.runAfter(0, internal.notifications.slack.sendStaffAlert, { text });
  }
}

/** Holds the app for one pass. Null when there is nothing to do, or another pass holds it. */
export const beginTeardown = internalMutation({
  args: { appId: v.id("microApps") },
  handler: async (ctx, { appId }): Promise<TeardownPass | null> => {
    const app = await ctx.db.get(appId);
    const now = Date.now();
    if (!app || app.status !== "deleted" || app.tornDownAt !== undefined || (app.teardownAt ?? 0) > now) return null;
    if (app.teardownRunning) {
      // The last pass held the app for all its time and never ended.
      await passFailed(ctx, app, "the last pass did not finish");
      return null;
    }
    await ctx.db.patch(appId, { teardownAt: now + PASS_LEASE_MS, teardownRunning: true });
    const sessions = await ctx.db
      .query("microAppSessions")
      .withIndex("by_app", (q) => q.eq("appId", appId))
      .take(50);
    return {
      app,
      builders: sessions.map((s) => ({ sessionId: s._id, sandboxId: s.sandboxId ?? null })),
      // Apps deleted before deletedAt was kept: last changed as they were.
      settled: now - (app.deletedAt ?? app.updatedAt) >= SETTLE_MS,
    };
  },
});

/** Records how a pass went: torn down, to be confirmed, or to be tried again. */
export const endTeardown = internalMutation({
  args: { appId: v.id("microApps"), settled: v.boolean(), errors: v.array(v.string()) },
  handler: async (ctx, { appId, settled, errors }): Promise<null> => {
    const app = await ctx.db.get(appId);
    if (!app || app.status !== "deleted" || app.tornDownAt !== undefined) return null;
    const now = Date.now();
    if (errors.length === 0) {
      await ctx.db.patch(appId, {
        teardownRunning: undefined,
        teardownFailures: undefined,
        teardownError: undefined,
        ...(settled ? { tornDownAt: now, teardownAt: undefined } : { teardownAt: (app.deletedAt ?? now) + SETTLE_MS }),
      });
      return null;
    }
    await passFailed(ctx, app, errors.join("; "));
    return null;
  },
});

/** The cron: deleted apps whose next pass is due, never tried ones first. */
export const sweepTeardowns = internalMutation({
  args: {},
  handler: async (ctx): Promise<{ started: number }> => {
    const due = await ctx.db
      .query("microApps")
      .withIndex("by_teardown", (q) => q.eq("status", "deleted").eq("tornDownAt", undefined).lte("teardownAt", Date.now()))
      .take(TEARDOWN_BATCH);
    for (const app of due) await ctx.scheduler.runAfter(0, internal.microApps.provision.teardown, { appId: app._id });
    return { started: due.length };
  },
});

/** By hand (`npx convex run`), once what an ALERT named is fixed: a pass now, and the count of failures from zero. */
export const retryTeardown = internalMutation({
  args: { appId: v.id("microApps") },
  handler: async (ctx, { appId }): Promise<{ started: boolean }> => {
    const app = await ctx.db.get(appId);
    if (!app || app.status !== "deleted" || app.tornDownAt !== undefined) return { started: false };
    await ctx.db.patch(appId, { teardownFailures: undefined, teardownError: undefined });
    await teardownAgain(ctx, appId);
    return { started: true };
  },
});

/**
 * Stops an app's builder on its host: the turn under way and any message
 * waiting (Flue keeps the abort, so a host that restarted honours it), then
 * its sandbox. A builder nobody spoke to and a sandbox that is gone are
 * both fine.
 */
async function stopBuilder({ sessionId, sandboxId }: TeardownPass["builders"][number]): Promise<void> {
  const target = flueTarget();
  if (!target) throw new Error("the builder's host is not configured (FLUE_MATE_URL)");
  const post = async (path: string, body?: object) =>
    await fetch(`${target.url}${path}`, {
      method: "POST",
      headers: {
        ...(target.token ? { Authorization: `Bearer ${target.token}` } : {}),
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(FLUE_TIMEOUT_MS),
    });
  const aborted = await post(`/agents/micro-app-builder/${encodeURIComponent(sessionId)}/abort`);
  if (!aborted.ok && aborted.status !== 404) throw new Error(`the running build was not stopped (HTTP ${aborted.status})`);
  // A 404 here is a host from before this route: tried again once it is updated.
  const stopped = await post("/jobs/micro-app-stop", { sessionId, ...(sandboxId ? { sandboxId } : {}) });
  if (!stopped.ok) throw new Error(`its sandbox was not stopped (HTTP ${stopped.status})`);
}

/** One pass over a deleted app (see "Teardown" above). */
export const teardown = internalAction({
  args: { appId: v.id("microApps") },
  handler: async (ctx, { appId }): Promise<null> => {
    const pass: TeardownPass | null = await ctx.runMutation(internal.microApps.provision.beginTeardown, { appId });
    if (!pass) return null;
    const { app, builders, settled } = pass;
    const { infra } = app;
    const errors: string[] = [];
    const step = async (what: string, work: () => Promise<void>) => {
      try {
        await work();
      } catch (error) {
        errors.push(`${what}: ${message(error)}`);
      }
    };
    const gone = (still: boolean) => {
      if (still) throw new Error("still there after it was removed");
    };

    // First, so nothing goes on being built, or spent, for an app that is gone.
    for (const builder of builders) await step("builder", () => stopBuilder(builder));

    // By the name made from the id as well as by what setup saved: a setup
    // that stopped half way saved nothing, and what it made is still ours.
    const name = resourceName(appId);
    await step("machine", async () => {
      const { machines } = providersFromEnv();
      for (const appName of new Set([name, infra?.machine.appName ?? name])) {
        await machines.destroyApp({ appName });
        if (settled) gone(await machines.exists({ appName }));
      }
    });
    await step("database", async () => {
      const { databases } = providersFromEnv();
      const projects = await databases.findProjects({ name });
      for (const projectId of new Set([...projects, ...(infra ? [infra.database.projectId] : [])])) {
        await databases.deleteProject({ projectId });
        if (settled) gone(await databases.exists({ projectId }));
      }
    });
    // The app's code, kept in the platform's bucket.
    const platformKeys = app.repo.key ? [app.repo.key] : [];
    await step("repository", async () => {
      // Every saved version's bundle, uploads that never became one, and
      // the one from before versions had their own.
      const listed = await providersFromEnv().files.listPlatformObjects({ prefix: repoPrefix(appId) });
      for (const key of [oldRepoKey(appId), ...listed]) if (!platformKeys.includes(key)) platformKeys.push(key);
      for (const key of platformKeys) await providersFromEnv().files.deletePlatformObject({ key });
    });
    await step("files", async () => {
      const { files } = providersFromEnv();
      await files.deletePrefix({ appId });
      const left = settled ? await files.leftovers({ appId, platformKeys }) : [];
      if (left.length > 0) throw new Error(`still there after they were removed: ${left.join(", ")}`);
    });
    await step("secrets", async () => {
      for (;;) {
        const { more }: { more: boolean } = await ctx.runMutation(internal.microApps.provision.dropSecrets, { appId });
        if (!more) break;
      }
    });
    await ctx.runMutation(internal.microApps.provision.endTeardown, { appId, settled, errors });
    return null;
  },
});

type SpaceFiles = Awaited<ReturnType<Providers["files"]["createPrefix"]>>;

/** The S3_* variables for one space's bucket and key. */
export function filesVariables(files: SpaceFiles): [string, string][] {
  const prefix = files.prefix.endsWith("/") ? files.prefix : `${files.prefix}/`;
  return [
    ["S3_ENDPOINT", files.endpoint],
    ["S3_REGION", files.region],
    ["S3_BUCKET", files.bucket],
    ["S3_PREFIX", prefix],
    ["S3_ACCESS_KEY_ID", files.accessKeyId],
    ["S3_SECRET_ACCESS_KEY", files.secretAccessKey],
  ];
}
