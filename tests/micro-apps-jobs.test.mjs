import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { backend } from "./micro-apps-db.mjs";

// Jobs: what an app declares, the
// queue and the clock in Convex (limits, retries and their waits, a paused
// app, a deleted app's rows, re-arming on a commit and a publish), the HTTP
// endpoint, the gateway (the clock admitted, everyone else refused, a forged
// mark stripped), the starter's check and its isJob, and one call taken all
// the way from Convex through the gateway to the app.

process.env.AI_KEY_ENC_SECRET = "test-encryption-secret";
process.env.MICRO_APPS_ORGS = "organizations:team";
process.env.APPS_DOMAIN = "mates-apps.example";
process.env.FLUE_AGENT_SECRET = "server-secret";
process.env.MICRO_APPS_GATEWAY_SECRET = "gateway-bearer";

const STARTER = join(import.meta.dir, "../apps/agents/flue/template-app");
const jobs = await import("../apps/web/convex/microApps/jobs.ts");
const http = await import("../apps/web/convex/microApps/http.ts");
const project = await import("../apps/agents/flue/src/sandboxes/app-project.ts");
const platformFiles = await import("../apps/agents/flue/src/sandboxes/platform-files.ts");
const gatewayJobs = await import("../apps/web/micro-apps/gateway/src/jobs.ts");
const { createGateway } = await import("../apps/web/micro-apps/gateway/src/gateway.ts");
const jobHeader = await import(join(STARTER, "src/casuro/job-header.ts"));
const starterSignature = await import(join(STARTER, "src/casuro/signature.ts"));
const checkJobs = await import(join(STARTER, "scripts/check-jobs.mjs"));
const visit = await import(join(STARTER, "scripts/visit.mjs"));

let apps, builder, releases, publicApps;
beforeAll(async () => {
  apps = await import("../apps/web/convex/microApps/apps.ts");
  builder = await import("../apps/web/convex/microApps/builder.ts");
  releases = await import("../apps/web/convex/microApps/releases.ts");
  publicApps = await import("../apps/web/convex/microApps/publicApps.ts");
});

// Convex's clock, moved by hand.
const realNow = Date.now;
const time = { now: 1_800_000_000_000 };
const realFetch = globalThis.fetch;
afterAll(() => {
  Date.now = realNow;
  globalThis.fetch = realFetch;
});

const APP = "microApps:a1";
const LIVE_TOKEN = "live-token";
const PREVIEW_TOKEN = "preview-token";
const RECONCILE = { path: "/api/jobs/reconcile", everyMinutes: 60 };
const GRADE = { path: "/api/jobs/grade" };
const sha = (c) => c.repeat(40);

let b;
let answers; // what the app answers each call, in turn; the last repeats
let seen; // each call the clock made

async function seed({ status = "live", released = [RECONCILE, GRADE], saved, takenDown } = {}) {
  b = backend({
    users: [
      { _id: "users:owner", clerkId: "c-owner", email: "owner@team.test" },
      { _id: "users:stranger", clerkId: "c-stranger", email: "x@else.test" },
    ],
    organizations: [{ _id: "organizations:team", name: "Team", kind: "organization" }],
    memberships: [{ orgId: "organizations:team", userId: "users:owner", role: "owner", status: "active" }],
    microApps: [
      {
        _id: APP,
        organizationId: "organizations:team",
        createdBy: "users:owner",
        name: "Tracker",
        slug: "tracker",
        status,
        visibility: "private",
        tokenHash: await http.sha256Hex(LIVE_TOKEN),
        previewTokenHash: await http.sha256Hex(PREVIEW_TOKEN),
        ...(released ? { liveReleaseId: "microAppReleases:r1" } : {}),
        sessionId: "microAppSessions:s1",
        jobs: saved ?? released ?? [],
        ...(takenDown ? { takenDown: { at: 1, reason: "spam" } } : {}),
        repo: { kind: "casuro", key: "_platform/repos/a1.bundle" },
        infra: { machine: { provider: "fly", appName: "casuro-a1" }, database: { provider: "neon", projectId: "p", liveBranchId: "l", previewBranchId: "v" }, files: { bucket: "b", prefix: "files/" } },
        createdAt: 1,
        updatedAt: 1,
      },
    ],
    microAppReleases: released
      ? [{ _id: "microAppReleases:r1", appId: APP, number: 1, commit: sha("a"), tag: "release-1", status: "live", image: "img:1", jobs: released, createdBy: "users:owner", createdAt: 1, updatedAt: 1 }]
      : [],
    microAppSessions: [
      { _id: "microAppSessions:s1", appId: APP, organizationId: "organizations:team", createdBy: "users:owner", stage: "build", headCommit: sha("a"), createdAt: 1, updatedAt: 1 },
    ],
  });
}

beforeEach(async () => {
  time.now = 1_800_000_000_000;
  Date.now = () => time.now;
  answers = [() => new Response("ok")];
  seen = [];
  globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    seen.push({ request, body: await request.clone().text(), at: time.now });
    const answer = answers.length > 1 ? answers.shift() : answers[0];
    return answer(request);
  };
  await seed();
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

const app = () => b.rows("microApps").find((a) => a._id === APP);
const runs = () => b.rows("microAppJobRuns");
const schedules = () => b.rows("microAppJobSchedules");
const pending = (name) => b.scheduled.filter((s) => s.name === name);

/** Takes the first scheduled call of `name`, moves the clock by its delay, and runs it. */
async function next(name) {
  const at = b.scheduled.findIndex((s) => s.name === name);
  if (at < 0) throw new Error(`nothing scheduled as ${name}`);
  const [job] = b.scheduled.splice(at, 1);
  time.now += b.delayOf(job) ?? 0;
  return await b.ctx.runAction(job.name, job.args);
}

const enqueue = (args) => b.ctx.runMutation("microApps/jobs:enqueueFromApp", { appId: APP, space: "live", ...args });

// ---------------------------------------------------------------------------

describe("what an app declares", () => {
  test("a path is exact, under /api/, in a safe charset, at most 120 characters", () => {
    expect(jobs.jobPathProblem("/api/jobs/reconcile")).toBeNull();
    expect(jobs.jobPathProblem("/api/jobs/ashby.sync_v2")).toBeNull();
    for (const bad of ["/jobs/x", "/api", "/api/", "/api/jobs/", "/api//x", "/api/../admin", "/api/./x", "/api/x?y=1", "/api/x y", "/api/%2e", "api/x", `/api/${"x".repeat(120)}`]) {
      expect(jobs.jobPathProblem(bad)).not.toBeNull();
    }
  });

  test("every is minutes or hours, from 5m to 24h", () => {
    expect(jobs.parseEvery("5m")).toBe(5);
    expect(jobs.parseEvery("1h")).toBe(60);
    expect(jobs.parseEvery("24h")).toBe(1440);
    expect(jobs.parseEvery("90m")).toBe(90);
    for (const bad of ["4m", "25h", "1d", "1", "h", "-5m", "1.5h"]) expect(jobs.parseEvery(bad)).toBeNull();
    expect(jobs.formatEvery(60)).toBe("1h");
    expect(jobs.formatEvery(90)).toBe("90m");
  });

  test("the server cleans what a commit sends: valid, each once, at most ten", () => {
    const sent = [
      { path: "/api/jobs/a", every: "1h" },
      { path: "/api/jobs/a", every: "5m" },
      { path: "/nope" },
      { path: "/api/jobs/b", every: "1m" }, // out of range: kept, enqueued only
      ...Array.from({ length: 12 }, (_, i) => ({ path: `/api/jobs/n${i}` })),
    ];
    const clean = jobs.cleanJobs(sent);
    expect(clean).toHaveLength(10);
    expect(clean[0]).toEqual({ path: "/api/jobs/a", everyMinutes: 60 });
    expect(clean[1]).toEqual({ path: "/api/jobs/b" });
  });

  test("Flue reads casuro.json jobs by the same rules, in its own function", () => {
    const text = JSON.stringify({ name: "x", secrets: [], jobs: [{ path: "/api/jobs/a", every: "15m" }, { path: "/api/jobs/b" }, { path: "/x" }, { path: "/api/jobs/c", every: "2d" }, { path: "/api/jobs/a" }] });
    expect(project.declaredJobsFrom(text)).toEqual([{ path: "/api/jobs/a", every: "15m" }, { path: "/api/jobs/b" }]);
    expect(project.declaredJobsFrom(null)).toEqual([]);
    expect(project.declaredJobsFrom("{not json")).toEqual([]);
    expect(project.declaredJobsFrom(JSON.stringify({ name: "x", secrets: [] }))).toEqual([]);
  });

  test("declare_job adds a job to casuro.json, keeps its secrets, changes a schedule in place, refuses an eleventh", () => {
    const start = JSON.stringify({ name: "x", secrets: [{ name: "K", description: "k" }] });
    let text = project.addJobToManifest(start, { path: "/api/jobs/a", every: "1h" });
    text = project.addJobToManifest(text, { path: "/api/jobs/a", every: "5m" });
    text = project.addJobToManifest(text, { path: "/api/jobs/b" });
    const manifest = JSON.parse(text);
    expect(manifest.secrets).toEqual([{ name: "K", description: "k" }]);
    expect(manifest.jobs).toEqual([{ path: "/api/jobs/a", every: "5m" }, { path: "/api/jobs/b" }]);
    expect(() => project.addJobToManifest(text, { path: "/admin" })).toThrow();
    expect(() => project.addJobToManifest(text, { path: "/api/jobs/c", every: "1m" })).toThrow();
    for (let i = 0; i < 8; i++) text = project.addJobToManifest(text, { path: `/api/jobs/n${i}` });
    expect(() => project.addJobToManifest(text, { path: "/api/jobs/eleventh" })).toThrow(/at most 10/);
    expect(project.addJobToManifest(null, { path: "/api/jobs/a" })).toContain('"secrets": []');
  });
});

// ---------------------------------------------------------------------------

describe("schedules", () => {
  test("armed from the live release while live: a tick an interval from now, which re-arms itself", async () => {
    await jobs.armSchedules(b.ctx, APP);
    expect(schedules()).toHaveLength(1);
    const [row] = schedules();
    expect(row).toMatchObject({ path: "/api/jobs/reconcile", everyMinutes: 60, nextRunAt: time.now + 3_600_000 });
    expect(pending("microApps/jobs:tick")).toEqual([{ name: "microApps/jobs:tick", args: { scheduleId: row._id, token: row.token } }]);
    expect(b.delayOf(pending("microApps/jobs:tick")[0])).toBe(3_600_000);

    await next("microApps/jobs:tick");
    expect(runs()).toHaveLength(1);
    expect(runs()[0]).toMatchObject({ path: "/api/jobs/reconcile", space: "live", source: "schedule", state: "queued", maxAttempts: 4 });
    // The next tick, one hour on.
    expect(b.delayOf(pending("microApps/jobs:tick")[0])).toBe(3_600_000);
    expect(schedules()[0].nextRunAt).toBe(time.now + 3_600_000);

    // Armed again with nothing changed: the same row, the same next run.
    await jobs.armSchedules(b.ctx, APP);
    expect(schedules()).toEqual([row]);
  });

  test("a tick skips its turn while the last run has not finished", async () => {
    await jobs.armSchedules(b.ctx, APP);
    await next("microApps/jobs:tick");
    await next("microApps/jobs:tick");
    expect(runs()).toHaveLength(1);
  });

  test("a commit saves its jobs on the app and the commit, and changes nothing live until it is published", async () => {
    await jobs.armSchedules(b.ctx, APP);
    const before = schedules()[0];
    await b.call(builder.recordTurn, {
      secret: "server-secret",
      sessionId: "microAppSessions:s1",
      sha: sha("b"),
      message: "Every 15 minutes",
      files: ["casuro.json"],
      jobs: [{ path: "/api/jobs/reconcile", every: "15m" }, { path: "/api/jobs/push" }, { path: "/bad" }],
    });
    const declared = [{ path: "/api/jobs/reconcile", everyMinutes: 15 }, { path: "/api/jobs/push" }];
    expect(app().jobs).toEqual(declared);
    expect(b.rows("microAppCommits").find((c) => c.sha === sha("b")).jobs).toEqual(declared);
    // Re-armed against what is live, which is still the hourly one.
    expect(schedules()).toEqual([before]);

    // Published: the release carries the commit's jobs, and going live re-arms.
    await b.call(releases.release, { appId: APP, commit: sha("b") }, "c-owner");
    const release = b.rows("microAppReleases").find((r) => r.commit === sha("b"));
    expect(release.jobs).toEqual(declared);
    await b.ctx.db.patch(release._id, { status: "starting" });
    await b.ctx.runMutation("microApps/releases:markLive", { releaseId: release._id, machineId: "m-2" });
    expect(schedules()).toHaveLength(1);
    expect(schedules()[0]).toMatchObject({ everyMinutes: 15, nextRunAt: time.now + 15 * 60_000 });
    expect(schedules()[0].token).not.toBe(before.token);

    // The old schedule's tick finds its row gone and does nothing.
    const stale = b.scheduled.find((s) => s.name === "microApps/jobs:tick" && s.args.token === before.token);
    await b.ctx.runMutation(stale.name, stale.args);
    expect(runs()).toHaveLength(0);
  });

  test("a rollback carries the jobs of the version it restores", async () => {
    await b.ctx.db.insert("microAppReleases", { appId: APP, number: 2, commit: sha("c"), tag: "release-2", status: "live", image: "img:2", jobs: [], createdBy: "users:owner", createdAt: 2, updatedAt: 2 });
    await b.ctx.db.patch("microAppReleases:r1", { status: "superseded" });
    const r2 = b.rows("microAppReleases").find((r) => r.number === 2);
    await b.ctx.db.patch(APP, { liveReleaseId: r2._id });
    const { releaseId } = await b.call(releases.rollback, { appId: APP, releaseId: "microAppReleases:r1" }, "c-owner");
    expect(b.rows("microAppReleases").find((r) => r._id === releaseId).jobs).toEqual([RECONCILE, GRADE]);
  });

  test("a paused app has no schedules and its runs wait; resumed, both come back", async () => {
    await jobs.armSchedules(b.ctx, APP);
    const { id } = await enqueue({ path: GRADE.path });
    await b.call(apps.pause, { appId: APP }, "c-owner");
    expect(schedules()).toHaveLength(0);
    expect(await enqueue({ path: GRADE.path })).toEqual({ ok: false, status: 403, error: "This app is paused" });

    // The run's time comes while paused: nothing is called, it stays queued.
    await next("microApps/jobs:run");
    expect(seen).toHaveLength(0);
    expect(runs().find((r) => r._id === id).state).toBe("queued");
    expect(pending("microApps/jobs:run")).toHaveLength(0);

    await b.call(apps.resume, { appId: APP }, "c-owner");
    expect(schedules()).toHaveLength(1);
    expect(pending("microApps/jobs:run")).toHaveLength(1);
    await next("microApps/jobs:run");
    expect(seen).toHaveLength(1);
    expect(runs().find((r) => r._id === id).state).toBe("succeeded");
  });

  test("a taken down app runs nothing until it is restored", async () => {
    await jobs.armSchedules(b.ctx, APP);
    await b.ctx.runMutation("microApps/publicApps:takeDown", { appId: APP, reason: "spam" });
    expect(schedules()).toHaveLength(0);
    expect((await enqueue({ path: GRADE.path })).status).toBe(403);
    await b.ctx.runMutation("microApps/publicApps:restoreTakenDown", { appId: APP });
    expect(schedules()).toHaveLength(1);
  });

  test("a deleted app's schedules and runs go with it", async () => {
    await jobs.armSchedules(b.ctx, APP);
    for (let i = 0; i < 3; i++) await enqueue({ path: GRADE.path });
    await b.call(apps.remove, { appId: APP }, "c-owner");
    expect(pending("microApps/jobs:dropForApp")).toHaveLength(1);
    await b.drain(["microApps/jobs:dropForApp"]);
    expect(runs()).toHaveLength(0);
    expect(schedules()).toHaveLength(0);
    // A tick or run still scheduled does nothing.
    await b.drain(["microApps/jobs:tick", "microApps/jobs:run"]);
    expect(runs()).toHaveLength(0);
    expect(seen).toHaveLength(0);
  });

  test("a draft app (never published) has no schedules", async () => {
    await seed({ status: "draft", released: null, saved: [RECONCILE] });
    await jobs.armSchedules(b.ctx, APP);
    expect(schedules()).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------

describe("runs", () => {
  test("a call is a POST to the space's address with the payload, signed as the clock", async () => {
    await enqueue({ path: GRADE.path, payload: '{"applicant":7}' });
    await next("microApps/jobs:run");
    const [{ request, body }] = seen;
    expect(request.method).toBe("POST");
    expect(request.url).toBe("https://tracker.mates-apps.example/api/jobs/grade");
    expect(body).toBe('{"applicant":7}');
    expect(request.headers.get("content-type")).toBe("application/json");
    const job = await gatewayJobs.verifyClock(request, "gateway-bearer", time.now);
    expect(job).toMatchObject({ id: runs()[0]._id, attempt: 1, source: "app" });
    expect(runs()[0]).toMatchObject({ state: "succeeded", attempts: 1, lastStatus: 200 });
  });

  test("a preview run goes to the preview's address", async () => {
    await enqueue({ path: GRADE.path, space: "preview" });
    await next("microApps/jobs:run");
    expect(seen[0].request.url).toBe("https://tracker--preview.mates-apps.example/api/jobs/grade");
  });

  test("a failed run is tried again after 30 s, then 60 s, and succeeds on the third try", async () => {
    answers = [() => new Response("no", { status: 500 }), () => new Response("no", { status: 502 }), () => new Response("ok")];
    await enqueue({ path: GRADE.path });
    await next("microApps/jobs:run");
    expect(runs()[0]).toMatchObject({ state: "queued", attempts: 1, lastError: "The app answered 500", dueAt: time.now + 30_000 });
    expect(b.delayOf(pending("microApps/jobs:run")[0])).toBe(30_000);
    await next("microApps/jobs:run");
    expect(runs()[0]).toMatchObject({ state: "queued", attempts: 2, dueAt: time.now + 60_000 });
    expect(b.delayOf(pending("microApps/jobs:run")[0])).toBe(60_000);
    await next("microApps/jobs:run");
    expect(runs()[0]).toMatchObject({ state: "succeeded", attempts: 3, maxAttempts: 4 });
    expect(runs()[0].lastError).toBeUndefined();
    // Each try told the app which one it was.
    const attempts = await Promise.all(seen.map(async (s) => (await gatewayJobs.verifyClock(s.request, "gateway-bearer", s.at))?.attempt));
    expect(attempts).toEqual([1, 2, 3]);
  });

  test("a run that keeps failing is failed with why once its tries are spent", async () => {
    answers = [() => new Response("no", { status: 500 })];
    await enqueue({ path: GRADE.path, retries: 1 });
    await next("microApps/jobs:run");
    await next("microApps/jobs:run");
    expect(runs()[0]).toMatchObject({ state: "failed", attempts: 2, maxAttempts: 2, lastError: "The app answered 500" });
    expect(pending("microApps/jobs:run")).toHaveLength(0);
  });

  test("an app that cannot be reached, or a 403, says so", async () => {
    answers = [() => Promise.reject(new TypeError("fetch failed")), () => new Response(null, { status: 403 })];
    await enqueue({ path: GRADE.path, retries: 1 });
    await next("microApps/jobs:run");
    expect(runs()[0].lastError).toBe("The app could not be reached");
    await next("microApps/jobs:run");
    expect(runs()[0].lastError).toMatch(/isJob/);
  });

  test("a sleeping preview is a failure that says why", () => {
    expect(jobs.failureText(502, "preview")).toMatch(/preview was not running/);
    expect(jobs.failureText(502, "live")).toBe("The app answered 502");
  });

  test("a try whose action was lost is ended by the watchdog and tried again", async () => {
    await enqueue({ path: GRADE.path });
    const call = await b.ctx.runMutation("microApps/jobs:claim", { runId: runs()[0]._id });
    expect(call.call.attempt).toBe(1);
    b.scheduled.splice(b.scheduled.findIndex((s) => s.name === "microApps/jobs:run"), 1);
    const watchdog = pending("microApps/jobs:expire")[0];
    expect(b.delayOf(watchdog)).toBe(jobs.CALL_TIMEOUT_MS + 60_000);
    await next("microApps/jobs:expire");
    expect(runs()[0]).toMatchObject({ state: "queued", attempts: 1, lastError: "No answer within 60 s" });
    // The lost try's late answer changes nothing.
    await b.ctx.runMutation("microApps/jobs:finish", { runId: runs()[0]._id, attempt: 1, ok: true, status: 200 });
    expect(runs()[0].state).toBe("queued");
  });

  test("a run is taken once, and not before it is due", async () => {
    const { id } = await enqueue({ path: GRADE.path, delaySeconds: 600 });
    expect(b.delayOf(pending("microApps/jobs:run")[0])).toBe(600_000);
    expect(await b.ctx.runMutation("microApps/jobs:claim", { runId: id })).toBeNull();
    time.now += 600_000;
    expect(await b.ctx.runMutation("microApps/jobs:claim", { runId: id })).not.toBeNull();
    expect(await b.ctx.runMutation("microApps/jobs:claim", { runId: id })).toBeNull();
  });

  test("finished runs older than a week go, and an app keeps at most 100", async () => {
    for (let i = 0; i < 105; i++) {
      await b.ctx.db.insert("microAppJobRuns", { appId: APP, space: "live", path: GRADE.path, source: "app", dueAt: 0, attempts: 1, maxAttempts: 1, state: "succeeded", createdAt: i, finishedAt: time.now - 1000 + i, updatedAt: 0 });
    }
    await b.ctx.db.insert("microAppJobRuns", { appId: APP, space: "live", path: GRADE.path, source: "app", dueAt: 0, attempts: 1, maxAttempts: 1, state: "failed", createdAt: 0, finishedAt: time.now - jobs.KEEP_FINISHED_MS - 1, updatedAt: 0 });
    await enqueue({ path: GRADE.path });
    await next("microApps/jobs:run");
    const finished = runs().filter((r) => r.finishedAt !== undefined);
    expect(finished).toHaveLength(jobs.KEEP_FINISHED_RUNS);
    expect(finished.some((r) => r.state === "failed")).toBe(false);
    // The newest are the ones kept, the run just finished among them.
    expect(finished.some((r) => r.finishedAt === time.now)).toBe(true);
  });
});

// ---------------------------------------------------------------------------

describe("what an app may enqueue", () => {
  test("only a job route the space declares", async () => {
    expect((await enqueue({ path: "/api/jobs/unknown" })).status).toBe(400);
    // Preview runs the latest saved version's jobs, live the published one's.
    await b.ctx.db.patch(APP, { jobs: [{ path: "/api/jobs/new" }] });
    expect((await enqueue({ path: "/api/jobs/new" })).status).toBe(400);
    expect((await enqueue({ path: "/api/jobs/new", space: "preview" })).ok).toBe(true);
    expect((await enqueue({ path: GRADE.path, space: "preview" })).status).toBe(400);
  });

  test("a live enqueue needs a published version", async () => {
    await seed({ status: "draft", released: null, saved: [GRADE] });
    expect(await enqueue({ path: GRADE.path })).toEqual({ ok: false, status: 403, error: "This app is not published" });
    expect((await enqueue({ path: GRADE.path, space: "preview" })).ok).toBe(true);
  });

  test("a payload is at most 32 KB", async () => {
    expect((await enqueue({ path: GRADE.path, payload: JSON.stringify("x".repeat(jobs.MAX_PAYLOAD_CHARS)) })).status).toBe(400);
  });

  test("at most 200 waiting at once", async () => {
    for (let i = 0; i < jobs.MAX_PENDING_RUNS; i++) {
      await b.ctx.db.insert("microAppJobRuns", { appId: APP, space: "live", path: GRADE.path, source: "app", dueAt: time.now + 1e9, attempts: 0, maxAttempts: 4, state: "queued", createdAt: 0, updatedAt: 0 });
    }
    expect(await enqueue({ path: GRADE.path })).toEqual({ ok: false, status: 429, error: "At most 200 jobs may wait at once" });
  });

  test("at most 2,000 a day, counted per space", async () => {
    await b.ctx.db.insert("microAppUsage", { appId: APP, day: new Date(time.now).toISOString().slice(0, 10), requests: 0, aiMicros: 0, jobs: jobs.MAX_ENQUEUES_PER_DAY });
    expect((await enqueue({ path: GRADE.path })).status).toBe(429);
    expect((await enqueue({ path: GRADE.path, space: "preview" })).ok).toBe(true);
    time.now += 24 * 3_600_000;
    expect((await enqueue({ path: GRADE.path })).ok).toBe(true);
  });
});

// ---------------------------------------------------------------------------

describe("the HTTP endpoint", () => {
  const deps = () => ({ runQuery: b.ctx.runQuery, runMutation: b.ctx.runMutation, runAction: b.ctx.runAction, env: process.env });
  const post = (token, body) =>
    new Request("https://x.convex.site/api/micro-apps/jobs.enqueue", {
      method: "POST",
      headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(body),
    });

  test("the token names the app and the space", async () => {
    const live = await http.handleJobsEnqueue(deps(), post(LIVE_TOKEN, { path: GRADE.path, payload: "{}", in: 5, retries: 2 }));
    expect(live.status).toBe(200);
    const { id } = await live.json();
    expect(runs().find((r) => r._id === id)).toMatchObject({ space: "live", payload: "{}", maxAttempts: 3, dueAt: time.now + 5000 });
    const preview = await http.handleJobsEnqueue(deps(), post(PREVIEW_TOKEN, { path: GRADE.path }));
    expect(preview.status).toBe(200);
    expect(runs().filter((r) => r.space === "preview")).toHaveLength(1);
  });

  test("no token or a wrong one is 401; a paused app's is 403", async () => {
    expect((await http.handleJobsEnqueue(deps(), post(null, { path: GRADE.path }))).status).toBe(401);
    expect((await http.handleJobsEnqueue(deps(), post("nope", { path: GRADE.path }))).status).toBe(401);
    await b.ctx.db.patch(APP, { status: "paused" });
    expect((await http.handleJobsEnqueue(deps(), post(LIVE_TOKEN, { path: GRADE.path }))).status).toBe(403);
    expect(runs()).toHaveLength(0);
  });

  test("the request's shape and sizes are checked before anything is queued", () => {
    const parse = http.parseEnqueueRequest;
    expect(parse({ path: GRADE.path })).toEqual({ ok: true, path: GRADE.path });
    expect(parse({ path: GRADE.path, payload: '{"a":1}', in: 0, retries: 0 })).toEqual({ ok: true, path: GRADE.path, payload: '{"a":1}', delaySeconds: 0, retries: 0 });
    for (const bad of [
      {},
      { path: "/admin" },
      { path: GRADE.path, payload: { a: 1 } },
      { path: GRADE.path, payload: "not json" },
      { path: GRADE.path, payload: JSON.stringify("x".repeat(40_000)) },
      { path: GRADE.path, in: -1 },
      { path: GRADE.path, in: jobs.MAX_DELAY_SECONDS + 1 },
      { path: GRADE.path, in: "soon" },
      { path: GRADE.path, retries: 11 },
      { path: GRADE.path, retries: 1.5 },
    ]) {
      expect(parse(bad).ok).toBe(false);
    }
  });
});

// ---------------------------------------------------------------------------

describe("for the owner", () => {
  test("the Jobs tab's list: each published job with its next run, the recent runs, and Run now", async () => {
    await jobs.armSchedules(b.ctx, APP);
    await b.ctx.db.patch(APP, { jobs: [RECONCILE, GRADE, { path: "/api/jobs/later" }] });
    await b.call(jobs.runNow, { appId: APP, path: GRADE.path }, "c-owner");
    const view = await b.call(jobs.forApp, { appId: APP }, "c-owner");
    expect(view.jobs).toEqual([
      { path: RECONCILE.path, every: "1h", nextRunAt: time.now + 3_600_000 },
      { path: GRADE.path, every: null, nextRunAt: null },
    ]);
    expect(view.unpublished).toEqual(["/api/jobs/later"]);
    expect(view.canRun).toBe(true);
    expect(view.runs).toHaveLength(1);
    expect(view.runs[0]).toMatchObject({ path: GRADE.path, source: "owner", state: "queued" });
  });

  test("only a manager sees them or runs one, and only a published job", async () => {
    await expect(b.call(jobs.forApp, { appId: APP }, "c-stranger")).rejects.toThrow(/Not authorized/);
    await expect(b.call(jobs.runNow, { appId: APP, path: GRADE.path }, "c-stranger")).rejects.toThrow();
    await expect(b.call(jobs.runNow, { appId: APP, path: "/api/jobs/other" }, "c-owner")).rejects.toThrow(/not a job/);
    await b.ctx.db.patch(APP, { status: "paused" });
    await expect(b.call(jobs.runNow, { appId: APP, path: GRADE.path }, "c-owner")).rejects.toThrow(/live/);
    expect(runs()).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// The gateway, with a mocked platform and app behind it.

const GW = {
  APPS_DOMAIN: "mates-apps.example",
  CASURO_WEB_URL: "https://casuro.ai",
  CASURO_PLATFORM_URL: "https://platform.convex.site",
  MICRO_APPS_GATEWAY_SECRET: "gateway-bearer",
  MICRO_APPS_COOKIE_SECRET: "cookie-secret",
};
const ORIGIN = "https://casuro-a1.fly.dev";
const APP_SECRET = "app-gateway-secret";
const ROUTE = {
  appId: APP,
  name: "Tracker",
  space: "live",
  status: "live",
  visibility: "private",
  origin: ORIGIN,
  gatewaySecret: APP_SECRET,
  releaseNumber: 1,
  jobPaths: ["/api/jobs/reconcile", "/api/jobs/grade"],
};

describe("the gateway", () => {
  let route;
  let reached; // requests that reached the app's machine
  beforeEach(() => {
    route = { ...ROUTE };
    reached = [];
    globalThis.fetch = async (input, init) => {
      const request = new Request(input, init);
      const url = new URL(request.url);
      if (url.origin === GW.CASURO_PLATFORM_URL) return Response.json(route);
      if (url.origin === ORIGIN) {
        reached.push(request);
        return new Response("done");
      }
      throw new Error(`unexpected fetch ${request.url}`);
    };
  });
  const gateway = () => createGateway({ routeCache: null, now: () => time.now });
  const clockCall = async (url, over = {}, secret = "gateway-bearer") => {
    const headers = await jobs.clockHeaders({ secret, url, call: { id: "microAppJobRuns:n9", attempt: 2, source: "schedule", at: time.now, ...over } });
    return new Request(url, { method: "POST", headers, body: "{}" });
  };
  // As the starter's proxy.ts and isJob() read what reached the app.
  const asApp = (request) => {
    const env = { CASURO_APP_ID: APP, CASURO_GATEWAY_SECRET: APP_SECRET };
    const pathname = new URL(request.url).pathname;
    return {
      verdict: starterSignature.verifyGatewayHeaders(request.headers, env, time.now, { method: request.method, pathname }),
      job: jobHeader.verifyJob(request.headers, env, time.now, { method: request.method, pathname }),
    };
  };

  test("the clock's call reaches a private app with no sign-in, as no visitor, marked as the job", async () => {
    const response = await gateway().fetch(await clockCall("https://tracker.mates-apps.example/api/jobs/reconcile"), GW);
    expect(response.status).toBe(200);
    expect(reached).toHaveLength(1);
    expect(asApp(reached[0])).toEqual({
      verdict: { ok: true, visitor: null },
      job: { id: "microAppJobRuns:n9", attempt: 2, source: "schedule", at: time.now },
    });
    // The clock's own headers stop at the gateway.
    expect(reached[0].headers.get("x-casuro-clock")).toBeNull();
    expect(reached[0].headers.get("x-casuro-clock-signature")).toBeNull();
  });

  test("on preview too, through the sandbox's traffic token", async () => {
    route = { ...ROUTE, space: "preview", origin: ORIGIN, trafficToken: "e2b-t", releaseNumber: null };
    const response = await gateway().fetch(await clockCall("https://tracker--preview.mates-apps.example/api/jobs/grade"), GW);
    expect(response.status).toBe(200);
    expect(reached[0].headers.get("e2b-traffic-access-token")).toBe("e2b-t");
    expect(asApp(reached[0]).job).not.toBeNull();
  });

  test("anyone else is refused a job path, however it is spelled, and never reaches the app", async () => {
    const { signSession, COOKIE_NAME } = await import("../apps/web/micro-apps/gateway/src/cookie.ts");
    const cookie = `${COOKIE_NAME}=${await signSession({ appId: APP, space: "live", visitor: { id: "u", email: "a@b.c", name: null, role: "admin" }, exp: time.now + 60_000 }, GW.MICRO_APPS_COOKIE_SECRET)}`;
    const spellings = ["/api/jobs/reconcile", "/api/jobs/reconcile/", "/api//jobs/reconcile", "/API/jobs/Reconcile", "/api/jobs/%72econcile", "/api/jobs%2Freconcile", "/api/jobs/%zz"];
    for (const path of spellings) {
      for (const headers of [{}, { cookie }]) {
        for (const method of ["POST", "GET"]) {
          const response = await gateway().fetch(new Request(`https://tracker.mates-apps.example${path}`, { method, headers, redirect: "manual" }), GW);
          expect(response.status).toBe(403);
        }
      }
    }
    // A public app's strangers too.
    route = { ...ROUTE, visibility: "public" };
    expect((await gateway().fetch(new Request("https://tracker.mates-apps.example/api/jobs/grade", { method: "POST" }), GW)).status).toBe(403);
    expect(reached).toHaveLength(0);
  });

  test("a forged, stale or misdirected clock signature is anyone else", async () => {
    const url = "https://tracker.mates-apps.example/api/jobs/reconcile";
    const cases = [
      await clockCall(url, {}, "wrong-secret"),
      await clockCall(url, { at: time.now - 61_000 }),
      // Signed for another app's host, then sent here.
      new Request(url, { method: "POST", headers: Object.fromEntries((await clockCall("https://other.mates-apps.example/api/jobs/reconcile")).headers) }),
      // Signed for one path, sent to another.
      new Request(url, { method: "POST", headers: Object.fromEntries((await clockCall("https://tracker.mates-apps.example/api/jobs/grade")).headers) }),
      // Signed as a POST, sent as a GET.
      new Request(url, { method: "GET", headers: Object.fromEntries((await clockCall(url)).headers) }),
    ];
    for (const request of cases) expect((await gateway().fetch(request, GW)).status).toBe(403);
    expect(reached).toHaveLength(0);
  });

  test("a job mark sent by a visitor is stripped, so the app never takes it for the clock", async () => {
    route = { ...ROUTE, visibility: "public" };
    const forged = jobHeader.encodeJob({ id: "x", attempt: 1, source: "app", at: time.now });
    const response = await gateway().fetch(
      new Request("https://tracker.mates-apps.example/api/other", {
        headers: { "casuro-job": forged, "casuro-job-signature": jobHeader.signJob(APP_SECRET, APP, "GET", "/api/other", forged), "x-casuro-clock": "x", "Casuro-Anything": "y" },
      }),
      GW,
    );
    expect(response.status).toBe(200);
    const [request] = reached;
    expect(request.headers.get("casuro-job")).toBeNull();
    expect(request.headers.get("casuro-job-signature")).toBeNull();
    expect(request.headers.get("casuro-anything")).toBeNull();
    expect(request.headers.get("x-casuro-clock")).toBeNull();
    expect(asApp(request).job).toBeNull();
  });

  test("the platform's route answer names each space's job paths: live the published version's, preview the latest saved", async () => {
    for (const space of ["live", "preview"]) {
      await b.ctx.db.insert("microAppSecrets", { appId: APP, space, name: "CASURO_GATEWAY_SECRET", cipher: `c-${space}`, source: "platform", updatedAt: 0 });
    }
    await b.ctx.db.patch(APP, { jobs: [GRADE, { path: "/api/jobs/new" }] });
    expect((await b.ctx.runQuery("microApps/apps:routeForGateway", { slug: "tracker" })).jobPaths).toEqual([RECONCILE.path, GRADE.path]);
    expect((await b.ctx.runQuery("microApps/builder:previewRoute", { slug: "tracker" })).jobPaths).toEqual([GRADE.path, "/api/jobs/new"]);
    const { parseRoute } = await import("../apps/web/micro-apps/gateway/src/routing.ts");
    expect(parseRoute({ ...ROUTE, jobPaths: ["/api/jobs/a", 7, "nope"] }).jobPaths).toEqual(["/api/jobs/a"]);
    expect(parseRoute({ ...ROUTE, jobPaths: undefined }).jobPaths).toEqual([]);
  });

  test("an app without jobs, or a path that only starts like one, is not refused", () => {
    expect(gatewayJobs.isJobPath("/api/jobs/reconcile", [])).toBe(false);
    expect(gatewayJobs.isJobPath("/api/jobs/reconcile-now", ["/api/jobs/reconcile"])).toBe(false);
  });

  test("one call from Convex through the gateway to the app", async () => {
    await jobs.armSchedules(b.ctx, APP);
    await next("microApps/jobs:tick");
    globalThis.fetch = async (input, init) => {
      const request = new Request(input, init);
      const url = new URL(request.url);
      if (url.host === "tracker.mates-apps.example") return await gateway().fetch(request, GW);
      if (url.origin === GW.CASURO_PLATFORM_URL) return Response.json(route);
      if (url.origin === ORIGIN) {
        reached.push(request);
        const { verdict, job } = asApp(request);
        return new Response(null, { status: verdict.ok && job ? 204 : 403 });
      }
      throw new Error(`unexpected fetch ${request.url}`);
    };
    await next("microApps/jobs:run");
    expect(reached).toHaveLength(1);
    expect(asApp(reached[0]).job).toMatchObject({ id: runs()[0]._id, attempt: 1, source: "schedule" });
    expect(runs()[0]).toMatchObject({ state: "succeeded", lastStatus: 204 });
  });
});

// ---------------------------------------------------------------------------

describe("the starter", () => {
  const env = { CASURO_APP_ID: APP, CASURO_GATEWAY_SECRET: APP_SECRET };
  const headers = (map) => ({ get: (name) => map[name.toLowerCase()] ?? null });
  const POST = { method: "POST", pathname: "/api/jobs/grade" };
  const marked = (job = { id: "r1", attempt: 1, source: "app", at: time.now }, req = POST, secret = APP_SECRET) => {
    const header = jobHeader.encodeJob(job);
    return { "casuro-job": header, "casuro-job-signature": jobHeader.signJob(secret, APP, req.method, req.pathname, header) };
  };

  test("isJob's check: the gateway's mark for this app, method and path, within a minute", () => {
    expect(jobHeader.verifyJob(headers(marked()), env, time.now, POST)).toMatchObject({ id: "r1", attempt: 1 });
    expect(jobHeader.verifyJob(headers(marked(undefined, POST, "other")), env, time.now, POST)).toBeNull();
    expect(jobHeader.verifyJob(headers(marked()), env, time.now, { method: "POST", pathname: "/api/jobs/other" })).toBeNull();
    expect(jobHeader.verifyJob(headers(marked()), env, time.now, { method: "GET", pathname: POST.pathname })).toBeNull();
    expect(jobHeader.verifyJob(headers(marked()), env, time.now + 61_000, POST)).toBeNull();
    expect(jobHeader.verifyJob(headers(marked()), { ...env, CASURO_APP_ID: "other" }, time.now, POST)).toBeNull();
    expect(jobHeader.verifyJob(headers({}), env, time.now, POST)).toBeNull();
    // Local development has no gateway secret: nothing is a job.
    expect(jobHeader.verifyJob(headers(marked()), {}, time.now, POST)).toBeNull();
  });

  test("the gateway's mark and the starter's check agree", async () => {
    const h = await gatewayJobs.jobHeaders({ appId: APP, gatewaySecret: APP_SECRET, method: "POST", pathname: POST.pathname, job: { id: "r2", attempt: 3, source: "owner", at: 0 }, now: time.now });
    expect(jobHeader.verifyJob(headers(h), env, time.now, POST)).toEqual({ id: "r2", attempt: 3, source: "owner", at: time.now });
  });

  test("visit.mjs --job signs a call isJob accepts", () => {
    const h = visit.jobHeaders({ appId: APP, secret: APP_SECRET, method: "POST", pathname: POST.pathname, now: time.now });
    expect(jobHeader.verifyJob(headers(h), env, time.now, POST)).not.toBeNull();
  });

  test("its job files are platform files: changed is refused, missing (an older app) is not", () => {
    const line = (file, hash) => `${hash}  ${file}`;
    const all = Object.entries(platformFiles.PLATFORM_FILE_VERSIONS).map(([file, hashes]) => line(file, hashes[0]));
    expect(platformFiles.platformFilesProblem(all.join("\n"))).toBeNull();
    const older = all.filter((l) => !l.includes("jobs.ts") && !l.includes("job-header.ts")).concat(["MISSING  src/casuro/jobs.ts", "MISSING  src/casuro/job-header.ts"]);
    expect(platformFiles.platformFilesProblem(older.join("\n"))).toBeNull();
    const changed = all.map((l) => (l.endsWith("src/casuro/job-header.ts") ? line("src/casuro/job-header.ts", "0".repeat(64)) : l));
    expect(platformFiles.platformFilesProblem(changed.join("\n"))).toMatch(/job-header\.ts was changed/);
  });

  describe("npm run check (check-jobs)", () => {
    let root;
    beforeEach(() => {
      root = mkdtempSync(join(tmpdir(), "casuro-check-jobs-"));
      mkdirSync(join(root, "src/app"), { recursive: true });
    });
    afterEach(() => rmSync(root, { recursive: true, force: true }));
    const manifest = (list) => writeFileSync(join(root, "casuro.json"), JSON.stringify({ name: "x", secrets: [], jobs: list }));
    const route = (dir, source) => {
      mkdirSync(join(root, "src/app", dir), { recursive: true });
      writeFileSync(join(root, "src/app", dir, "route.ts"), source);
    };
    const GOOD = 'import { isJob } from "@/casuro";\nexport async function POST(request: Request) {\n  if (!isJob(request)) return new Response(null, { status: 403 });\n  return Response.json({ ok: true });\n}\n';

    test("passes with no jobs, and with a POST route that checks isJob", () => {
      writeFileSync(join(root, "casuro.json"), JSON.stringify({ name: "x", secrets: [] }));
      expect(checkJobs.checkJobs(root)).toEqual([]);
      manifest([{ path: "/api/jobs/grade" }, { path: "/api/jobs/sync", every: "1h" }]);
      route("api/jobs/grade", GOOD);
      // In a route group, and checked with jobOf.
      route("(jobs)/api/jobs/sync", GOOD.replace("isJob(request)", "jobOf(request)"));
      expect(checkJobs.checkJobs(root)).toEqual([]);
    });

    test("fails when a declared job has no route, no POST, or never checks its caller", () => {
      manifest([{ path: "/api/jobs/a" }, { path: "/api/jobs/b" }, { path: "/api/jobs/c" }]);
      route("api/jobs/b", "export async function GET() { return new Response(null) }\n// isJob(\n");
      route("api/jobs/c", "export async function POST() { return Response.json({}) }\n");
      const errors = checkJobs.checkJobs(root);
      expect(errors).toHaveLength(3);
      expect(errors[0]).toMatch(/job \/api\/jobs\/a has no route/);
      expect(errors[1]).toMatch(/does not export POST/);
      expect(errors[2]).toMatch(/never checks its caller/);
    });

    test("a dynamic route serves a declared path; a private folder does not", () => {
      manifest([{ path: "/api/jobs/grade" }, { path: "/api/hidden/x" }]);
      route("api/jobs/[name]", GOOD);
      route("api/_hidden/x", GOOD);
      expect(checkJobs.checkJobs(root)).toEqual(["job /api/hidden/x has no route: add src/app/api/hidden/x/route.ts exporting POST"]);
    });

    test("fails on a declaration Mates would not take", () => {
      manifest([{ path: "/admin" }, { path: "/api/jobs/a", every: "1m" }, { path: "/api/jobs/b" }, { path: "/api/jobs/b" }]);
      route("api/jobs/b", GOOD);
      const errors = checkJobs.checkJobs(root);
      expect(errors).toHaveLength(3);
      expect(checkJobs.readJobs(JSON.stringify({ jobs: "x" })).errors).toHaveLength(1);
      expect(checkJobs.readJobs(JSON.stringify({ jobs: Array.from({ length: 11 }, (_, i) => ({ path: `/api/j${i}` })) })).errors[0]).toMatch(/at most 10/);
    });

    test("the starter itself passes", () => {
      expect(checkJobs.checkJobs(STARTER)).toEqual([]);
    });
  });
});

// ---------------------------------------------------------------------------
// A path declared both as a webhook (open to outside services) and as a job
// (Casuro's clock only) is refused where it is declared, and if it gets
// through anyway it is a job: never open to strangers.

describe("a path that is both a webhook and a job", () => {
  const BOTH = "/api/jobs/grade";

  test("declare_job and declare_webhook refuse a path the other holds", () => {
    const withHook = project.addWebhookToManifest(JSON.stringify({ name: "x", secrets: [] }), BOTH);
    expect(() => project.addJobToManifest(withHook, { path: BOTH })).toThrow(/declared as a webhook/);
    expect(() => project.addJobToManifest(withHook, { path: BOTH.toUpperCase().replace("/API", "/api") })).toThrow(/declared as a webhook/);
    const withJob = project.addJobToManifest(JSON.stringify({ name: "x", secrets: [] }), { path: BOTH });
    expect(() => project.addWebhookToManifest(withJob, BOTH)).toThrow(/declared as a job/);
  });

  test("npm run check fails on one declared as both", () => {
    const { errors } = checkJobs.readJobs(JSON.stringify({ name: "x", secrets: [], webhooks: [BOTH], jobs: [{ path: BOTH }] }));
    expect(errors).toEqual([`casuro.json ${BOTH} is declared as both a job and a webhook; give each its own route`]);
  });

  test("a commit that declares both keeps it as a job only", async () => {
    await b.call(builder.recordTurn, {
      secret: "server-secret",
      sessionId: "microAppSessions:s1",
      sha: sha("d"),
      message: "Both",
      files: ["casuro.json"],
      jobs: [{ path: BOTH }],
      webhooks: [BOTH, "/api/webhooks/ashby"],
    });
    expect(app().jobs).toEqual([{ path: BOTH }]);
    expect(app().webhooks).toEqual(["/api/webhooks/ashby"]);
    expect(b.rows("microAppCommits").find((c) => c.sha === sha("d")).webhooks).toEqual(["/api/webhooks/ashby"]);
  });

  test("rows that hold both anyway: the route answers open it as a job, not a webhook, in both spaces", async () => {
    for (const space of ["live", "preview"]) {
      await b.ctx.db.insert("microAppSecrets", { appId: APP, space, name: "CASURO_GATEWAY_SECRET", cipher: `c-${space}`, source: "platform", updatedAt: 0 });
    }
    await b.ctx.db.patch("microAppReleases:r1", { webhooks: [BOTH, "/api/webhooks/ashby"] });
    await b.ctx.db.patch(APP, { webhooks: [BOTH.toUpperCase().replace("/API", "/api"), "/api/webhooks/ashby"] });
    const live = await b.ctx.runQuery("microApps/apps:routeForGateway", { slug: "tracker" });
    expect(live.jobPaths).toContain(BOTH);
    expect(live.webhooks).toEqual(["/api/webhooks/ashby"]);
    const preview = await b.ctx.runQuery("microApps/builder:previewRoute", { slug: "tracker" });
    expect(preview.jobPaths).toContain(BOTH);
    expect(preview.webhooks).toEqual(["/api/webhooks/ashby"]);
  });

  test("the gateway refuses it to a stranger even when the route names it a webhook, and admits the clock", async () => {
    const reached = [];
    const route = { ...ROUTE, visibility: "public", webhooks: [BOTH], jobPaths: [BOTH] };
    globalThis.fetch = async (input, init) => {
      const request = new Request(input, init);
      if (new URL(request.url).origin === GW.CASURO_PLATFORM_URL) return Response.json(route);
      reached.push(request);
      return new Response("done");
    };
    const gateway = createGateway({ routeCache: null, now: () => time.now });
    const stranger = await gateway.fetch(new Request(`https://tracker.mates-apps.example${BOTH}`, { method: "POST", body: "{}" }), GW);
    expect(stranger.status).toBe(403);
    expect(reached).toHaveLength(0);
    const url = `https://tracker.mates-apps.example${BOTH}`;
    const headers = await jobs.clockHeaders({ secret: "gateway-bearer", url, call: { id: "r1", attempt: 1, source: "app", at: time.now } });
    expect((await gateway.fetch(new Request(url, { method: "POST", headers, body: "{}" }), GW)).status).toBe(200);
    expect(reached).toHaveLength(1);
  });
});
