import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { backend } from "./micro-apps-db.mjs";

// How an app's releases end and its machine is deployed, after the security
// review: scratch branches,
// restoring live's database, the deploy lease, redeploy pinned to a
// release, pause and resume, each space's own bucket and key, resource
// names, the preview token backfill, the preview route, and the builder's
// model.

process.env.AI_KEY_ENC_SECRET = "test-encryption-secret";
process.env.MICRO_APPS_ORGS = "organizations:team";
process.env.APPS_DOMAIN = "mates-apps.example";
process.env.FLUE_AGENT_SECRET = "server-secret";
process.env.CONVEX_SITE_URL = "https://test.convex.site";
process.env.FLUE_MATE_URL = "https://flue.test";
process.env.FLUE_MATE_TOKEN = "flue-token";
delete process.env.MICRO_APPS_RESOURCE_PREFIX;
process.env.MICRO_APPS_PROVIDERS = "fake";

// Providers that record every call, so each rule can be checked by what
// was asked of Fly and Neon.
const calls = [];
const hooks = { deploy: null };
const providers = {
  machines: {
    createApp: async ({ name }) => {
      calls.push(["createApp", { name }]);
      return { appName: name, url: `https://${name}.fly.dev`, deployToken: `fly-token-${name}` };
    },
    deploy: async (input) => {
      calls.push(["deploy", { ...input }]);
      if (hooks.deploy) await hooks.deploy(input);
      return { machineId: "m-1" };
    },
    stop: async (input) => void calls.push(["stop", input]),
    start: async (input) => void calls.push(["start", input]),
    destroyApp: async (input) => void calls.push(["destroyApp", input]),
  },
  databases: {
    createProject: async ({ name }) => {
      calls.push(["createProject", { name }]);
      return {
        projectId: `p-${name}`,
        live: { branchId: "br-live", connectionUri: `postgres://live/${name}` },
        preview: { branchId: "br-preview", connectionUri: `postgres://preview/${name}` },
      };
    },
    createBranch: async (input) => {
      calls.push(["createBranch", input]);
      return { branchId: `br-${input.name}`, connectionUri: `postgres://scratch/${input.name}` };
    },
    resetBranch: async (input) => void calls.push(["resetBranch", input]),
    deleteBranch: async (input) => void calls.push(["deleteBranch", input]),
    deleteProject: async (input) => void calls.push(["deleteProject", input]),
  },
  files: {
    // As Tigris: the space's own bucket, and a new key on every call.
    createPrefix: async ({ appId, space }) => {
      calls.push(["createPrefix", { appId, space }]);
      const bucket = `casuro-${appId.toLowerCase()}-${space}`;
      return {
        bucket, prefix: "files/", endpoint: "https://t3.storage.dev", region: "auto",
        accessKeyId: `key-${bucket}-${calls.length}`, secretAccessKey: `secret-${bucket}-${calls.length}`,
      };
    },
    deletePrefix: async (input) => void calls.push(["deletePrefix", input]),
    presignPut: async ({ key }) => `https://put/${key}`,
    presignGet: async ({ key }) => `https://get/${key}`,
  },
};
// Not mock.module: that would replace the providers module for every test
// file bun runs after this one. The platform gets its providers from
// providersFromEnv(), which with MICRO_APPS_PROVIDERS=fake is one shared
// object; its methods are swapped for the recorders above, and put back.
const saved = [];
const realFetch = globalThis.fetch;
globalThis.fetch = async () => new Response("{}", { status: 202 });

let access, apps, releases, builder, provision, types;
beforeAll(async () => {
  const shared = (await import("../apps/web/convex/microApps/providers/index.ts")).providersFromEnv();
  for (const group of ["machines", "databases", "files"]) {
    saved.push([shared[group], { ...shared[group] }]);
    Object.assign(shared[group], providers[group]);
  }
  access = await import("../apps/web/convex/microApps/access.ts");
  apps = await import("../apps/web/convex/microApps/apps.ts");
  releases = await import("../apps/web/convex/microApps/releases.ts");
  builder = await import("../apps/web/convex/microApps/builder.ts");
  provision = await import("../apps/web/convex/microApps/provision.ts");
  types = await import("../apps/web/convex/microApps/providers/types.ts");
});

afterAll(() => {
  for (const [target, original] of saved) Object.assign(target, original);
  globalThis.fetch = realFetch;
});

const SECRET = "server-secret";
const sha = (c) => c.repeat(40);
const of = (op) => calls.filter(([name]) => name === op).map(([, input]) => input);

let b;
beforeEach(() => {
  calls.length = 0;
  hooks.deploy = null;
  b = backend({
    users: [{ _id: "users:owner", clerkId: "c-owner", email: "owner@team.test", firstName: "Olive" }],
    organizations: [{ _id: "organizations:team", name: "Team", kind: "organization" }],
    memberships: [{ orgId: "organizations:team", userId: "users:owner", role: "owner", status: "active" }],
  });
});

async function provisioned(name = "Tracker") {
  const ids = await b.call(apps.create, { organizationId: "organizations:team", name }, "c-owner");
  await b.drain(["microApps/provision:run"]);
  return ids;
}
const appRow = (appId) => b.rows("microApps").find((a) => a._id === appId);
const releaseRow = (id) => b.rows("microAppReleases").find((r) => r._id === id);

/** A release up to "starting": requested, context fetched, built, migrated. */
async function migrated(appId, commit, restorePoint = 1_000) {
  const { releaseId } = await b.call(releases.release, { appId, commit }, "c-owner");
  await b.call(builder.releaseContext, { secret: SECRET, releaseId });
  await b.call(builder.reportRelease, { secret: SECRET, releaseId, step: "built", image: `img:${commit.slice(0, 1)}` });
  await b.call(builder.reportRelease, { secret: SECRET, releaseId, step: "migrated", restorePoint });
  return releaseId;
}
async function shipped(appId, commit) {
  const releaseId = await migrated(appId, commit);
  await b.drain(["microApps/releases:activate", "microApps/releases:cleanup"]);
  return releaseId;
}

// ---------------------------------------------------------------------------

test("resource names come from the app id, with the deployment's prefix, lower case", async () => {
  expect(types.resourceName("K57Abc", {})).toBe("casuro-k57abc");
  expect(types.resourceName("k57abc", { MICRO_APPS_RESOURCE_PREFIX: "Staging" })).toBe("staging-k57abc");
  const { appId } = await provisioned("Tracker");
  const name = `casuro-${appId}`.toLowerCase();
  expect(of("createApp")).toEqual([{ name }]);
  expect(of("createProject")).toEqual([{ name }]);
  expect(appRow(appId).infra.machine.appName).toBe(name);
  expect(appRow(appId).slug).toBe("tracker");
});

test("an app provisioned with slug names keeps them when provisioning runs again", async () => {
  const { appId } = await provisioned("Legacy");
  const app = appRow(appId);
  app.infra.machine.appName = "legacy";
  // Its preview token row is missing, so provisioning has work to do.
  const row = b.rows("microAppSecrets").find((r) => r.appId === appId && r.space === "preview" && r.name === "DATABASE_URL");
  await b.ctx.db.delete(row._id);
  calls.length = 0;
  await b.ctx.runAction("microApps/provision:run", { appId });
  expect(of("createApp")).toEqual([{ name: "legacy" }]);
  expect(of("createProject")).toEqual([{ name: "legacy" }]);
});

test("an app made before tokens per space gets its own preview token on the next run", async () => {
  const { appId, sessionId } = await provisioned("Older");
  const app = appRow(appId);
  // As apps.create wrote them before: one token in both spaces, no preview hash.
  const liveToken = (await b.call(builder.previewEnv, { secret: SECRET, sessionId })).CASURO_APP_TOKEN;
  const { decryptSecret, encryptSecret } = await import("../apps/web/convex/lib/keycrypto.ts");
  const liveRow = b.rows("microAppSecrets").find((r) => r.appId === appId && r.space === "live" && r.name === "CASURO_APP_TOKEN");
  liveRow.cipher = await encryptSecret(liveToken);
  app.tokenHash = await access.sha256Hex(liveToken);
  delete app.previewTokenHash;

  await b.ctx.runAction("microApps/provision:run", { appId });
  const preview = await b.call(builder.previewEnv, { secret: SECRET, sessionId });
  expect(preview.CASURO_APP_TOKEN).toMatch(/^[A-Za-z0-9_-]{43}$/);
  expect(preview.CASURO_APP_TOKEN).not.toBe(liveToken);
  expect(appRow(appId).previewTokenHash).toBe(await access.sha256Hex(preview.CASURO_APP_TOKEN));
  expect(appRow(appId).tokenHash).toBe(await access.sha256Hex(liveToken));
  expect(await decryptSecret(liveRow.cipher)).toBe(liveToken);

  // Once set, a later run leaves it alone.
  const hash = appRow(appId).previewTokenHash;
  await b.ctx.runAction("microApps/provision:run", { appId });
  expect(appRow(appId).previewTokenHash).toBe(hash);
});

test("the scratch branch is recorded and deleted when the release goes live", async () => {
  const { appId } = await provisioned();
  const releaseId = await migrated(appId, sha("a"));
  const scratch = of("createBranch").at(-1);
  expect(scratch.parentBranchId).toBe("br-live");
  expect(releaseRow(releaseId).scratchBranchId).toBe("br-release-1");
  await b.drain(["microApps/releases:activate", "microApps/releases:cleanup"]);
  expect(releaseRow(releaseId).status).toBe("live");
  expect(of("deleteBranch")).toEqual([{ projectId: scratch.projectId, branchId: "br-release-1" }]);
  expect(releaseRow(releaseId).scratchBranchId).toBeUndefined();
  expect(of("resetBranch")).toEqual([]);
  expect(appRow(appId).deployedReleaseId).toBe(releaseId);
  expect(appRow(appId).deployLease).toBeUndefined();
});

test("a release that fails before migrating live deletes its scratch branch and restores nothing", async () => {
  const { appId } = await provisioned();
  const { releaseId } = await b.call(releases.release, { appId, commit: sha("b") }, "c-owner");
  await b.call(builder.releaseContext, { secret: SECRET, releaseId });
  await b.call(builder.reportRelease, { secret: SECRET, releaseId, step: "failed", error: "scratch migration failed" });
  await b.drain(["microApps/releases:cleanup"]);
  expect(releaseRow(releaseId)).toEqual(expect.objectContaining({ status: "failed", error: "scratch migration failed" }));
  expect(of("deleteBranch").map((c) => c.branchId)).toEqual(["br-release-1"]);
  expect(of("resetBranch")).toEqual([]);
  expect(releaseRow(releaseId).databaseRestored).toBeUndefined();
});

test("a release that fails after live was migrated resets live to the restore point", async () => {
  const { appId } = await provisioned();
  const first = await shipped(appId, sha("a"));
  hooks.deploy = async () => {
    throw new Error("machine did not start");
  };
  const second = await migrated(appId, sha("b"), 4_242);
  await b.drain(["microApps/releases:activate", "microApps/releases:cleanup"]);
  expect(releaseRow(second)).toEqual(expect.objectContaining({ status: "failed", databaseRestored: true }));
  expect(of("resetBranch")).toEqual([{ projectId: expect.any(String), branchId: "br-live", toTimestamp: 4_242 }]);
  expect(appRow(appId).liveReleaseId).toBe(first);
  expect(appRow(appId).deployLease).toBeUndefined();

  // A job that took the restore point and failed migrating live reports it too.
  hooks.deploy = null;
  const { releaseId: third } = await b.call(releases.release, { appId, commit: sha("c") }, "c-owner");
  await b.call(builder.reportRelease, { secret: SECRET, releaseId: third, step: "built", image: "img:c" });
  await b.call(builder.reportRelease, { secret: SECRET, releaseId: third, step: "failed", restorePoint: 5_000, error: "0007 failed" });
  await b.drain(["microApps/releases:cleanup"]);
  expect(releaseRow(third)).toEqual(expect.objectContaining({ status: "failed", restorePoint: 5_000, databaseRestored: true }));
  expect(of("resetBranch").at(-1).toTimestamp).toBe(5_000);
});

test("deploys are one at a time: a held lease defers, an expired one is taken over", async () => {
  const { appId } = await provisioned();
  const releaseId = await migrated(appId, sha("a"));
  appRow(appId).deployLease = { owner: "someone-else", until: Date.now() + 60_000 };
  b.scheduled.length = 0;
  await b.ctx.runAction("microApps/releases:activate", { releaseId });
  expect(of("deploy")).toEqual([]);
  expect(releaseRow(releaseId).status).toBe("starting");
  expect(b.scheduled).toEqual([{ name: "microApps/releases:activate", args: { releaseId, attempt: 1 } }]);

  // The holder crashed: once its lease has expired the next try goes ahead.
  appRow(appId).deployLease.until = Date.now() - 1;
  await b.drain(["microApps/releases:activate"]);
  expect(of("deploy")).toHaveLength(1);
  expect(releaseRow(releaseId).status).toBe("live");
  expect(appRow(appId).deployLease).toBeUndefined();

  // The lease is held while the machine is being deployed.
  let during;
  hooks.deploy = async () => {
    during = { ...appRow(appId).deployLease };
  };
  await b.ctx.runAction("microApps/releases:redeploy", { appId });
  expect(during.owner).toEqual(expect.any(String));
  expect(during.until).toBeGreaterThan(Date.now());
  expect(appRow(appId).deployLease).toBeUndefined();

  // Taken by one, refused to another until released.
  expect(await b.ctx.runMutation("microApps/releases:takeLease", { appId, owner: "a" })).toBe(true);
  expect(await b.ctx.runMutation("microApps/releases:takeLease", { appId, owner: "b" })).toBe(false);
  await b.ctx.runMutation("microApps/releases:releaseLease", { appId, owner: "b" });
  expect(appRow(appId).deployLease.owner).toBe("a");
  await b.ctx.runMutation("microApps/releases:releaseLease", { appId, owner: "a" });
  expect(appRow(appId).deployLease).toBeUndefined();
});

test("redeploy does nothing unless the release it names is still live", async () => {
  const { appId } = await provisioned();
  const first = await shipped(appId, sha("a"));
  const second = await shipped(appId, sha("b"));
  calls.length = 0;
  expect(await b.ctx.runAction("microApps/releases:redeploy", { appId, releaseId: first })).toBe("not-live");
  expect(of("deploy")).toEqual([]);
  expect(await b.ctx.runAction("microApps/releases:redeploy", { appId, releaseId: second })).toBe("deployed");
  expect(of("deploy").map((d) => d.image)).toEqual(["img:b"]);
  expect(appRow(appId).deployedReleaseId).toBe(second);

  // Busy: retried later pinned to the same release.
  appRow(appId).deployLease = { owner: "x", until: Date.now() + 60_000 };
  b.scheduled.length = 0;
  expect(await b.ctx.runAction("microApps/releases:redeploy", { appId })).toBe("busy");
  expect(b.scheduled).toEqual([{ name: "microApps/releases:redeploy", args: { appId, releaseId: second, attempt: 1 } }]);
});

test("pause turns autostart off and stops the machine; resume is a full redeploy", async () => {
  const { appId } = await provisioned();
  const releaseId = await shipped(appId, sha("a"));
  expect(of("deploy").at(-1).autostart).toBe(true);
  appRow(appId).status = "paused";
  calls.length = 0;
  await b.ctx.runAction("microApps/releases:pauseMachine", { appId });
  expect(calls.map(([op]) => op)).toEqual(["deploy", "stop"]);
  expect(of("deploy")[0]).toEqual(expect.objectContaining({ image: "img:a", autostart: false }));
  expect(appRow(appId).deployLease).toBeUndefined();

  // Not paused any more by the time it runs: nothing.
  appRow(appId).status = "live";
  calls.length = 0;
  await b.ctx.runAction("microApps/releases:pauseMachine", { appId });
  expect(calls).toEqual([]);

  expect(await b.ctx.runAction("microApps/releases:redeploy", { appId })).toBe("deployed");
  expect(of("deploy")[0]).toEqual(expect.objectContaining({ image: "img:a" }));
  expect(of("deploy")[0].autostart ?? true).toBe(true);
  expect(appRow(appId).deployedReleaseId).toBe(releaseId);
});

test("pausing leaves a routed key sealed on the machine, as publishing did", async () => {
  const proxy = { MICRO_APPS_KEY_PROXY_URL: "http://keys.flycast", MICRO_APPS_KEY_PROXY_SEAL_KEY: "09".repeat(32), MICRO_APPS_KEY_PROXY_FLY_ORG: "org" };
  const { appId } = await provisioned();
  await shipped(appId, sha("a"));
  appRow(appId).neededSecrets = [{ name: "PAY_KEY", description: "", host: "api.pay.test" }];
  await b.call((await import("../apps/web/convex/microApps/secrets.ts")).setSecret, { appId, space: "live", name: "PAY_KEY", value: "sk_live_1" }, "c-owner");
  appRow(appId).status = "paused";
  calls.length = 0;
  Object.assign(process.env, proxy);
  try {
    await b.ctx.runAction("microApps/releases:pauseMachine", { appId });
  } finally {
    for (const name of Object.keys(proxy)) delete process.env[name];
  }
  expect(of("deploy")[0].secrets.PAY_KEY).toStartWith("casuro-sealed:");
});

test("each space has its own bucket and key; the preview space never holds live's", async () => {
  const { appId, sessionId } = await provisioned();
  const resource = `casuro-${appId.toLowerCase()}`;
  expect(of("createPrefix")).toEqual([{ appId, space: "live" }, { appId, space: "preview" }]);
  expect(appRow(appId).infra.files).toEqual({ bucket: `${resource}-live`, prefix: "files/" });

  const { decryptSecret } = await import("../apps/web/convex/lib/keycrypto.ts");
  const space = async (name) =>
    Object.fromEntries(
      await Promise.all(
        b.rows("microAppSecrets")
          .filter((r) => r.appId === appId && r.space === name && r.name.startsWith("S3_"))
          .map(async (r) => [r.name, await decryptSecret(r.cipher)]),
      ),
    );
  const live = await space("live");
  const preview = await space("preview");
  expect(live.S3_BUCKET).toBe(`${resource}-live`);
  expect(preview.S3_BUCKET).toBe(`${resource}-preview`);
  for (const vars of [live, preview]) {
    expect(Object.keys(vars).sort()).toEqual(["S3_ACCESS_KEY_ID", "S3_BUCKET", "S3_ENDPOINT", "S3_PREFIX", "S3_REGION", "S3_SECRET_ACCESS_KEY"]);
  }
  const env = await b.call(builder.previewEnv, { secret: SECRET, sessionId });
  for (const name of ["S3_BUCKET", "S3_ACCESS_KEY_ID", "S3_SECRET_ACCESS_KEY"]) {
    expect(env[name]).toBe(preview[name]);
    expect(Object.values(env)).not.toContain(live[name]);
  }
  expect(env.S3_SESSION_TOKEN).toBeUndefined();
  // Nothing expires: no expiry is written and no renewal is left to run.
  expect("credentialsExpireAt" in appRow(appId).infra.files).toBe(false);
  expect(provision.refreshFiles).toBeUndefined();
});

test("a provisioning run over a live app replaces its bucket keys and redeploys the machine with them", async () => {
  const { appId } = await provisioned();
  await shipped(appId, sha("a"));
  const liveKey = () => b.rows("microAppSecrets").find((r) => r.appId === appId && r.space === "live" && r.name === "S3_ACCESS_KEY_ID");
  const before = liveKey().cipher;
  // As if an older app had no preview token yet, so run goes through again.
  b.rows("microAppSecrets").splice(
    b.rows("microAppSecrets").findIndex((r) => r.appId === appId && r.space === "preview" && r.name === "S3_PREFIX"),
    1,
  );
  calls.length = 0;
  b.scheduled.length = 0;
  await b.ctx.runAction("microApps/provision:run", { appId });
  expect(liveKey().cipher).not.toBe(before);
  expect(b.scheduled).toEqual([{ name: "microApps/releases:redeploy", args: { appId } }]);
  await b.drain(["microApps/releases:redeploy"]);
  const { decryptSecret } = await import("../apps/web/convex/lib/keycrypto.ts");
  expect(of("deploy")[0].secrets.S3_ACCESS_KEY_ID).toBe(await decryptSecret(liveKey().cipher));

  // A draft has no machine to restart.
  const { appId: draft } = await provisioned("Draft");
  b.rows("microAppSecrets").splice(
    b.rows("microAppSecrets").findIndex((r) => r.appId === draft && r.name === "S3_PREFIX"),
    1,
  );
  b.scheduled.length = 0;
  await b.ctx.runAction("microApps/provision:run", { appId: draft });
  expect(b.scheduled).toEqual([]);
});

test("setPreview keeps the traffic token encrypted; previewRoute answers for the preview space", async () => {
  const { appId, sessionId } = await provisioned("Board");
  let route = await b.ctx.runQuery("microApps/builder:previewRoute", { slug: "board" });
  expect(route).toEqual({
    appId, name: "Board", status: "draft", origin: null, gatewaySecretCipher: expect.any(String), trafficCipher: null, jobPaths: [], webhooks: [],
  });
  const previewSecret = b.rows("microAppSecrets").find((r) => r.appId === appId && r.space === "preview" && r.name === "CASURO_GATEWAY_SECRET");
  const liveSecret = b.rows("microAppSecrets").find((r) => r.appId === appId && r.space === "live" && r.name === "CASURO_GATEWAY_SECRET");
  expect(route.gatewaySecretCipher).toBe(previewSecret.cipher);
  expect(route.gatewaySecretCipher).not.toBe(liveSecret.cipher);

  await b.call(builder.setPreview, {
    secret: SECRET, sessionId, sandboxId: "sbx-1", previewUrl: "https://3000-sbx.e2b.app", trafficToken: "e2b-traffic-1",
  });
  const session = b.rows("microAppSessions").find((s) => s._id === sessionId);
  expect(session.previewTrafficCipher).toEqual(expect.any(String));
  expect(JSON.stringify(session)).not.toContain("e2b-traffic-1");
  route = await b.ctx.runQuery("microApps/builder:previewRoute", { slug: "board" });
  expect(route.status).toBe("live");
  expect(route.origin).toBe("https://3000-sbx.e2b.app");
  const { decryptSecret } = await import("../apps/web/convex/lib/keycrypto.ts");
  expect(await decryptSecret(route.trafficCipher)).toBe("e2b-traffic-1");

  await b.call(builder.setPreview, {
    secret: SECRET, sessionId, sandboxId: "x:2", previewUrl: "https://x-3000.port.test", trafficHeaders: { cookie: "_auth=t" },
  });
  route = await b.ctx.runQuery("microApps/builder:previewRoute", { slug: "board" });
  expect(await decryptSecret(route.trafficCipher)).toBe('{"cookie":"_auth=t"}');

  // A new sandbox without any drops the old one's.
  await b.call(builder.setPreview, { secret: SECRET, sessionId, sandboxId: "sbx-2", previewUrl: "https://3000-sbx2.e2b.app" });
  expect((await b.ctx.runQuery("microApps/builder:previewRoute", { slug: "board" })).trafficCipher).toBeNull();

  expect(await b.ctx.runQuery("microApps/builder:previewRoute", { slug: "nope" })).toBeNull();
  appRow(appId).status = "deleted";
  expect(await b.ctx.runQuery("microApps/builder:previewRoute", { slug: "board" })).toBeNull();
  appRow(appId).status = "draft";
  const orgs = process.env.MICRO_APPS_ORGS;
  process.env.MICRO_APPS_ORGS = "organizations:other";
  try {
    expect(await b.ctx.runQuery("microApps/builder:previewRoute", { slug: "board" })).toBeNull();
  } finally {
    process.env.MICRO_APPS_ORGS = orgs;
  }
});

test("the builder builds from the first message: a data model is saved, never waited on", async () => {
  const { sessionId } = await provisioned("Votes");
  const session = () => b.rows("microAppSessions").find((s) => s._id === sessionId);
  expect(session().stage).toBe("build");
  await b.call(builder.setDataModel, { secret: SECRET, sessionId, dataModel: "Ideas and votes." });
  await b.call(builder.setDataModel, { secret: SECRET, sessionId, dataModel: "Ideas, votes and comments." });
  expect(session()).toMatchObject({ stage: "build", dataModel: "Ideas, votes and comments." });
});

test("forAgent names the model the organization's registry gives apps.builder", async () => {
  const { sessionId } = await provisioned("Models");
  const { getSite } = await import("../apps/web/convex/lib/ai/registry.ts");
  const fallback = await b.call(builder.forAgent, { secret: SECRET, sessionId });
  expect(fallback.model).toBe(getSite("apps.builder").defaultModel);
  expect(fallback.thinkingLevel).toBeUndefined();
  expect(Array.isArray(fallback.models)).toBe(true);

  // The hosted product's router, saved before: not offered here, so the site's own model runs, with nothing to choose between.
  b.add("orgModelOverrides", { organizationId: "organizations:team", key: "apps.builder", model: "casuro/auto", updatedAt: 1 });
  const auto = await b.call(builder.forAgent, { secret: SECRET, sessionId });
  expect(auto.model).toBe(fallback.model);
  expect(auto.routing).toBeUndefined();
  expect(Array.isArray(auto.models)).toBe(true);

  // An override to a model the organization does not allow does not run.
  b.rows("orgModelOverrides")[0].model = "nobody/no-such-model";
  expect((await b.call(builder.forAgent, { secret: SECRET, sessionId })).model).toBe(fallback.model);
});

// ---------------------------------------------------------------------------
// The mate an app's builder works as (convex/microApps/builderMate.ts).

test("an app made with a mate: the builder works as it, on its model, with its words", async () => {
  const { getSite } = await import("../apps/web/convex/lib/ai/registry.ts");
  const { _id: mateId } = b.add("mates", {
    organizationId: "organizations:team",
    ownerId: "users:owner",
    name: "Juno",
    instructions: "Plain words. Likes green.",
    thinkingLevel: "high",
    color: "emerald",
    shape: "koala",
  });
  const { appId, sessionId } = await b.call(
    apps.create,
    { organizationId: "organizations:team", name: "With a mate", mateId },
    "c-owner",
  );
  const agent = await b.call(builder.forAgent, { secret: SECRET, sessionId });
  expect(agent.mate).toEqual({ name: "Juno", instructions: "Plain words. Likes green." });
  // The mate's thinking level stands in until one is picked in the app's own box.
  expect(agent.thinkingLevel).toBe("high");
  // A mate with no model of its own leaves the builder on its site's.
  expect([getSite("apps.builder").defaultModel, "casuro/auto"]).toContain(agent.model);

  // The page gets the face, never the mate's words.
  const page = await b.call(apps.get, { appId }, "c-owner");
  expect(page.mate).toEqual({ name: "Juno", color: "emerald", texture: null, shape: "koala", avatar: null });
  expect(JSON.stringify(page.mate)).not.toContain("Likes green");

  // A mate deleted since is no mate: Casuro's builder again.
  await b.ctx.db.delete(mateId);
  const after = await b.call(builder.forAgent, { secret: SECRET, sessionId });
  expect(after.mate).toBeUndefined();
  expect((await b.call(apps.get, { appId }, "c-owner")).mate).toBeNull();
});

test("only the maker's own mate can be picked for an app", async () => {
  const { _id: theirs } = b.add("mates", {
    organizationId: "organizations:team",
    ownerId: "users:someone-else",
    name: "Not yours",
    instructions: "Private.",
  });
  await expect(
    b.call(apps.create, { organizationId: "organizations:team", name: "Borrowed", mateId: theirs }, "c-owner"),
  ).rejects.toThrow("not one of yours");
  expect(b.rows("microApps").some((a) => a.name === "Borrowed")).toBe(false);

  const { _id: elsewhere } = b.add("mates", {
    organizationId: "organizations:other",
    ownerId: "users:owner",
    name: "Other workspace",
    instructions: "",
  });
  await expect(
    b.call(apps.create, { organizationId: "organizations:team", name: "Crossed", mateId: elsewhere }, "c-owner"),
  ).rejects.toThrow("not one of yours");
});

// ---------------------------------------------------------------------------
// Playbooks: finished apps to start from (convex/microApps/playbooks.ts).
// The copying of the code itself is an action over the file store; these
// are the rules around it.

const playbooks = await import("../apps/web/convex/microApps/playbooks.ts");

async function onShelf(slug = "team-expenses", over = {}) {
  const { appId, sessionId } = await provisioned("Source");
  await b.call(builder.recordTurn, { secret: SECRET, sessionId, sha: sha("a"), message: "Built", files: [] });
  await b.call(builder.setDataModel, { secret: SECRET, sessionId, dataModel: "Expenses and who approved them." });
  const source = await b.call(playbooks.sourceForPlaybook, { appId });
  const playbookId = await b.call(playbooks.putOnShelf, {
    slug,
    title: "Team expenses",
    about: "Members claim, admins approve",
    order: 10,
    repoKey: `_platform/playbooks/${slug}.bundle`,
    headCommit: source.headCommit,
    dataModel: source.dataModel,
    sourceAppId: appId,
    ...over,
  });
  return { playbookId, appId };
}

test("a playbook is a saved version of an app, listed for the account's members", async () => {
  const { playbookId } = await onShelf();
  const shelf = await b.call(playbooks.list, { organizationId: "organizations:team" }, "c-owner");
  // One with no account of its own is Casuro's: official, and public.
  expect(shelf).toEqual([
    {
      _id: playbookId,
      slug: "team-expenses",
      kind: "app",
      title: "Team expenses",
      about: "Members claim, admins approve",
      coverUrl: null,
      official: true,
      visibility: "public",
      by: "Mates",
      mine: false,
      uses: 0,
    },
  ]);
  // Not to someone outside the account, and not once it is taken off the shelf.
  expect(await b.call(playbooks.list, { organizationId: "organizations:team" }, "c-stranger")).toEqual([]);
  await b.call(playbooks.setPublished, { slug: "team-expenses", published: false });
  expect(await b.call(playbooks.list, { organizationId: "organizations:team" }, "c-owner")).toEqual([]);

  // Saving it again brings the same playbook up to date, not a second one.
  const again = await onShelf("team-expenses", { title: "Team expenses 2" });
  expect(again.playbookId).toBe(playbookId);
  expect(b.rows("microAppPlaybooks")).toHaveLength(1);
});

test("an app with nothing saved cannot become a playbook", async () => {
  const { appId } = await provisioned("Empty");
  await expect(b.call(playbooks.sourceForPlaybook, { appId })).rejects.toThrow("no saved version");
});

test("an app started from a playbook stands at its version, with its data model, waiting for its sample data", async () => {
  const { playbookId } = await onShelf();
  const begun = await b.call(playbooks.begin, { organizationId: "organizations:team", playbookId }, "c-owner");
  expect(begun.playbookRepoKey).toBe("_platform/playbooks/team-expenses.bundle");
  // Its own key: the copy never writes over the playbook or another app.
  expect(begun.appRepoKey).toBe(`_platform/repos/${begun.appId}.bundle`);
  expect(appRow(begun.appId).name).toBe("Team expenses");

  await b.call(playbooks.finish, { appId: begun.appId, sessionId: begun.sessionId, playbookId });
  const session = b.rows("microAppSessions").find((s) => s._id === begun.sessionId);
  expect(session.headCommit).toBe(sha("a"));
  expect(session.dataModel).toBe("Expenses and who approved them.");
  expect(session.playbook).toEqual({ playbookId, title: "Team expenses", seeded: false });
  expect(b.rows("microAppCommits").some((c) => c.appId === begun.appId && c.message.includes('playbook "Team expenses"'))).toBe(true);

  // The builder's host is told, and says when the sample data is in.
  let agent = await b.call(builder.forAgent, { secret: SECRET, sessionId: begun.sessionId });
  expect(agent.playbook).toEqual({ title: "Team expenses", seeded: false });
  await expect(b.call(playbooks.seeded, { secret: "nope", sessionId: begun.sessionId })).rejects.toThrow("Invalid server secret");
  await b.call(playbooks.seeded, { secret: SECRET, sessionId: begun.sessionId });
  agent = await b.call(builder.forAgent, { secret: SECRET, sessionId: begun.sessionId });
  expect(agent.playbook).toEqual({ title: "Team expenses", seeded: true });
});

test("an app started from a playbook gets its webhook routes, on the app and on the version it stands at", async () => {
  const { appId, sessionId } = await provisioned("Board source");
  await b.call(builder.recordTurn, { secret: SECRET, sessionId, sha: sha("b"), message: "Built", files: [], webhooks: ["/api/webhooks/ashby"] });
  const source = await b.call(playbooks.sourceForPlaybook, { appId });
  expect(source.webhooks).toEqual(["/api/webhooks/ashby"]);
  const playbookId = await b.call(playbooks.putOnShelf, {
    slug: "job-board",
    title: "Job board",
    about: "Jobs and applicants",
    order: 10,
    repoKey: "_platform/playbooks/job-board.bundle",
    headCommit: source.headCommit,
    webhooks: source.webhooks,
    sourceAppId: appId,
  });
  const begun = await b.call(playbooks.begin, { organizationId: "organizations:team", playbookId }, "c-owner");
  await b.call(playbooks.finish, { appId: begun.appId, sessionId: begun.sessionId, playbookId });
  expect(appRow(begun.appId).webhooks).toEqual(["/api/webhooks/ashby"]);
  // So publishing it before any change opens them on the live app too.
  const commit = b.rows("microAppCommits").find((c) => c.appId === begun.appId && c.sha === sha("b"));
  expect(commit.webhooks).toEqual(["/api/webhooks/ashby"]);
});

test("a playbook off the shelf cannot be started from", async () => {
  const { playbookId } = await onShelf();
  await b.call(playbooks.setPublished, { slug: "team-expenses", published: false });
  const before = b.rows("microApps").length;
  await expect(b.call(playbooks.begin, { organizationId: "organizations:team", playbookId }, "c-owner")).rejects.toThrow(
    "not on the shelf",
  );
  expect(b.rows("microApps")).toHaveLength(before);
});

// An account's own playbooks: private to it, or public; official is Casuro's alone.

const README = "# Mine\n\nAdd OPENAI_API_KEY in Secrets.";

async function savedBy(visibility, name = "Mine") {
  const { appId, sessionId } = await provisioned(name);
  await b.call(builder.recordTurn, { secret: SECRET, sessionId, sha: sha("b"), message: "Built", files: [], readme: README });
  const ready = await b.call(playbooks.prepareSave, { appId, title: `${name} playbook`, about: "For the team", visibility }, "c-owner");
  const playbookId = await b.call(playbooks.putOnShelf, {
    slug: ready.slug,
    title: `${name} playbook`,
    about: "For the team",
    order: ready.order,
    repoKey: `_platform/playbooks/${ready.slug}.bundle`,
    headCommit: ready.headCommit,
    sourceAppId: appId,
    organizationId: ready.organizationId,
    createdBy: ready.userId,
    visibility,
    official: ready.official,
  });
  return { appId, playbookId, ready };
}

function anotherAccount() {
  b.add("organizations", { _id: "organizations:other", name: "Other Co", kind: "organization" });
  b.add("users", { _id: "users:olga", clerkId: "c-olga", email: "olga@other.test", firstName: "Olga" });
  b.add("memberships", { orgId: "organizations:other", userId: "users:olga", role: "owner", status: "active" });
  process.env.MICRO_APPS_ORGS = "organizations:team,organizations:other";
}

test("a workspace's own playbook is found by that workspace alone; a public one by everyone", async () => {
  anotherAccount();
  try {
    const mine = await savedBy("organization", "Private");
    // A page never gives Casuro's mark.
    expect(mine.ready.official).toBe(false);
    const team = await b.call(playbooks.list, { organizationId: "organizations:team" }, "c-owner");
    expect(team.map((p) => [p.title, p.mine, p.official, p.by])).toEqual([["Private playbook", true, false, "Team"]]);
    expect(await b.call(playbooks.list, { organizationId: "organizations:other" }, "c-olga")).toEqual([]);
    // And cannot be started from by going around the list.
    await expect(
      b.call(playbooks.begin, { organizationId: "organizations:other", playbookId: mine.playbookId }, "c-olga"),
    ).rejects.toThrow("not on the shelf");

    const open = await savedBy("public", "Open");
    const other = await b.call(playbooks.list, { organizationId: "organizations:other" }, "c-olga");
    expect(other.map((p) => [p.title, p.mine, p.by])).toEqual([["Open playbook", false, "Team"]]);

    // Each app started from it is counted and kept, with whose playbook it was.
    const begun = await b.call(playbooks.begin, { organizationId: "organizations:other", playbookId: open.playbookId }, "c-olga");
    expect(b.rows("microAppPlaybooks").find((p) => p._id === open.playbookId).uses).toBe(1);
    expect(b.rows("microAppPlaybookUses")).toMatchObject([
      {
        playbookId: open.playbookId,
        ownerOrganizationId: "organizations:team",
        appId: begun.appId,
        organizationId: "organizations:other",
        userId: "users:olga",
      },
    ]);
  } finally {
    process.env.MICRO_APPS_ORGS = "organizations:team";
  }
});

test("an app has one playbook: saving again updates it, and it can be taken out and put back", async () => {
  const first = await savedBy("organization", "Once");
  const again = await b.call(
    playbooks.prepareSave,
    { appId: first.appId, title: "A new title", about: "Changed", visibility: "public" },
    "c-owner",
  );
  expect(again.slug).toBe(first.ready.slug);

  let panel = await b.call(playbooks.forApp, { appId: first.appId }, "c-owner");
  expect(panel).toMatchObject({ canSave: true, playbook: { published: true, visibility: "organization", uses: 0 } });
  await b.call(playbooks.unpublish, { appId: first.appId }, "c-owner");
  panel = await b.call(playbooks.forApp, { appId: first.appId }, "c-owner");
  expect(panel.playbook.published).toBe(false);
  expect(await b.call(playbooks.list, { organizationId: "organizations:team" }, "c-owner")).toEqual([]);
});

test("only someone who manages the app can make it a playbook", async () => {
  const { appId, sessionId } = await provisioned("Guarded");
  await b.call(builder.recordTurn, { secret: SECRET, sessionId, sha: sha("d"), message: "Built", files: [] });
  b.add("users", { _id: "users:eve", clerkId: "c-eve", email: "eve@elsewhere.test" });
  await expect(
    b.call(playbooks.prepareSave, { appId, title: "Stolen", about: "Not mine", visibility: "public" }, "c-eve"),
  ).rejects.toThrow();
  const seen = await b.call(playbooks.forApp, { appId }, "c-eve").catch(() => null);
  expect(seen).toBeNull();
});

test("an app started from a playbook cannot be saved as one", async () => {
  const { playbookId } = await onShelf();
  const begun = await b.call(playbooks.begin, { organizationId: "organizations:team", playbookId }, "c-owner");
  await b.call(playbooks.finish, { appId: begun.appId, sessionId: begun.sessionId, playbookId });
  const panel = await b.call(playbooks.forApp, { appId: begun.appId }, "c-owner");
  expect(panel).toMatchObject({ fromPlaybook: true, canSave: false });
  await expect(
    b.call(playbooks.prepareSave, { appId: begun.appId, title: "Mine now", about: "A copy", visibility: "public" }, "c-owner"),
  ).rejects.toThrow("started from a playbook cannot be saved as one");
});

test("a README: kept from each saved version, required to save a playbook, and carried to apps started from it", async () => {
  const { appId, sessionId } = await provisioned("Documented");
  await b.call(builder.recordTurn, { secret: SECRET, sessionId, sha: sha("f"), message: "Built", files: [] });
  await expect(
    b.call(playbooks.prepareSave, { appId, title: "Docs", about: "With a README", visibility: "public" }, "c-owner"),
  ).rejects.toThrow("README first");

  await b.call(builder.recordTurn, { secret: SECRET, sessionId, sha: sha("a"), message: "Wrote it", files: ["README.md"], readme: `  ${README}\n` });
  expect(appRow(appId).readme).toBe(README);
  expect((await b.call(playbooks.forApp, { appId }, "c-owner")).readme).toBe(README);
  // An older Flue says nothing: the README stays. A version without one clears it.
  await b.call(builder.recordTurn, { secret: SECRET, sessionId, sha: sha("b"), message: "x", files: [] });
  expect(appRow(appId).readme).toBe(README);
  await b.call(builder.recordTurn, { secret: SECRET, sessionId, sha: sha("c"), message: "x", files: [], readme: null });
  expect(appRow(appId).readme).toBeUndefined();
  await b.call(builder.recordTurn, { secret: SECRET, sessionId, sha: sha("d"), message: "x", files: [], readme: README });

  const ready = await b.call(playbooks.prepareSave, { appId, title: "Docs", about: "With a README", visibility: "public" }, "c-owner");
  expect(ready.readme).toBe(README);
  const playbookId = await b.call(playbooks.putOnShelf, {
    slug: ready.slug,
    title: "Docs",
    about: "With a README",
    order: ready.order,
    repoKey: `_platform/playbooks/${ready.slug}.bundle`,
    headCommit: ready.headCommit,
    readme: ready.readme,
    sourceAppId: appId,
    organizationId: ready.organizationId,
    createdBy: ready.userId,
    visibility: "public",
    official: false,
  });

  // An app started from it opens by asking its builder to read the README
  // and say what is left to set up, once.
  const begun = await b.call(playbooks.begin, { organizationId: "organizations:team", playbookId }, "c-owner");
  await b.call(playbooks.finish, { appId: begun.appId, sessionId: begun.sessionId, playbookId });
  expect(appRow(begun.appId).readme).toBe(README);
  expect(await b.call(apps.takePendingPrompt, { appId: begun.appId }, "c-owner")).toBe(playbooks.PLAYBOOK_FIRST_MESSAGE);
  expect(await b.call(apps.takePendingPrompt, { appId: begun.appId }, "c-owner")).toBeNull();
});

test("a playbook's picture: an upload must be an image, and is kept on later saves until the app's is asked for", async () => {
  const first = await savedBy("public", "Pictured");
  b.add("_storage", { _id: "_storage:doc", contentType: "application/pdf", size: 10 });
  b.add("_storage", { _id: "_storage:big", contentType: "image/png", size: 6 * 1024 * 1024 });
  b.add("_storage", { _id: "_storage:pic", contentType: "image/png", size: 2048 });
  const args = { appId: first.appId, title: "Pictured", about: "For the team", visibility: "public" };
  await expect(b.call(playbooks.prepareSave, { ...args, cover: "_storage:doc" }, "c-owner")).rejects.toThrow("must be an image");
  await expect(b.call(playbooks.prepareSave, { ...args, cover: "_storage:big" }, "c-owner")).rejects.toThrow("too large");
  expect((await b.call(playbooks.prepareSave, { ...args, cover: "_storage:pic" }, "c-owner")).keptCover).toBeNull();

  // Once the uploaded one is on the playbook, a plain save keeps it; asking for the app's does not.
  const row = b.rows("microAppPlaybooks").find((p) => p._id === first.playbookId);
  row.cover = { storageId: "_storage:pic", url: "https://files.test/pic" };
  row.coverCustom = true;
  expect((await b.call(playbooks.prepareSave, args, "c-owner")).keptCover).toBe("_storage:pic");
  expect((await b.call(playbooks.prepareSave, { ...args, appCover: true }, "c-owner")).keptCover).toBeNull();
  expect((await b.call(playbooks.forApp, { appId: first.appId }, "c-owner")).playbook).toMatchObject({
    coverUrl: "https://files.test/pic",
    coverCustom: true,
  });
  // Only a manager may upload one.
  b.add("users", { _id: "users:eve", clerkId: "c-eve", email: "eve@elsewhere.test" });
  await expect(b.call(playbooks.coverUploadUrl, { appId: first.appId }, "c-eve")).rejects.toThrow();
});

// ---------------------------------------------------------------------------
// A release's log (builder.appendReleaseLog, releases.logs).

test("a release's log is kept in order, once a piece, and read only by the app's managers", async () => {
  const { appId, sessionId } = await provisioned("Logged");
  await b.call(builder.recordTurn, { secret: SECRET, sessionId, sha: sha("e"), message: "Built", files: [] });
  const { releaseId } = await b.call(releases.release, { appId, commit: sha("e") }, "c-owner");

  await expect(b.call(builder.appendReleaseLog, { secret: "nope", releaseId, seq: 0, text: "x" })).rejects.toThrow(
    "Invalid server secret",
  );
  // Out of order on purpose: the reader gets them by their place, not by arrival.
  await b.call(builder.appendReleaseLog, { secret: SECRET, releaseId, seq: 1, text: "> install\nadded 382 packages\n" });
  await b.call(builder.appendReleaseLog, { secret: SECRET, releaseId, seq: 0, text: "Version 1\n" });
  // A retried piece changes nothing.
  await b.call(builder.appendReleaseLog, { secret: SECRET, releaseId, seq: 0, text: "something else\n" });
  // Past the limit, and nonsense places, are not kept.
  await b.call(builder.appendReleaseLog, { secret: SECRET, releaseId, seq: 400, text: "too far\n" });
  await b.call(builder.appendReleaseLog, { secret: SECRET, releaseId, seq: -1, text: "before the start\n" });
  expect(b.rows("microAppReleaseLogs")).toHaveLength(2);

  // These pieces carry no times of their own (a log from before lines did),
  // so each line gets the time its piece arrived.
  const read = await b.call(releases.logs, { releaseId }, "c-owner");
  expect(read.cut).toBe(false);
  expect(read.text.replace(/^\d+\t/gm, "")).toBe("Version 1\n> install\nadded 382 packages\n");
  expect(read.text.split("\n").filter(Boolean).every((line) => /^\d{10,16}\t/.test(line))).toBe(true);
  // A piece whose lines have their times is passed on as it is.
  const stamped = "1795000000000\tbuilt\n";
  await b.call(builder.appendReleaseLog, { secret: SECRET, releaseId, seq: 2, text: stamped });
  expect((await b.call(releases.logs, { releaseId }, "c-owner")).text.endsWith(stamped)).toBe(true);
  b.add("users", { _id: "users:nosy", clerkId: "c-nosy", email: "nosy@elsewhere.test" });
  expect(await b.call(releases.logs, { releaseId }, "c-nosy")).toBeNull();
});

// ---------------------------------------------------------------------------
// Sign-in for an app's own users (builder.setUserSignIn).

test("users' sign-in: the temporary Clerk keys become preview values, never over the owner's, and the claim token is kept", async () => {
  const { appId, sessionId } = await provisioned("Members area");
  const keys = { publishableKey: "pk_test_Y2xlcmsuZXhhbXBsZSQ", secretKey: "sk_test_abc123" };
  await expect(b.call(builder.setUserSignIn, { secret: "nope", sessionId, ...keys })).rejects.toThrow("Invalid server secret");
  await expect(b.call(builder.setUserSignIn, { secret: SECRET, sessionId, publishableKey: "x", secretKey: "y" })).rejects.toThrow(
    "not Clerk keys",
  );

  // The owner already chose their own secret key for the preview: it stays.
  const secretsModule = await import("../apps/web/convex/microApps/secrets.ts");
  await b.call(secretsModule.setSecret, { appId, space: "preview", name: "CLERK_SECRET_KEY", value: "sk_test_owners" }, "c-owner");
  await b.call(builder.setUserSignIn, { secret: SECRET, sessionId, ...keys, claimToken: "claim-me" });

  const rows = b.rows("microAppSecrets").filter((r) => r.appId === appId && r.name.startsWith("CLERK_"));
  expect(rows.map((r) => [r.space, r.name, r.source]).sort()).toEqual([
    ["preview", "CLERK_PUBLISHABLE_KEY", "owner"],
    ["preview", "CLERK_SECRET_KEY", "owner"],
  ]);
  // Encrypted at rest, like every other value.
  expect(JSON.stringify(rows)).not.toContain(keys.publishableKey);
  expect(appRow(appId).userSignIn).toMatchObject({ provider: "clerk", claimToken: "claim-me" });
  // The running preview is told to read its values again.
  expect(b.scheduled.some((j) => j.name === "microApps/secrets:refreshPreview")).toBe(true);
});

test("an open event caps how many apps one person has; a deleted app frees a place", async () => {
  process.env.MICRO_APPS_MAX_PER_PERSON = "2";
  try {
    await b.call(apps.create, { organizationId: "organizations:team", name: "One" }, "c-owner");
    const { appId } = await b.call(apps.create, { organizationId: "organizations:team", name: "Two" }, "c-owner");
    await expect(b.call(apps.create, { organizationId: "organizations:team", name: "Three" }, "c-owner")).rejects.toThrow(
      /2 apps, the most one person can have/,
    );
    b.rows("microApps").find((a) => a._id === appId).status = "deleted";
    await b.call(apps.create, { organizationId: "organizations:team", name: "Three" }, "c-owner");
    // An organization outside the cap; another one's name changes nothing.
    process.env.MICRO_APPS_UNCAPPED_ORGS = "organizations:elsewhere";
    await expect(b.call(apps.create, { organizationId: "organizations:team", name: "Four" }, "c-owner")).rejects.toThrow(/2 apps/);
    process.env.MICRO_APPS_UNCAPPED_ORGS = "organizations:elsewhere, organizations:team";
    await b.call(apps.create, { organizationId: "organizations:team", name: "Four" }, "c-owner");
  } finally {
    delete process.env.MICRO_APPS_MAX_PER_PERSON;
    delete process.env.MICRO_APPS_UNCAPPED_ORGS;
  }
});

// ---------------------------------------------------------------------------
// The builder running the app for its owner (convex/microApps/manage.ts)

const manage = await import("../apps/web/convex/microApps/manage.ts");

test("the builder publishes, pauses and opens an app for the person its conversation belongs to", async () => {
  const { appId, sessionId } = await provisioned("Managed");
  const mine = { secret: SECRET, sessionId };
  // Nothing saved: nothing to publish, and nothing to make public.
  await expect(b.call(manage.publish, mine)).rejects.toThrow(/nothing to publish/);
  await b.call(builder.recordTurn, { secret: SECRET, sessionId, sha: sha("a"), message: "Built", files: [] });
  expect(await b.call(manage.status, mine)).toMatchObject({ status: "draft", visibility: "private", live: null, unpublishedChanges: true });
  await expect(b.call(manage.setVisibility, { ...mine, visibility: "public" })).rejects.toThrow(/Publish the app first/);

  // Publish starts a release as the owner; a second ask waits for the first.
  const started = await b.call(manage.publish, mine);
  expect(started).toMatchObject({ started: true, number: 1 });
  expect(b.rows("microAppReleases").find((r) => r.appId === appId)).toMatchObject({ createdBy: "users:owner", commit: sha("a") });
  await expect(b.call(manage.publish, mine)).rejects.toThrow(/Version 1 is still being published/);

  // Live: nothing new to publish; pause closes it, resume opens it.
  const releaseId = b.rows("microAppReleases").find((r) => r.appId === appId)._id;
  await b.call(builder.releaseContext, { secret: SECRET, releaseId });
  await b.call(builder.reportRelease, { secret: SECRET, releaseId, step: "built", image: "img:a" });
  await b.call(builder.reportRelease, { secret: SECRET, releaseId, step: "migrated", restorePoint: 1 });
  await b.drain(["microApps/releases:activate", "microApps/releases:cleanup"]);
  expect(await b.call(manage.publish, mine)).toMatchObject({ started: false, number: 1 });
  expect(await b.call(manage.status, mine)).toMatchObject({ status: "live", live: { number: 1 }, unpublishedChanges: false, address: "https://managed.mates-apps.example" });
  await b.call(manage.setRunning, { ...mine, running: false });
  expect(appRow(appId).status).toBe("paused");
  await b.call(manage.setRunning, { ...mine, running: true });
  expect(appRow(appId).status).toBe("live");

  // Public starts the check of the published version; private is at once.
  expect(await b.call(manage.setVisibility, { ...mine, visibility: "public" })).toMatchObject({ visibility: "private", publicCheck: "checking" });
  expect(appRow(appId).launch).toMatchObject({ state: "checking", requestedBy: "users:owner" });
  expect(await b.call(manage.setVisibility, { ...mine, visibility: "private" })).toMatchObject({ visibility: "private", publicCheck: null });
});

test("the builder keeps a playbook of the app, and chooses the page on its cover", async () => {
  const { appId, sessionId } = await provisioned("Shelved");
  const mine = { secret: SECRET, sessionId };
  await b.call(builder.recordTurn, { secret: SECRET, sessionId, sha: sha("a"), message: "Built", files: [] });
  // The same rule as the page: a README first.
  await expect(b.call(manage.savePlaybook, { ...mine, title: "Shelved", about: "A thing", visibility: "organization" })).rejects.toThrow(/README/);
  await b.call(builder.recordTurn, { secret: SECRET, sessionId, sha: sha("b"), message: "Readme", files: [], readme: README });
  await b.call(manage.savePlaybook, { ...mine, title: "Shelved", about: "A thing", visibility: "organization" });
  const playbook = b.rows("microAppPlaybooks").find((p) => p.sourceAppId === appId);
  expect(playbook).toMatchObject({ title: "Shelved", published: true, visibility: "organization", createdBy: "users:owner", headCommit: sha("b") });
  expect((await b.call(manage.status, mine)).playbook).toMatchObject({ title: "Shelved", inLibrary: true, behind: false });
  expect(await b.call(manage.removePlaybook, mine)).toEqual({ removed: true });
  expect(b.rows("microAppPlaybooks").find((p) => p.sourceAppId === appId).published).toBe(false);

  // The cover's page: a path of the app, nothing else.
  expect(await b.call(manage.setCoverPath, { ...mine, path: "/careers" })).toEqual({ path: "/careers" });
  expect(appRow(appId).coverPath).toBe("/careers");
  expect((await b.call(builder.forAgent, mine)).coverPath).toBe("/careers");
  await b.call(manage.setCoverPath, { ...mine, path: "/" });
  expect(appRow(appId).coverPath).toBeUndefined();
  for (const path of ["//evil.example/x", "https://evil.example", "careers", "/a?b=1"]) {
    await expect(b.call(manage.setCoverPath, { ...mine, path })).rejects.toThrow(/path of the app/);
  }
});

test("the builder acts only with the server's secret, and only while its person may still manage the app", async () => {
  const { appId, sessionId } = await provisioned("Guarded");
  await b.call(builder.recordTurn, { secret: SECRET, sessionId, sha: sha("a"), message: "Built", files: [] });
  await expect(b.call(manage.publish, { secret: "wrong", sessionId })).rejects.toThrow();
  // The person left the organization: the builder can no longer do it for them.
  b.rows("memberships").find((m) => m.userId === "users:owner").status = "removed";
  for (const call of [
    () => b.call(manage.publish, { secret: SECRET, sessionId }),
    () => b.call(manage.status, { secret: SECRET, sessionId }),
    () => b.call(manage.setVisibility, { secret: SECRET, sessionId, visibility: "private" }),
    () => b.call(manage.setCoverPath, { secret: SECRET, sessionId, path: "/x" }),
    () => b.call(manage.savePlaybook, { secret: SECRET, sessionId, title: "T", about: "About", visibility: "organization" }),
  ]) {
    await expect(call()).rejects.toThrow(/can no longer manage this app/);
  }
  expect(b.rows("microAppReleases").filter((r) => r.appId === appId)).toEqual([]);
});

// ---------------------------------------------------------------------------
// Who sent each message to an app's builder (apps.recordSender, apps.messageSenders)

test("the builder's chat knows who sent each message; only the app's managers record or read them", async () => {
  const { sessionId } = await provisioned("Shared");
  const teammate = await b.ctx.db.insert("users", { clerkId: "c-teammate", email: "tess@team.test", firstName: "Tess", lastName: "Mate" });
  await b.ctx.db.insert("memberships", { orgId: "organizations:team", userId: teammate, role: "admin", status: "active" });
  await b.call(apps.recordSender, { sessionId, submissionId: "sub_1" }, "c-owner");
  await b.call(apps.recordSender, { sessionId, submissionId: "sub_2" }, "c-teammate");
  // Recorded once: a retried admission does not change who sent it.
  await b.call(apps.recordSender, { sessionId, submissionId: "sub_2" }, "c-owner");
  const read = await b.call(apps.messageSenders, { sessionId }, "c-teammate");
  expect(read.bySubmission).toEqual({ sub_1: { name: "Olive" }, sub_2: { name: "Tess Mate" } });
  // Who started it, for messages from before senders were kept.
  expect(read.creator).toEqual({ name: "Olive" });
  // Someone who cannot manage the app neither records nor reads.
  await b.ctx.db.insert("users", { clerkId: "c-out", email: "x@else.test", firstName: "X" });
  await expect(b.call(apps.recordSender, { sessionId, submissionId: "sub_3" }, "c-out")).rejects.toThrow(/Not authorized/);
  expect(await b.call(apps.messageSenders, { sessionId }, "c-out")).toBeNull();
  expect(b.rows("microAppMessageSenders")).toHaveLength(2);
});
