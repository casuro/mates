import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { getFunctionName } from "../apps/web/node_modules/convex/dist/esm/server/index.js";
import { FakeProviders } from "../apps/web/convex/microApps/providers/fake.ts";
import { backend } from "./micro-apps-db.mjs";

// Deleting an app: its
// builder is stopped and its sandbox killed, everything it holds outside
// Casuro is removed and checked to be gone, and a step that fails is tried
// again. The platform's real functions against the in-memory database and
// the fake providers, and the builder host's real functions against a fake
// E2B, joined by the same requests that join them in production.

process.env.AI_KEY_ENC_SECRET = "test-encryption-secret";
process.env.MICRO_APPS_ORGS = "organizations:team";
process.env.APPS_DOMAIN = "mates-apps.example";
process.env.FLUE_AGENT_SECRET = "server-secret";
process.env.CONVEX_SITE_URL = "https://test.convex.site";
process.env.FLUE_MATE_URL = "https://flue.test";
process.env.FLUE_MATE_TOKEN = "flue-token";
process.env.E2B_APP_TEMPLATE = "casuro-app-test";
process.env.E2B_API_KEY = "e2b-test";
delete process.env.BOAT_API_KEY;
delete process.env.SANDBOX_PROVIDER;
delete process.env.MICRO_APPS_RESOURCE_PREFIX;

const MINUTE = 60_000;
const realFetch = globalThis.fetch;
const realNow = Date.now;
const { Sandbox: E2B } = await import(Bun.resolveSync("e2b", `${import.meta.dir}/../apps/agents/flue/src`));
const glue = await import("../apps/agents/flue/src/glue.ts");
const host = await import("../apps/agents/flue/src/agents/micro-app-builder.ts");
const { E2BSandboxDriver } = await import("../apps/agents/flue/src/sandboxes/e2b.ts");

let apps, b, cloud, spies, shared, saved, savedEnv;
const time = { now: 0 };
// The builder's host: what it was asked, and how it answers.
const flue = { aborts: [], stops: [], down: false, old: false };
// E2B: the sandboxes that are running, by id.
const e2b = { running: new Map(), created: [], killed: [], extended: [], beforeReady: null, killFails: false };

function fakeSandbox(sandboxId) {
  return {
    sandboxId,
    trafficAccessToken: `traffic-${sandboxId}`,
    getHost: (port) => `${port}-${sandboxId}.e2b.test`,
    isRunning: async () => e2b.running.has(sandboxId),
    setTimeout: async () => void e2b.extended.push(sandboxId),
    kill: async () => await E2B.kill(sandboxId),
    updateNetwork: async () => {},
    commands: {
      run: async (command) => {
        if (!e2b.running.has(sandboxId)) throw new Error("The sandbox was not found");
        return { exitCode: 0, stdout: command.includes("http_code") ? "200" : "", stderr: "" };
      },
    },
    files: { exists: async () => true, read: async () => "", write: async () => {}, remove: async () => {} },
  };
}

beforeAll(async () => {
  apps = await import("../apps/web/convex/microApps/apps.ts");
  const { providersFromEnv } = await import("../apps/web/convex/microApps/providers/index.ts");
  savedEnv = process.env.MICRO_APPS_PROVIDERS;
  process.env.MICRO_APPS_PROVIDERS = "fake";
  // The one shared fake the platform gets; its parts are swapped per test
  // and put back, as micro-apps-lifecycle.test.mjs does.
  shared = providersFromEnv();
  saved = { machines: shared.machines, databases: shared.databases, files: shared.files };
});
afterAll(() => {
  Object.assign(shared, saved);
  if (savedEnv === undefined) delete process.env.MICRO_APPS_PROVIDERS;
  else process.env.MICRO_APPS_PROVIDERS = savedEnv;
});

beforeEach(() => {
  time.now = 1_800_000_000_000;
  Date.now = () => time.now;
  cloud = new FakeProviders();
  Object.assign(shared, { machines: cloud.machines, databases: cloud.databases, files: cloud.files });
  Object.assign(flue, { aborts: [], stops: [], down: false, old: false });
  Object.assign(e2b, { running: new Map(), created: [], killed: [], extended: [], beforeReady: null, killFails: false });
  b = backend({
    users: [{ _id: "users:owner", clerkId: "c-owner", email: "owner@team.test", firstName: "Olive" }],
    organizations: [{ _id: "organizations:team", name: "Team" }],
    memberships: [{ _id: "memberships:1", orgId: "organizations:team", userId: "users:owner", role: "owner", status: "active" }],
  });
  const platform = (kind) => (fn, args) => b.ctx[kind](getFunctionName(fn), args);
  spies = [
    spyOn(console, "error").mockImplementation(() => {}),
    spyOn(console, "warn").mockImplementation(() => {}),
    spyOn(console, "log").mockImplementation(() => {}),
    spyOn(glue, "glueSecret").mockReturnValue("server-secret"),
    spyOn(glue, "convexClient").mockReturnValue({ query: platform("runQuery"), mutation: platform("runMutation"), action: platform("runAction") }),
    spyOn(E2B, "create").mockImplementation(async () => {
      const sandbox = fakeSandbox(`sbx-${e2b.created.length + 1}`);
      e2b.created.push(sandbox.sandboxId);
      e2b.running.set(sandbox.sandboxId, sandbox);
      await e2b.beforeReady?.(sandbox);
      return sandbox;
    }),
    spyOn(E2B, "getInfo").mockImplementation(async (id) => {
      if (!e2b.running.has(id)) throw new Error("not found");
      return { state: "running" };
    }),
    spyOn(E2B, "connect").mockImplementation(async (id) => {
      if (!e2b.running.has(id)) throw new Error("not found");
      return e2b.running.get(id);
    }),
    spyOn(E2B, "kill").mockImplementation(async (id) => {
      if (e2b.killFails) throw new Error("E2B is down");
      e2b.killed.push(id);
      return e2b.running.delete(id);
    }),
  ];
  globalThis.fetch = async (url, init) => {
    const path = new URL(String(url)).pathname;
    if (new URL(String(url)).host !== "flue.test") return new Response("{}");
    if (flue.down) throw new Error("connect ECONNREFUSED");
    expect(init.headers.Authorization).toBe("Bearer flue-token");
    if (path.endsWith("/abort")) {
      flue.aborts.push(path);
      return Response.json({ aborted: true });
    }
    if (path === "/jobs/micro-app-stop" && !flue.old) {
      const body = JSON.parse(init.body);
      flue.stops.push(body);
      try {
        await host.stopBuilderSandbox(body.sessionId, body.sandboxId ?? null);
        return Response.json({ state: "stopped" });
      } catch (error) {
        return Response.json({ error: error.message }, { status: 502 });
      }
    }
    return new Response("404 Not Found", { status: 404 });
  };
});
afterEach(() => {
  for (const spy of spies) spy.mockRestore();
  globalThis.fetch = realFetch;
  Date.now = realNow;
});

const row = (appId) => b.rows("microApps").find((a) => a._id === appId);
const session = (sessionId) => b.rows("microAppSessions").find((s) => s._id === sessionId);
const RUN = "microApps/provision:run";
const TEARDOWN = "microApps/provision:teardown";
const SWEEP = "microApps/provision:sweepTeardowns";
let made = 0;

/** A new app; its id is unique across tests, since the builder's host remembers by session. */
async function newApp({ setUp = true } = {}) {
  for (let i = made; i > 0; i--) b.add("skipped", {});
  made += 3;
  const ids = await b.call(apps.create, { organizationId: "organizations:team", name: "Waitlist" }, "c-owner");
  if (setUp) await b.drain([RUN]);
  return ids;
}
const remove = (appId) => b.call(apps.remove, { appId }, "c-owner");
/** The cron, `minutes` later: what is due is torn down. */
async function sweepAfter(minutes) {
  time.now += minutes * MINUTE;
  await b.ctx.runMutation(SWEEP, {});
  return await b.drain([TEARDOWN]);
}
/** Nothing of the app is left at the vendors. */
function expectGone(appId) {
  const name = `casuro-${appId.toLowerCase()}`;
  expect([...cloud.apps.keys()].filter((k) => k.startsWith(name))).toEqual([]);
  expect([...cloud.projects.values()].filter((p) => p.name === name)).toEqual([]);
  expect([...cloud.buckets].filter((k) => k.startsWith(name))).toEqual([]);
  expect(b.rows("microAppSecrets").filter((s) => s.appId === appId)).toEqual([]);
}

describe("the builder of a deleted app", () => {
  test("its running build is aborted, its sandbox killed, and none is opened again", async () => {
    const { appId, sessionId } = await newApp();
    expect(await host.wakeBuilderPreview(sessionId)).toBe("started");
    const [sandboxId] = e2b.created;
    expect(session(sessionId).sandboxId).toBe(sandboxId);

    await remove(appId);
    await b.drain([TEARDOWN]);

    expect(flue.aborts).toEqual([`/agents/micro-app-builder/${encodeURIComponent(sessionId)}/abort`]);
    expect([...e2b.running.keys()]).toEqual([]);
    await expect(host.wakeBuilderPreview(sessionId)).rejects.toThrow();
    // What a turn does that has not noticed yet: open its sandbox, or replace the dead one.
    await expect(host.openBuilderSandbox(sessionId, sandboxId)).rejects.toThrow("deleted");
    await expect(host.replaceBuilderSandbox(sessionId)).rejects.toThrow("deleted");
    expect(e2b.created).toEqual([sandboxId]);
    expectGone(appId);
  });

  test("a host that restarted kills the sandbox by the id the platform kept, and opens no other", async () => {
    const { appId, sessionId } = await newApp();
    // Made by a process that is gone: this one never heard of it.
    e2b.running.set("sbx-before", fakeSandbox("sbx-before"));
    await b.ctx.db.patch(sessionId, { sandboxId: "sbx-before" });
    await remove(appId);
    // A turn picked up after the restart, before the platform has said anything.
    await expect(host.openBuilderSandbox(sessionId, "sbx-before")).rejects.toThrow("deleted");
    await expect(host.replaceBuilderSandbox(sessionId)).rejects.toThrow("deleted");
    expect(e2b.created).toEqual([]);

    await b.drain([TEARDOWN]);
    expect(flue.stops).toEqual([{ sessionId, sandboxId: "sbx-before" }]);
    expect([...e2b.running.keys()]).toEqual([]);
  });

  test("a builder nobody spoke to, with no sandbox, is nothing to stop", async () => {
    const { appId, sessionId } = await newApp();
    await remove(appId);
    await b.drain([TEARDOWN]);
    expect(flue.stops).toEqual([{ sessionId }]);
    expect(e2b.killed).toEqual([]);
    expect(row(appId).teardownError).toBeUndefined();
  });

  for (const [when, teardownFirst] of [["and the platform has not reached the host", false], ["and the host was told to stop meanwhile", true]]) {
    test(`a delete that lands while a sandbox is being made kills that sandbox, ${when}`, async () => {
      const { appId, sessionId } = await newApp();
      e2b.beforeReady = async () => {
        await remove(appId);
        if (teardownFirst) await b.drain([TEARDOWN]);
      };
      await expect(host.openBuilderSandbox(sessionId, null)).rejects.toThrow("deleted");
      expect(e2b.killed).toEqual(["sbx-1"]);
      expect([...e2b.running.keys()]).toEqual([]);
      expect(session(sessionId).sandboxId).toBeUndefined();
    });
  }

  test("a sandbox replacing a dead one is killed too when the delete lands meanwhile", async () => {
    const { appId, sessionId } = await newApp();
    e2b.beforeReady = () => remove(appId);
    await expect(host.replaceBuilderSandbox(sessionId)).rejects.toThrow("deleted");
    expect([...e2b.running.keys()]).toEqual([]);
  });

  test("the platform being out of reach is not taken for a deleted app", async () => {
    const { sessionId } = await newApp();
    e2b.beforeReady = () => void glue.convexClient.mockReturnValue({ query: async () => { throw new Error("fetch failed"); } });
    await expect(host.openBuilderSandbox(sessionId, null)).rejects.toThrow("fetch failed");
    expect(e2b.killed).toEqual([]);
  });

  test("a closed conversation's sandbox is not kept alive, and takes no more work", async () => {
    let closed = false;
    e2b.running.set("sbx", fakeSandbox("sbx"));
    const replaced = [];
    const driver = new E2BSandboxDriver(fakeSandbox("sbx"), {
      keepAliveMs: 15 * MINUTE,
      closed: () => closed,
      recreate: async () => void replaced.push(1),
    });
    let beat;
    const interval = spyOn(globalThis, "setInterval").mockImplementation((fn) => ((beat = fn), { unref() {} }));
    const cleared = spyOn(globalThis, "clearInterval").mockImplementation(() => {});
    try {
      await driver.readFile("a");
      time.now += 7 * MINUTE;
      beat();
      expect(e2b.extended).toEqual(["sbx", "sbx"]);
      closed = true;
      time.now += 7 * MINUTE;
      beat();
      expect(e2b.extended).toEqual(["sbx", "sbx"]);
      expect(cleared).toHaveBeenCalledTimes(1);
      await expect(driver.readFile("a")).rejects.toThrow("closed");
      expect(replaced).toEqual([]);
    } finally {
      interval.mockRestore();
      cleared.mockRestore();
    }
  });
});

describe("teardown", () => {
  const drainOnce = () => b.drain([TEARDOWN]);

  test("is complete only once a pass after everything has settled finds nothing left; the history stays", async () => {
    const { appId, sessionId } = await newApp();
    b.add("microAppCommits", { appId, sha: "a".repeat(40) });
    await remove(appId);
    await drainOnce();
    expectGone(appId);
    expect(row(appId).tornDownAt).toBeUndefined();
    // Not again before its time.
    expect(await sweepAfter(5)).toBe(0);
    // A repository upload that was under way landed after the first pass.
    const bundle = `casuro-platform-fake/_platform/repos/${appId}.bundle`;
    cloud.objects.set(bundle, "code");
    expect(await sweepAfter(11)).toBe(1);
    expect(cloud.objects.has(bundle)).toBe(false);
    expect(row(appId)).toMatchObject({ status: "deleted", tornDownAt: time.now });
    expect(row(appId).teardownAt).toBeUndefined();
    expect(session(sessionId)).toBeDefined();
    expect(b.rows("microAppCommits")).toHaveLength(1);
    // Over for good.
    const asked = cloud.calls.length;
    expect(await sweepAfter(24 * 60)).toBe(0);
    await b.ctx.runAction(TEARDOWN, { appId });
    expect(cloud.calls.length).toBe(asked);
  });

  test("a builder's host that is down keeps nothing else, and is tried again until it answers", async () => {
    const { appId, sessionId } = await newApp();
    await host.wakeBuilderPreview(sessionId);
    flue.down = true;
    await remove(appId);
    await drainOnce();
    expectGone(appId);
    expect(row(appId)).toMatchObject({ teardownFailures: 1, teardownError: expect.stringContaining("builder: ") });
    expect([...e2b.running.keys()]).toEqual(["sbx-1"]);
    expect(await sweepAfter(4)).toBe(0);

    flue.down = false;
    expect(await sweepAfter(2)).toBe(1);
    expect([...e2b.running.keys()]).toEqual([]);
    expect(row(appId).teardownError).toBeUndefined();
    await sweepAfter(15);
    expect(row(appId).tornDownAt).toBe(time.now);
  });

  test("a sandbox E2B could not kill is tried again", async () => {
    const { appId, sessionId } = await newApp();
    await host.wakeBuilderPreview(sessionId);
    e2b.killFails = true;
    await remove(appId);
    await drainOnce();
    expect(row(appId).teardownError).toContain("sandbox was not stopped (HTTP 502)");
    e2b.killFails = false;
    await sweepAfter(6);
    expect([...e2b.running.keys()]).toEqual([]);
  });

  test("a host from before the stop route still has its build aborted, and is asked again", async () => {
    const { appId } = await newApp();
    flue.old = true;
    await remove(appId);
    await drainOnce();
    expect(flue.aborts).toHaveLength(1);
    expect(row(appId).teardownError).toContain("HTTP 404");
    flue.old = false;
    await sweepAfter(16);
    expect(row(appId).tornDownAt).toBe(time.now);
  });

  test("a vendor that fails, or is not set up, is recorded, waited for longer each time, and told to a person once", async () => {
    const { appId } = await newApp();
    const deleteProject = cloud.databases.deleteProject;
    cloud.databases.deleteProject = async () => {
      throw new Error("neon configure: missing NEON_API_KEY");
    };
    await remove(appId);
    await drainOnce();
    expect(row(appId).teardownError).toBe("database: neon configure: missing NEON_API_KEY");
    expect(cloud.apps.size).toBe(0);

    const alerts = () => b.scheduled.filter((j) => j.name === "notifications/slack:sendStaffAlert");
    const waits = [];
    for (let i = 0; i < 6; i++) {
      waits.push((row(appId).teardownAt - time.now) / MINUTE);
      expect(alerts()).toHaveLength(i < 4 ? 0 : 1);
      expect(await sweepAfter(waits[i])).toBe(1);
    }
    expect(waits).toEqual([5, 15, 60, 360, 1440, 1440]);
    expect(console.error.mock.calls.filter(([line]) => String(line).startsWith("ALERT [apps]"))).toHaveLength(1);
    expect(alerts()[0].args.text).toContain(appId);

    // Not for ever.
    for (let i = 0; i < 40; i++) await sweepAfter(24 * 60);
    expect(row(appId).teardownFailures).toBe(30);
    expect(alerts()).toHaveLength(2);
    expect(alerts()[1].args.text).toContain("stopped trying");

    // By hand, once it is fixed.
    cloud.databases.deleteProject = deleteProject;
    expect(await b.ctx.runMutation("microApps/provision:retryTeardown", { appId })).toEqual({ started: true });
    await drainOnce();
    expectGone(appId);
    expect(row(appId).tornDownAt).toBe(time.now);
  });

  test("something a vendor says is still there is not taken for gone", async () => {
    const { appId } = await newApp();
    cloud.machines.destroyApp = async () => {};
    await remove(appId);
    await drainOnce();
    await sweepAfter(16);
    expect(row(appId).tornDownAt).toBeUndefined();
    expect(row(appId).teardownError).toContain("machine: still there");
  });

  test("two passes at once do no harm, and a pass that died is picked up", async () => {
    const { appId } = await newApp();
    await remove(appId);
    const [job] = b.scheduled.filter((j) => j.name === TEARDOWN);
    b.scheduled.length = 0;
    await Promise.all([b.ctx.runAction(job.name, job.args), b.ctx.runAction(job.name, job.args)]);
    expect(cloud.calls.filter((c) => c.operation === "machines.destroyApp")).toHaveLength(1);
    expectGone(appId);

    const second = await newApp();
    await remove(second.appId);
    b.scheduled.length = 0;
    // Began and never ended.
    await b.ctx.runMutation("microApps/provision:beginTeardown", { appId: second.appId });
    expect(await sweepAfter(1)).toBe(0);
    // Counted as a failure, so passes that always die reach a person too.
    await sweepAfter(12);
    expect(row(second.appId)).toMatchObject({ teardownFailures: 1, teardownError: "the last pass did not finish" });
    await sweepAfter(5);
    expectGone(second.appId);
    expect(row(second.appId).tornDownAt).toBe(time.now);
  });

  test("an app that is not deleted is never touched", async () => {
    const { appId } = await newApp();
    await b.ctx.runAction(TEARDOWN, { appId });
    expect(await b.ctx.runMutation("microApps/provision:retryTeardown", { appId })).toEqual({ started: false });
    await sweepAfter(60);
    expect(cloud.apps.size).toBe(1);
    expect(flue.aborts).toEqual([]);
  });
});

describe("setup and delete", () => {
  test("a setup that stopped half way leaves nothing, though it saved nothing", async () => {
    const { appId } = await newApp({ setUp: false });
    const { createPrefix } = cloud.files;
    cloud.files.createPrefix = async (input) => {
      if (input.space === "preview") throw new Error("tigris is down");
      return await createPrefix(input);
    };
    await b.drain([RUN]);
    expect(row(appId).infra).toBeUndefined();
    expect([cloud.apps.size, cloud.projects.size, cloud.buckets.size]).toEqual([1, 1, 1]);
    await remove(appId);
    await b.drain([TEARDOWN]);
    expectGone(appId);
  });

  for (const outcome of ["finishes", "fails"]) {
    test(`an app deleted while its setup runs is torn down when the setup ${outcome}`, async () => {
      const { appId } = await newApp({ setUp: false });
      const { createProject } = cloud.databases;
      cloud.databases.createProject = async (input) => {
        // The first pass goes by while the setup is between two creates.
        await remove(appId);
        await b.drain([TEARDOWN]);
        const project = await createProject(input);
        if (outcome === "fails") throw new Error("neon is down");
        return project;
      };
      await b.drain([RUN]);
      expect(cloud.projects.size).toBe(1);
      await b.drain([TEARDOWN]);
      expectGone(appId);
      expect(row(appId).status).toBe("deleted");
    });
  }

  test("a setup that died without a word is cleaned up by the confirming pass", async () => {
    const { appId } = await newApp({ setUp: false });
    b.scheduled.length = 0;
    await remove(appId);
    await b.drain([TEARDOWN]);
    // Made after the first pass by an action that then died.
    await cloud.databases.createProject({ name: `casuro-${appId.toLowerCase()}` });
    await sweepAfter(16);
    expectGone(appId);
    expect(row(appId).tornDownAt).toBe(time.now);
  });
});

test("the app its settings page reads says when its code is on GitHub, for the wording of the delete", async () => {
  const { appId } = await newApp();
  const read = async () => (await b.call(apps.get, { appId }, "c-owner")).app;
  expect((await read()).github).toBeUndefined();
  await b.ctx.db.patch(appId, { github: { fullName: "olive/waitlist", state: "pushed" } });
  expect((await read()).github.fullName).toBe("olive/waitlist");
});

test("apps deleted before completion was recorded are torn down once, a few at a time", async () => {
  const ids = [];
  for (let i = 0; i < 7; i++) {
    const { appId } = await newApp();
    // As the old code left them: marked, and nothing else.
    await b.ctx.db.patch(appId, { status: "deleted", updatedAt: time.now - 60 * MINUTE });
    ids.push(appId);
  }
  expect(await sweepAfter(5)).toBe(5);
  expect(await sweepAfter(5)).toBe(2);
  expect(await sweepAfter(5)).toBe(0);
  for (const appId of ids) {
    expectGone(appId);
    expect(row(appId).tornDownAt).toBeNumber();
  }
});
