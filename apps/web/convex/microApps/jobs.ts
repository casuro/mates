import { ConvexError, v, type Infer } from "convex/values";
import { internalAction, internalMutation, mutation, query } from "../_generated/server";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import type { Doc, Id } from "../_generated/dataModel";
import { internal } from "../_generated/api";
import { appManagerOrGone, appsDomain, randomToken, requireAppManager, spaceHost } from "./access";
import { microAppsEnabled } from "./flag";
import type { Refusal } from "./platform";
import { usageDay } from "./usage";
import { PRODUCT_NAMES } from "../lib/product";

// Jobs: work an app does later, on a schedule, or again when it fails.
// A published app's machine sleeps
// when idle and restarts on every publish, so a timer inside it stops;
// Casuro keeps the clock instead and calls a route of the app, through the
// gateway, as one more signed request that wakes a sleeping machine. The
// work stays an ordinary Next.js route.
//
// - A schedule is declared in casuro.json ("jobs": [{ path, every }]) and
//   runs against the live app only, while it is live: armed when a release
//   goes live, disarmed when the app is paused, taken down or deleted.
//   Each schedule's tick re-arms itself with Convex's scheduler; nothing
//   polls every app.
// - An app enqueues a run of a declared job route (POST jobs.enqueue), in
//   the space whose token it used. A run of a paused or taken down app
//   waits, and goes when the app is live again.
// - A run that fails (an answer other than 2xx, no answer in time, the app
//   unreachable) is tried again after 30 s, then 60 s, doubling, until it
//   has had its tries; then it is failed, with why.

/** A declared job route as the platform keeps it: a schedule when `everyMinutes` is set. */
export const declaredJob = v.object({ path: v.string(), everyMinutes: v.optional(v.number()) });
export type DeclaredJob = Infer<typeof declaredJob>;

/** As Flue sends it from casuro.json, `every` still text ("1h"). */
export const sentJob = v.object({ path: v.string(), every: v.optional(v.string()) });

export const MAX_DECLARED_JOBS = 10;
export const MAX_JOB_PATH_CHARS = 120;
export const MIN_EVERY_MINUTES = 5;
export const MAX_EVERY_MINUTES = 24 * 60;
/** A payload is JSON text of at most this many characters. */
export const MAX_PAYLOAD_CHARS = 32 * 1024;
/** How far ahead an app may enqueue a run. */
export const MAX_DELAY_SECONDS = 30 * 24 * 60 * 60;
export const DEFAULT_RETRIES = 3;
export const MAX_RETRIES = 10;
/** The wait before the first try again; each one after doubles it. */
export const RETRY_BASE_MS = 30_000;
/** Runs not yet finished one app may have at once, both spaces together. */
export const MAX_PENDING_RUNS = 200;
/** Runs one space of an app may enqueue a day (UTC). */
export const MAX_ENQUEUES_PER_DAY = 2_000;
/** How long a call to the app may take before it counts as failed. */
export const CALL_TIMEOUT_MS = 60_000;
/** Finished runs are kept this long, and at most this many an app. */
export const KEEP_FINISHED_MS = 7 * 24 * 60 * 60 * 1000;
export const KEEP_FINISHED_RUNS = 100;
/** Runs shown to the owner. */
const RUNS_SHOWN = 30;
/** Rows deleted in one step when an app goes. */
const DROP_PAGE = 200;

// A path is exact: /api/ then letters, digits, - _ . and single slashes,
// with no empty, "." or ".." segment and no trailing slash.
const JOB_PATH = /^\/api(\/[A-Za-z0-9_.-]+)+$/;

/** Why a job path cannot be used, or null. */
export function jobPathProblem(path: string): string | null {
  if (path.length > MAX_JOB_PATH_CHARS) return `a job path is at most ${MAX_JOB_PATH_CHARS} characters`;
  if (!JOB_PATH.test(path)) return "a job path starts with /api/ and has only letters, digits, - _ . and /";
  if (path.split("/").some((segment) => segment === "." || segment === "..")) return "a job path has no . or .. part";
  return null;
}

/** Minutes from "5m" or "1h", or null outside 5 minutes to 24 hours. */
export function parseEvery(text: string): number | null {
  const match = /^\s*(\d{1,4})\s*(m|h)\s*$/i.exec(text);
  if (!match) return null;
  const minutes = Number(match[1]) * (match[2].toLowerCase() === "h" ? 60 : 1);
  return minutes >= MIN_EVERY_MINUTES && minutes <= MAX_EVERY_MINUTES ? minutes : null;
}

/** "1h", "90m": how a schedule is written back. */
export function formatEvery(minutes: number): string {
  return minutes % 60 === 0 ? `${minutes / 60}h` : `${minutes}m`;
}

/**
 * What a commit declared, cleaned on the server whatever Flue sent: valid
 * paths only, each once, an `every` outside its range dropped (the route is
 * then only enqueued), at most MAX_DECLARED_JOBS.
 */
export function cleanJobs(sent: { path: string; every?: string }[]): DeclaredJob[] {
  const seen = new Set<string>();
  const out: DeclaredJob[] = [];
  for (const job of sent) {
    if (out.length >= MAX_DECLARED_JOBS) break;
    if (typeof job.path !== "string" || jobPathProblem(job.path) || seen.has(job.path)) continue;
    seen.add(job.path);
    const everyMinutes = job.every === undefined ? null : parseEvery(job.every);
    out.push(everyMinutes === null ? { path: job.path } : { path: job.path, everyMinutes });
  }
  return out;
}

/**
 * The webhook routes left open once the job routes are taken out. A path
 * declared as both is a job: only Casuro's clock may call it, so it is
 * never opened to an outside service. Compared as the gateway compares a
 * job path (case aside), so no spelling of a job is a webhook.
 */
export function jobsWin(webhooks: readonly string[], jobs: readonly { path: string }[]): string[] {
  const taken = new Set(jobs.map((job) => job.path.toLowerCase()));
  return webhooks.filter((path) => !taken.has(path.toLowerCase()));
}

/** The wait before try `attempts + 1`, after `attempts` failed: 30 s, 60 s, 120 s ... */
export function retryDelayMs(attempts: number): number {
  return RETRY_BASE_MS * 2 ** Math.max(0, attempts - 1);
}

// ---------------------------------------------------------------------------
// The clock's signature (Convex to the gateway)
//
// The gateway admits a call as Casuro's clock only when it carries this
// signature, keyed by MICRO_APPS_GATEWAY_SECRET: the one secret Convex and
// the gateway already share (the gateway's bearer to the platform). A new
// secret would protect nothing more: whoever holds this one can already
// read every app's own gateway secret from the route API. The message
// starts with "clock." so it can never be mistaken for anything else
// signed with it, and names the host (so the app and space), the method,
// the path and the run.

export const CLOCK_HEADER = "x-casuro-clock";
export const CLOCK_SIGNATURE_HEADER = "x-casuro-clock-signature";

export type JobSource = "schedule" | "app" | "owner";
/** What the clock tells the gateway, and the gateway the app, about a call. */
export type ClockCall = { id: string; attempt: number; source: JobSource; at: number };

function base64urlText(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export async function hmacHex(key: string, message: string): Promise<string> {
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = new Uint8Array(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(message)));
  return Array.from(signature, (b) => b.toString(16).padStart(2, "0")).join("");
}

export function clockMessage(host: string, method: string, pathname: string, header: string): string {
  return `clock.${host.toLowerCase()}.${method.toUpperCase()}.${pathname}.${header}`;
}

/** The two headers the clock's call carries; mirrored by apps/web/micro-apps/gateway src/jobs.ts verifyClock. */
export async function clockHeaders(input: { secret: string; url: string; method?: string; call: ClockCall }): Promise<Record<string, string>> {
  const url = new URL(input.url);
  const { id, attempt, source, at } = input.call;
  const header = base64urlText(JSON.stringify({ id, attempt, source, at }));
  return {
    [CLOCK_HEADER]: header,
    [CLOCK_SIGNATURE_HEADER]: await hmacHex(input.secret, clockMessage(url.host, input.method ?? "POST", url.pathname, header)),
  };
}

// ---------------------------------------------------------------------------
// What is declared, and where

/** The job routes a space runs: the live release's for live, the latest saved version's for preview. */
async function declaredFor(ctx: QueryCtx | MutationCtx, app: Doc<"microApps">, space: "live" | "preview"): Promise<DeclaredJob[]> {
  if (space === "preview") return app.jobs ?? [];
  const live = app.liveReleaseId ? await ctx.db.get(app.liveReleaseId) : null;
  return live?.jobs ?? [];
}

/** The job routes a commit declared, for a release of it: the commit's own, else the app's latest. */
export async function jobsForCommit(ctx: QueryCtx | MutationCtx, app: Doc<"microApps">, sha: string): Promise<DeclaredJob[]> {
  const commits = await ctx.db
    .query("microAppCommits")
    .withIndex("by_app_sha", (q) => q.eq("appId", app._id).eq("sha", sha))
    .take(5);
  // The latest row for the sha: a playbook's copy and a later turn can both name it.
  commits.sort((a, b) => b.at - a.at);
  return commits[0]?.jobs ?? app.jobs ?? [];
}

/** Whether the live space runs jobs now: published, live, not taken down, Apps on. */
function liveRuns(app: Doc<"microApps">): boolean {
  return app.status === "live" && !app.takenDown && Boolean(app.liveReleaseId) && microAppsEnabled(app.organizationId);
}

/** Whether a space's runs are held for now (they go when the app is live again). */
function held(app: Doc<"microApps">): boolean {
  return app.status === "paused" || Boolean(app.takenDown);
}

// ---------------------------------------------------------------------------
// Schedules

/**
 * Makes the app's schedules match what is live: one row per scheduled job
 * of the live release while the app is live, none otherwise. A schedule
 * that is unchanged keeps its next run; a new or changed one runs first one
 * interval from now. Called when a release goes live, and when the app is
 * paused, resumed, taken down, restored or saved. With `wake`, the runs
 * held while it was paused are scheduled again.
 */
export async function armSchedules(ctx: MutationCtx, appId: Id<"microApps">, { wake = false } = {}): Promise<void> {
  const app = await ctx.db.get(appId);
  if (!app) return;
  const now = Date.now();
  const wanted = liveRuns(app) ? (await declaredFor(ctx, app, "live")).filter((j) => j.everyMinutes !== undefined) : [];
  const rows = await ctx.db
    .query("microAppJobSchedules")
    .withIndex("by_app", (q) => q.eq("appId", appId))
    .take(MAX_DECLARED_JOBS * 2);
  const kept = new Set<string>();
  for (const row of rows) {
    const same = wanted.find((j) => j.path === row.path && j.everyMinutes === row.everyMinutes);
    if (same && !kept.has(row.path)) kept.add(row.path);
    // Its pending tick finds no row, or another token, and does nothing.
    else await ctx.db.delete(row._id);
  }
  for (const job of wanted) {
    if (kept.has(job.path)) continue;
    const everyMinutes = job.everyMinutes as number;
    const token = randomToken();
    const nextRunAt = now + everyMinutes * 60_000;
    const scheduleId = await ctx.db.insert("microAppJobSchedules", {
      appId,
      path: job.path,
      everyMinutes,
      nextRunAt,
      token,
      createdAt: now,
      updatedAt: now,
    });
    await ctx.scheduler.runAfter(nextRunAt - now, internal.microApps.jobs.tick, { scheduleId, token });
  }
  if (wake && !held(app)) {
    const waiting = await ctx.db
      .query("microAppJobRuns")
      .withIndex("by_app_state", (q) => q.eq("appId", appId).eq("state", "queued"))
      .take(MAX_PENDING_RUNS);
    // A run that was already scheduled runs once: the first to claim it wins.
    for (const run of waiting) await ctx.scheduler.runAfter(Math.max(0, run.dueAt - now), internal.microApps.jobs.run, { runId: run._id });
  }
}

/** A schedule's time came: one run of its job, unless the last one has not finished, and the next tick. */
export const tick = internalMutation({
  args: { scheduleId: v.id("microAppJobSchedules"), token: v.string() },
  handler: async (ctx, { scheduleId, token }) => {
    const schedule = await ctx.db.get(scheduleId);
    if (!schedule || schedule.token !== token) return null;
    const app = await ctx.db.get(schedule.appId);
    if (!app || !liveRuns(app)) {
      await ctx.db.delete(scheduleId);
      return null;
    }
    const now = Date.now();
    const busy =
      (await ctx.db
        .query("microAppJobRuns")
        .withIndex("by_app_path_state", (q) => q.eq("appId", app._id).eq("path", schedule.path).eq("state", "queued"))
        .first()) ??
      (await ctx.db
        .query("microAppJobRuns")
        .withIndex("by_app_path_state", (q) => q.eq("appId", app._id).eq("path", schedule.path).eq("state", "running"))
        .first());
    // One run of a job at a time: a tick that finds the last still going, or
    // still waiting to try again, skips its turn.
    if (!busy) await queueRun(ctx, app, { space: "live", path: schedule.path, source: "schedule", dueAt: now, retries: DEFAULT_RETRIES });
    const every = schedule.everyMinutes * 60_000;
    let nextRunAt = schedule.nextRunAt + every;
    if (nextRunAt <= now) nextRunAt = now + every;
    await ctx.db.patch(scheduleId, { nextRunAt, updatedAt: now });
    await ctx.scheduler.runAfter(nextRunAt - now, internal.microApps.jobs.tick, { scheduleId, token });
    return null;
  },
});

// ---------------------------------------------------------------------------
// Runs

async function queueRun(
  ctx: MutationCtx,
  app: Doc<"microApps">,
  input: { space: "live" | "preview"; path: string; source: JobSource; dueAt: number; retries: number; payload?: string },
): Promise<Id<"microAppJobRuns">> {
  const now = Date.now();
  const runId = await ctx.db.insert("microAppJobRuns", {
    appId: app._id,
    space: input.space,
    path: input.path,
    source: input.source,
    ...(input.payload !== undefined ? { payload: input.payload } : {}),
    dueAt: input.dueAt,
    attempts: 0,
    maxAttempts: 1 + input.retries,
    state: "queued",
    createdAt: now,
    updatedAt: now,
  });
  await ctx.scheduler.runAfter(Math.max(0, input.dueAt - now), internal.microApps.jobs.run, { runId });
  return runId;
}

/** Runs of the app not finished yet, counted up to `limit`. */
async function pendingCount(ctx: MutationCtx, appId: Id<"microApps">, limit: number): Promise<number> {
  let count = 0;
  for (const state of ["queued", "running"] as const) {
    const rows = await ctx.db
      .query("microAppJobRuns")
      .withIndex("by_app_state", (q) => q.eq("appId", appId).eq("state", state))
      .take(limit - count);
    count += rows.length;
    if (count >= limit) break;
  }
  return count;
}

const refuse = (status: Refusal["status"], error: string): Refusal => ({ ok: false, status, error });

/**
 * An app's own enqueue (http.ts, POST jobs.enqueue), already authenticated
 * by its token, which names the space. The path must be a job route the
 * space declares, so the gateway refuses it to anyone but the clock.
 */
export const enqueueFromApp = internalMutation({
  args: {
    appId: v.id("microApps"),
    space: v.union(v.literal("live"), v.literal("preview")),
    path: v.string(),
    payload: v.optional(v.string()),
    delaySeconds: v.optional(v.number()),
    retries: v.optional(v.number()),
  },
  handler: async (ctx, { appId, space, path, payload, delaySeconds, retries }): Promise<{ ok: true; id: Id<"microAppJobRuns"> } | Refusal> => {
    const app = await ctx.db.get(appId);
    if (!app || app.status === "deleted") return refuse(403, "This app was deleted");
    if (held(app)) return refuse(403, "This app is paused");
    if (space === "live" && !app.liveReleaseId) return refuse(403, "This app is not published");
    const declared = await declaredFor(ctx, app, space);
    if (!declared.some((j) => j.path === path)) {
      return refuse(400, `${path} is not a job route of this ${space === "live" ? "published version" : "preview"}: declare it in casuro.json "jobs"`);
    }
    if (payload !== undefined && payload.length > MAX_PAYLOAD_CHARS) return refuse(400, `A payload is at most ${MAX_PAYLOAD_CHARS} characters of JSON`);
    if ((await pendingCount(ctx, appId, MAX_PENDING_RUNS)) >= MAX_PENDING_RUNS) {
      return refuse(429, `At most ${MAX_PENDING_RUNS} jobs may wait at once`);
    }
    const day = usageDay(space);
    const usage = await ctx.db
      .query("microAppUsage")
      .withIndex("by_app_day", (q) => q.eq("appId", appId).eq("day", day))
      .unique();
    if ((usage?.jobs ?? 0) >= MAX_ENQUEUES_PER_DAY) return refuse(429, `At most ${MAX_ENQUEUES_PER_DAY} jobs a day`);
    if (usage) await ctx.db.patch(usage._id, { jobs: (usage.jobs ?? 0) + 1 });
    else await ctx.db.insert("microAppUsage", { appId, day, requests: 0, aiMicros: 0, jobs: 1 });
    const id = await queueRun(ctx, app, {
      space,
      path,
      source: "app",
      dueAt: Date.now() + Math.round((delaySeconds ?? 0) * 1000),
      retries: retries ?? DEFAULT_RETRIES,
      ...(payload !== undefined ? { payload } : {}),
    });
    return { ok: true, id };
  },
});

/** The call a run makes: its address, body and the clock's facts. */
type Call = { url: string; payload: string | null; call: ClockCall; space: "live" | "preview" };

/**
 * Takes a due run for one try: marks it running and counts the try. Null
 * when there is nothing to do now: not queued (another call took it), not
 * due yet (an earlier schedule of it), or held while the app is paused.
 * A run that can never go (its app gone or never published) is failed.
 */
export const claim = internalMutation({
  args: { runId: v.id("microAppJobRuns") },
  handler: async (ctx, { runId }): Promise<Call | null> => {
    const run = await ctx.db.get(runId);
    if (!run || run.state !== "queued") return null;
    const now = Date.now();
    if (run.dueAt > now + 1000) return null;
    const app = await ctx.db.get(run.appId);
    const never = (error: string) => ctx.db.patch(runId, { state: "failed", lastError: error, finishedAt: now, updatedAt: now });
    if (!app || app.status === "deleted") {
      await never("The app was deleted");
      return null;
    }
    if (held(app)) return null;
    if (!microAppsEnabled(app.organizationId)) {
      await never("Apps is not enabled for this account");
      return null;
    }
    if (run.space === "live" && (app.status !== "live" || !app.liveReleaseId)) {
      await never("The app is not published");
      return null;
    }
    const domain = appsDomain();
    if (!domain) {
      await never("The apps domain is not configured");
      return null;
    }
    const attempt = run.attempts + 1;
    await ctx.db.patch(runId, { state: "running", attempts: attempt, startedAt: now, updatedAt: now });
    // A call that never reports back (its action lost) still ends.
    await ctx.scheduler.runAfter(CALL_TIMEOUT_MS + 60_000, internal.microApps.jobs.expire, { runId, attempt });
    return {
      url: `https://${spaceHost(app.slug, run.space, domain)}${run.path}`,
      payload: run.payload ?? null,
      call: { id: runId, attempt, source: run.source, at: now },
      space: run.space,
    };
  },
});

/** Why a call failed, in a few words, from its answer. */
export function failureText(status: number, space: "live" | "preview"): string {
  if (space === "preview" && status === 502) return "The preview was not running (it sleeps while its builder is closed)";
  if (status === 403) return `Refused (403): the route must accept ${PRODUCT_NAMES} clock (isJob)`;
  if (status === 503) return "The app was paused";
  return `The app answered ${status}`;
}

/** Calls the app's route as Casuro's clock, once, and records how it went. */
export const run = internalAction({
  args: { runId: v.id("microAppJobRuns") },
  handler: async (ctx, { runId }): Promise<null> => {
    const call: Call | null = await ctx.runMutation(internal.microApps.jobs.claim, { runId });
    if (!call) return null;
    const secret = process.env.MICRO_APPS_GATEWAY_SECRET;
    let outcome: { ok: boolean; status?: number; error?: string };
    if (!secret) {
      outcome = { ok: false, error: "The clock is not configured (MICRO_APPS_GATEWAY_SECRET)" };
    } else {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), CALL_TIMEOUT_MS);
      try {
        const response = await fetch(call.url, {
          method: "POST",
          headers: {
            ...(await clockHeaders({ secret, url: call.url, call: call.call })),
            ...(call.payload !== null ? { "content-type": "application/json" } : {}),
          },
          body: call.payload ?? undefined,
          redirect: "manual",
          signal: controller.signal,
        });
        await response.body?.cancel().catch(() => undefined);
        outcome = response.ok
          ? { ok: true, status: response.status }
          : { ok: false, status: response.status, error: failureText(response.status, call.space) };
      } catch {
        outcome = { ok: false, error: controller.signal.aborted ? `No answer within ${CALL_TIMEOUT_MS / 1000} s` : "The app could not be reached" };
      } finally {
        clearTimeout(timer);
      }
    }
    await ctx.runMutation(internal.microApps.jobs.finish, { runId, attempt: call.call.attempt, ...outcome });
    return null;
  },
});

/** One try's result: done, queued to try again after its wait, or failed for good. */
async function settle(ctx: MutationCtx, run: Doc<"microAppJobRuns">, outcome: { ok: boolean; status?: number; error?: string }) {
  const now = Date.now();
  const status = outcome.status !== undefined ? { lastStatus: outcome.status } : {};
  if (outcome.ok) {
    await ctx.db.patch(run._id, { state: "succeeded", lastError: undefined, ...status, finishedAt: now, updatedAt: now });
  } else if (run.attempts < run.maxAttempts) {
    const dueAt = now + retryDelayMs(run.attempts);
    await ctx.db.patch(run._id, { state: "queued", dueAt, lastError: outcome.error ?? "Failed", ...status, updatedAt: now });
    await ctx.scheduler.runAfter(dueAt - now, internal.microApps.jobs.run, { runId: run._id });
    return;
  } else {
    await ctx.db.patch(run._id, { state: "failed", lastError: outcome.error ?? "Failed", ...status, finishedAt: now, updatedAt: now });
  }
  await trim(ctx, run.appId, now);
}

export const finish = internalMutation({
  args: {
    runId: v.id("microAppJobRuns"),
    attempt: v.number(),
    ok: v.boolean(),
    status: v.optional(v.number()),
    error: v.optional(v.string()),
  },
  handler: async (ctx, { runId, attempt, ok, status, error }) => {
    const run = await ctx.db.get(runId);
    // A try the watchdog already ended, or a late answer to an older try.
    if (!run || run.state !== "running" || run.attempts !== attempt) return null;
    await settle(ctx, run, { ok, ...(status !== undefined ? { status } : {}), ...(error ? { error: error.slice(0, 300) } : {}) });
    return null;
  },
});

/** The watchdog: a try still running long after its time is a failed one. */
export const expire = internalMutation({
  args: { runId: v.id("microAppJobRuns"), attempt: v.number() },
  handler: async (ctx, { runId, attempt }) => {
    const run = await ctx.db.get(runId);
    if (!run || run.state !== "running" || run.attempts !== attempt) return null;
    await settle(ctx, run, { ok: false, error: `No answer within ${CALL_TIMEOUT_MS / 1000} s` });
    return null;
  },
});

/** Old finished runs go: those past KEEP_FINISHED_MS, and those beyond the newest KEEP_FINISHED_RUNS. */
async function trim(ctx: MutationCtx, appId: Id<"microApps">, now: number) {
  const old = await ctx.db
    .query("microAppJobRuns")
    .withIndex("by_app_finished", (q) => q.eq("appId", appId).gte("finishedAt", 0).lt("finishedAt", now - KEEP_FINISHED_MS))
    .take(20);
  for (const row of old) await ctx.db.delete(row._id);
  const newest = await ctx.db
    .query("microAppJobRuns")
    .withIndex("by_app_finished", (q) => q.eq("appId", appId).gte("finishedAt", 0))
    .order("desc")
    .take(KEEP_FINISHED_RUNS + 20);
  for (const row of newest.slice(KEEP_FINISHED_RUNS)) await ctx.db.delete(row._id);
}

/** A deleted app's schedules and runs go with it, a page at a time. */
export const dropForApp = internalMutation({
  args: { appId: v.id("microApps") },
  handler: async (ctx, { appId }) => {
    const schedules = await ctx.db
      .query("microAppJobSchedules")
      .withIndex("by_app", (q) => q.eq("appId", appId))
      .take(DROP_PAGE);
    for (const row of schedules) await ctx.db.delete(row._id);
    const runs = await ctx.db
      .query("microAppJobRuns")
      .withIndex("by_app_created", (q) => q.eq("appId", appId))
      .take(DROP_PAGE);
    for (const row of runs) await ctx.db.delete(row._id);
    if (schedules.length === DROP_PAGE || runs.length === DROP_PAGE) {
      await ctx.scheduler.runAfter(0, internal.microApps.jobs.dropForApp, { appId });
    }
    return null;
  },
});

// ---------------------------------------------------------------------------
// For the owner (the Jobs tab of an app's Publish page)

export const forApp = query({
  args: { appId: v.id("microApps") },
  handler: async (ctx, { appId }) => {
    const managed = await appManagerOrGone(ctx, appId);
    if (!managed) return null;
    const { app } = managed;
    const declared = await declaredFor(ctx, app, "live");
    const schedules = await ctx.db
      .query("microAppJobSchedules")
      .withIndex("by_app", (q) => q.eq("appId", appId))
      .take(MAX_DECLARED_JOBS * 2);
    const runs = await ctx.db
      .query("microAppJobRuns")
      .withIndex("by_app_created", (q) => q.eq("appId", appId))
      .order("desc")
      .take(RUNS_SHOWN);
    return {
      // What the published version declares, each with when it runs next.
      jobs: declared.map((job) => ({
        path: job.path,
        every: job.everyMinutes !== undefined ? formatEvery(job.everyMinutes) : null,
        nextRunAt: schedules.find((s) => s.path === job.path)?.nextRunAt ?? null,
      })),
      // The latest saved version declares some that are not published yet.
      unpublished: (app.jobs ?? []).filter((job) => !declared.some((d) => d.path === job.path)).map((job) => job.path),
      canRun: liveRuns(app),
      runs: runs.map((r) => ({
        _id: r._id,
        path: r.path,
        space: r.space,
        source: r.source,
        state: r.state,
        attempts: r.attempts,
        maxAttempts: r.maxAttempts,
        lastError: r.lastError ?? null,
        dueAt: r.dueAt,
        createdAt: r.createdAt,
        finishedAt: r.finishedAt ?? null,
      })),
    };
  },
});

/** The owner's "Run now": one run of a published job route, at once. */
export const runNow = mutation({
  args: { appId: v.id("microApps"), path: v.string() },
  handler: async (ctx, { appId, path }) => {
    const { app } = await requireAppManager(ctx, appId);
    if (!liveRuns(app)) throw new ConvexError("Jobs run while the app is published and live");
    if (!(await declaredFor(ctx, app, "live")).some((j) => j.path === path)) throw new ConvexError("That is not a job of the published version");
    if ((await pendingCount(ctx, appId, MAX_PENDING_RUNS)) >= MAX_PENDING_RUNS) throw new ConvexError(`At most ${MAX_PENDING_RUNS} jobs may wait at once`);
    await queueRun(ctx, app, { space: "live", path, source: "owner", dueAt: Date.now(), retries: DEFAULT_RETRIES });
    return null;
  },
});
