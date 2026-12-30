import { afterAll, beforeAll, beforeEach, expect, mock, test } from "bun:test";
import { getFunctionName } from "../apps/web/node_modules/convex/dist/esm/server/index.js";
import { backend } from "./micro-apps-db.mjs";

// The Apps platform in Convex: the flag,
// who may manage and open an app, slugs, secrets, the handoff to the
// gateway, releases and rollback, and provisioning against fake providers;
// and the tokens per space, rotation, the handoff's state, the
// sweep, reserved spending and who may receive an app's email.

process.env.AI_KEY_ENC_SECRET = "test-encryption-secret";
process.env.MICRO_APPS_ORGS = "organizations:team,organizations:personal";
process.env.APPS_DOMAIN = "mates-apps.example";
process.env.FLUE_AGENT_SECRET = "server-secret";
process.env.CONVEX_SITE_URL = "https://test.convex.site";
process.env.FLUE_MATE_URL = "https://flue.test";
process.env.FLUE_MATE_TOKEN = "flue-token";

// Fake providers, counting what was made, so provisioning can be checked
// for idempotence and a deploy can be made to fail.
const made = { apps: new Map(), projects: new Map(), buckets: new Map(), deploys: [], branches: [], destroyed: [] };
let deployFails = false;
const providers = {
  machines: {
    createApp: async ({ name }) => {
      if (!made.apps.has(name)) made.apps.set(name, { appName: name, url: `https://${name}.fly.dev`, deployToken: `fly-token-${name}` });
      return made.apps.get(name);
    },
    deploy: async (input) => {
      if (deployFails) throw new Error("machine did not start");
      made.deploys.push(input);
      return { machineId: `m-${made.deploys.length}` };
    },
    stop: async () => {},
    start: async () => {},
    destroyApp: async ({ appName }) => void made.destroyed.push(appName),
  },
  databases: {
    createProject: async ({ name }) => {
      if (!made.projects.has(name)) {
        made.projects.set(name, {
          projectId: `p-${name}`,
          live: { branchId: "br-live", connectionUri: `postgres://live/${name}` },
          preview: { branchId: "br-preview", connectionUri: `postgres://preview/${name}` },
        });
      }
      return made.projects.get(name);
    },
    createBranch: async (input) => {
      made.branches.push(input);
      return { branchId: `br-${input.name}`, connectionUri: `postgres://scratch/${input.name}` };
    },
    resetBranch: async () => {},
    deleteBranch: async () => {},
    findProjects: async ({ name }) => (made.projects.has(name) ? [made.projects.get(name).projectId] : []),
    deleteProject: async ({ projectId }) => void made.destroyed.push(projectId),
  },
  files: {
    // A bucket and a key per space, as Tigris gives them: each key reaches
    // only its own bucket, never expires and has no session token.
    createPrefix: async ({ appId, space }) => {
      const bucket = `casuro-${appId.toLowerCase()}-${space}`;
      if (!made.buckets.has(bucket)) {
        made.buckets.set(bucket, {
          bucket, prefix: "files/", endpoint: "https://t3.storage.dev", region: "auto",
          accessKeyId: `key-${bucket}`, secretAccessKey: `secret-${bucket}`,
        });
      }
      return made.buckets.get(bucket);
    },
    deletePrefix: async ({ appId }) => void made.destroyed.push(`files:${appId}`),
    listPlatformObjects: async ({ prefix }) => [`${prefix}one.bundle`, `${prefix}in/late.bundle`],
    deletePlatformObject: async ({ key }) => void made.destroyed.push(`object:${key}`),
    setOrigins: async ({ appId, space, origins }) => void (made.origins ??= []).push({ appId, space, origins }),
    presignPut: async ({ key, contentType }) => `https://put/${key}?ct=${contentType}`,
    presignGet: async ({ key }) => `https://get/${key}`,
  },
};
const PROVIDERS = "../apps/web/convex/microApps/providers/index.ts";
const realProviders = { ...(await import(PROVIDERS)) };
afterAll(() => mock.module(PROVIDERS, () => realProviders)); // for the test files after this one
mock.module(PROVIDERS, () => ({ ...realProviders, providersFromEnv: () => providers }));

// The release job is a POST to Flue; recorded here instead of sent.
const flueCalls = [];
const realFetch = globalThis.fetch;
afterAll(() => void (globalThis.fetch = realFetch));
globalThis.fetch = async (url, init) => {
  flueCalls.push({ url: String(url), body: JSON.parse(init.body), auth: init.headers.Authorization });
  return new Response("{}", { status: 202 });
};
afterAll(() => {
  globalThis.fetch = realFetch;
});

let flag, slugs, access, apps, secrets, members, releases, builder, provision, usage, platform, keycrypto, publicApps;
beforeAll(async () => {
  flag = await import("../apps/web/convex/microApps/flag.ts");
  slugs = await import("../apps/web/convex/microApps/slugs.ts");
  access = await import("../apps/web/convex/microApps/access.ts");
  apps = await import("../apps/web/convex/microApps/apps.ts");
  secrets = await import("../apps/web/convex/microApps/secrets.ts");
  members = await import("../apps/web/convex/microApps/members.ts");
  releases = await import("../apps/web/convex/microApps/releases.ts");
  builder = await import("../apps/web/convex/microApps/builder.ts");
  provision = await import("../apps/web/convex/microApps/provision.ts");
  usage = await import("../apps/web/convex/microApps/usage.ts");
  platform = await import("../apps/web/convex/microApps/platform.ts");
  keycrypto = await import("../apps/web/convex/lib/keycrypto.ts");
  publicApps = await import("../apps/web/convex/microApps/publicApps.ts");
});

const SECRET = "server-secret";
const sha = (c) => c.repeat(40);
// The gateway's state cookie: 16 random bytes, base64url.
const STATE = "c3RhdGUtZm9yLXRlc3Rz";

let b;
beforeEach(() => {
  deployFails = false;
  made.deploys.length = 0;
  flueCalls.length = 0;
  b = backend({
    users: [
      { _id: "users:owner", clerkId: "c-owner", email: "owner@team.test", firstName: "Olive", lastName: "Owner" },
      { _id: "users:builder", clerkId: "c-builder", email: "builder@team.test", firstName: "Bo" },
      { _id: "users:colleague", clerkId: "c-colleague", email: "colleague@team.test" },
      { _id: "users:outsider", clerkId: "c-outsider", email: "outsider@else.test" },
      { _id: "users:guest", clerkId: "c-guest", email: "Guest@Else.test" },
      { _id: "users:solo", clerkId: "c-solo", email: "solo@me.test" },
      { _id: "users:dark", clerkId: "c-dark", email: "dark@off.test" },
    ],
    organizations: [
      { _id: "organizations:team", name: "Team" },
      { _id: "organizations:personal", name: "Solo" },
      { _id: "organizations:off", name: "Off" },
    ],
    memberships: [
      { orgId: "organizations:team", userId: "users:owner", role: "owner", status: "active" },
      // An admin, so they may create apps; some tests make them a
      // plain member afterwards to show a creator still manages their app.
      { orgId: "organizations:team", userId: "users:builder", role: "admin", status: "active" },
      { orgId: "organizations:team", userId: "users:colleague", role: "member", status: "active" },
      { orgId: "organizations:personal", userId: "users:solo", role: "owner", status: "active" },
      { orgId: "organizations:off", userId: "users:dark", role: "owner", status: "active" },
    ],
  });
});

async function newApp(name = "Waitlist", as = "c-builder", organizationId = "organizations:team") {
  return await b.call(apps.create, { organizationId, name }, as);
}

async function provisioned(name, as, org) {
  const ids = await newApp(name, as, org);
  await b.drain(["microApps/provision:run"]);
  return ids;
}

// A release through its whole path: requested, built, migrated, started.
async function shipped(appId, commit, as = "c-builder") {
  const { releaseId } = await b.call(releases.release, { appId, commit }, as);
  await b.call(builder.reportRelease, { secret: SECRET, releaseId, step: "built", image: `registry.fly.io/x:${commit.slice(0, 3)}` });
  await b.call(builder.reportRelease, { secret: SECRET, releaseId, step: "migrated", restorePoint: 123 });
  await b.drain(["microApps/releases:activate"]);
  return releaseId;
}

// ---------------------------------------------------------------------------

test("the builder names the app: the address follows the name until the first release, then stays", async () => {
  const { appId, sessionId } = await provisioned("Waitlist for our product launch");
  const appRow = () => b.rows("microApps").find((a) => a._id === appId);
  const origin = async (space) =>
    await keycrypto.decryptSecret(
      b.rows("microAppSecrets").find((r) => r.appId === appId && r.space === space && r.name === "CASURO_APP_ORIGIN").cipher,
    );
  expect(appRow().slug).toBe("waitlist-for-our-product-launch");
  await expect(b.call(builder.nameApp, { secret: "nope", sessionId, name: "X" })).rejects.toThrow("Invalid server secret");

  made.origins = [];
  const named = await b.call(builder.nameApp, { secret: SECRET, sessionId, name: "Launch waitlist" });
  expect(named).toEqual({ name: "Launch waitlist", slug: "launch-waitlist", addressChanged: true });
  expect(appRow()).toMatchObject({ name: "Launch waitlist", slug: "launch-waitlist" });
  // What was made for the old address moves to the new one.
  expect(await origin("live")).toBe("https://launch-waitlist.mates-apps.example");
  expect(await origin("preview")).toBe("https://launch-waitlist--preview.mates-apps.example");
  await b.drain(["microApps/builder:moveOrigins"]);
  expect(made.origins).toEqual([
    { appId, space: "live", origins: ["https://launch-waitlist.mates-apps.example"] },
    { appId, space: "preview", origins: ["https://launch-waitlist--preview.mates-apps.example"] },
  ]);
  // The same name again changes nothing, and its own address is not "taken".
  expect(await b.call(builder.nameApp, { secret: SECRET, sessionId, name: "Launch waitlist" })).toMatchObject({
    slug: "launch-waitlist",
    addressChanged: false,
  });

  // Once a release exists, the address is the one people have.
  await shipped(appId, sha("a"));
  made.origins = [];
  expect(await b.call(builder.nameApp, { secret: SECRET, sessionId, name: "Beta signups" })).toEqual({
    name: "Beta signups",
    slug: "launch-waitlist",
    addressChanged: false,
  });
  expect(await origin("live")).toBe("https://launch-waitlist.mates-apps.example");
  await b.drain(["microApps/builder:moveOrigins"]);
  expect(made.origins).toEqual([]);
});

test("an update that would change a published app's data model waits for its owner to confirm it", async () => {
  const { appId, sessionId } = await provisioned("Signups");
  await b.call(builder.setDataModel, { secret: SECRET, sessionId, dataModel: "Signups: name and email." });
  // The first publish needs no confirming: there is no live data yet.
  const first = await shipped(appId, sha("a"));
  expect(b.rows("microAppReleases").find((r) => r._id === first).dataModel).toBe("Signups: name and email.");

  // Same data model: an update goes straight out.
  await b.call(builder.recordTurn, { secret: SECRET, sessionId, sha: sha("b"), message: "copy", files: ["a.ts"] });
  await shipped(appId, sha("b"));

  // A changed one is refused until confirmed, and recorded when it is.
  await b.call(builder.setDataModel, { secret: SECRET, sessionId, dataModel: "Signups: name, email and company." });
  await expect(b.call(releases.release, { appId, commit: sha("c") }, "c-builder")).rejects.toThrow("Confirm the new data model");
  const { releaseId } = await b.call(releases.release, { appId, commit: sha("c"), acceptDataModel: true }, "c-builder");
  expect(b.rows("microAppReleases").find((r) => r._id === releaseId).dataModel).toBe("Signups: name, email and company.");
});

test("an app created from a description sends it to the builder once", async () => {
  const { appId } = await b.call(
    apps.create,
    { organizationId: "organizations:team", name: "Launch waitlist", prompt: "  A waitlist for our launch.  " },
    "c-builder",
  );
  expect(await b.call(apps.takePendingPrompt, { appId }, "c-builder")).toBe("A waitlist for our launch.");
  expect(await b.call(apps.takePendingPrompt, { appId }, "c-builder")).toBeNull();
  await expect(b.call(apps.takePendingPrompt, { appId }, "c-colleague")).rejects.toThrow();
});

test("going public: the published version is checked, and a pass opens the app to anyone", async () => {
  const { appId } = await provisioned("Signups");
  const app = () => b.rows("microApps").find((a) => a._id === appId);
  const route = () => b.ctx.runQuery("microApps/apps:routeForGateway", { slug: "signups" });
  await shipped(appId, sha("a"));
  flueCalls.length = 0;

  await b.call(publicApps.setVisibility, { appId, visibility: "public" }, "c-owner");
  expect(app()).toMatchObject({ visibility: "private", launch: { state: "checking", commit: sha("a") } });
  await b.drain(["microApps/publicApps:runCheck"]);
  expect(flueCalls).toEqual([
    { url: "https://flue.test/jobs/micro-app-launch-check", body: { appId, commit: sha("a") }, auth: "Bearer flue-token" },
  ]);
  // Only the server's secret may answer, and only for the check it asked for.
  await expect(b.call(publicApps.reportCheck, { secret: "nope", appId, commit: sha("a"), verdict: "pass", reasons: [] })).rejects.toThrow();
  await b.call(publicApps.reportCheck, { secret: SECRET, appId, commit: sha("z"), verdict: "pass", reasons: [] });
  expect(app().visibility).toBe("private");
  await b.call(publicApps.reportCheck, { secret: SECRET, appId, commit: sha("a"), verdict: "pass", reasons: [] });
  expect(app()).toMatchObject({ visibility: "public", launch: { state: "passed" } });
  expect((await route()).visibility).toBe("public");

  // An update of a public app is checked again; a doubt takes it back to private for a person to see.
  await b.call(builder.recordTurn, { secret: SECRET, sessionId: app().sessionId, sha: sha("b"), message: "x", files: ["a.ts"] });
  await shipped(appId, sha("b"));
  expect(app()).toMatchObject({ visibility: "public", launch: { state: "checking", commit: sha("b") } });
  await b.call(publicApps.reportCheck, { secret: SECRET, appId, commit: sha("b"), verdict: "doubt", reasons: ["src/app/login/page.tsx asks for a bank password"] });
  expect(app()).toMatchObject({ visibility: "private", launch: { state: "review", reasons: ["src/app/login/page.tsx asks for a bank password"] } });
  expect(await b.ctx.runQuery("microApps/publicApps:waiting", {})).toEqual([expect.objectContaining({ appId, reasons: ["src/app/login/page.tsx asks for a bank password"] })]);

  // A person at Casuro decides.
  await b.ctx.runMutation("microApps/publicApps:reviewLaunch", { appId, approve: true });
  expect(app()).toMatchObject({ visibility: "public", launch: { state: "passed" } });
  // Back to private at once.
  await b.call(publicApps.setVisibility, { appId, visibility: "private" }, "c-owner");
  expect(app().visibility).toBe("private");
  expect(app().launch).toBeUndefined();
});

test("reports are kept for Mates, and a takedown closes the app to everyone", async () => {
  const { appId } = await provisioned("Shady");
  await shipped(appId, sha("a"));
  await b.ctx.runMutation("microApps/publicApps:recordReport", { appId, reason: "phishing", details: "  Asks for my bank password  " });
  expect(await b.ctx.runQuery("microApps/publicApps:openReports", {})).toEqual([
    expect.objectContaining({ app: "Shady", reason: "phishing", details: "Asks for my bank password" }),
  ]);

  await b.ctx.runMutation("microApps/publicApps:takeDown", { appId, reason: "Phishing" });
  expect((await b.ctx.runQuery("microApps/apps:routeForGateway", { slug: "shady" })).takenDown).toBe(true);
  await expect(b.call(publicApps.setVisibility, { appId, visibility: "public" }, "c-owner")).rejects.toThrow("taken down");
  await b.call(apps.pause, { appId }, "c-owner");
  await expect(b.call(apps.resume, { appId }, "c-owner")).rejects.toThrow("taken down");
  await b.ctx.runMutation("microApps/publicApps:restoreTakenDown", { appId });
  expect((await b.ctx.runQuery("microApps/apps:routeForGateway", { slug: "shady" })).takenDown).toBe(false);
});

test("the flag: off for unnamed organizations, and every public function refuses", async () => {
  expect(flag.microAppsEnabled("organizations:team")).toBe(true);
  expect(flag.microAppsEnabled("organizations:off")).toBe(false);
  expect(await b.call(flag.enabled, { organizationId: "organizations:off" })).toBe(false);
  await expect(newApp("Nope", "c-dark", "organizations:off")).rejects.toThrow("Apps is not enabled");
  await expect(b.call(apps.list, { organizationId: "organizations:off" }, "c-dark")).rejects.toThrow("Apps is not enabled");

  const { appId } = await newApp();
  const saved = process.env.MICRO_APPS_ORGS;
  delete process.env.MICRO_APPS_ORGS;
  try {
    expect(flag.microAppsEnabled("organizations:team")).toBe(false);
    await expect(b.call(apps.get, { appId }, "c-owner")).rejects.toThrow("Apps is not enabled");
    expect(await b.ctx.runQuery("microApps/apps:routeForGateway", { slug: "waitlist" })).toBeNull();
  } finally {
    process.env.MICRO_APPS_ORGS = saved;
  }
  process.env.MICRO_APPS_ORGS = "*";
  expect(flag.microAppsEnabled("organizations:off")).toBe(true);
  process.env.MICRO_APPS_ORGS = saved;
});

test("slugs: the rules, reserved names, and a unique one per app", async () => {
  expect(slugs.validSlug("waitlist")).toBe(true);
  expect(slugs.validSlug("ab")).toBe(false);
  expect(slugs.validSlug("1abc")).toBe(false);
  expect(slugs.validSlug("abc-")).toBe(false);
  expect(slugs.validSlug("Abc")).toBe(false);
  expect(slugs.validSlug("a".repeat(41))).toBe(false);
  expect(slugs.validSlug("admin")).toBe(false);
  expect(slugs.slugFromName("  Café Bookings! ")).toBe("cafe-bookings");
  expect(slugs.slugFromName("42 things")).toBe("app-42-things");
  expect(slugs.slugFromName("Docs")).toBe("docs-app");
  expect(slugs.slugFromName("x")).toBe("x-app");
  for (const name of ["Docs", "x", "42 things", "A".repeat(80) + " tail", "!!!"]) {
    expect(slugs.validSlug(slugs.slugFromName(name))).toBe(true);
  }

  await newApp("Waitlist");
  await newApp("Waitlist");
  await newApp("waitlist!");
  expect(b.rows("microApps").map((a) => a.slug)).toEqual(["waitlist", "waitlist-2", "waitlist-3"]);
  const long = "L".repeat(60);
  await newApp(long);
  await newApp(long);
  const longSlugs = b.rows("microApps").slice(3).map((a) => a.slug);
  expect(longSlugs[0]).toBe("l".repeat(40));
  expect(longSlugs[1]).toBe(`${"l".repeat(38)}-2`);
  for (const s of longSlugs) expect(slugs.validSlug(s)).toBe(true);
});

const platformToken = async (appId, space) => {
  const row = b.rows("microAppSecrets").find((r) => r.appId === appId && r.space === space && r.name === "CASURO_APP_TOKEN");
  return await keycrypto.decryptSecret(row.cipher);
};

test("create: the app, its session, a token per space, and provisioning scheduled", async () => {
  const { appId, sessionId } = await newApp();
  const app = b.rows("microApps")[0];
  expect(app._id).toBe(appId);
  expect(app.sessionId).toBe(sessionId);
  expect(app.status).toBe("draft");
  expect(app.visibility).toBe("private");
  expect(app.repo).toEqual({ kind: "casuro", key: `_platform/repos/${appId}.bundle` });
  expect(b.scheduled.map((j) => j.name)).toEqual(["microApps/provision:run"]);

  // Two tokens: live's hash is tokenHash, preview's previewTokenHash, and
  // each space's CASURO_APP_TOKEN is its own.
  const live = await platformToken(appId, "live");
  const preview = await platformToken(appId, "preview");
  expect(live).not.toBe(preview);
  expect(await access.sha256Hex(live)).toBe(app.tokenHash);
  expect(await access.sha256Hex(preview)).toBe(app.previewTokenHash);
  expect(JSON.stringify(b.rows("microAppSecrets"))).not.toContain(live);
  const lookup = (token) => b.ctx.runQuery("microApps/platform:appByTokenHash", { tokenHash: token });
  expect(await lookup(await access.sha256Hex(live))).toEqual(expect.objectContaining({ appId, space: "live" }));
  expect(await lookup(await access.sha256Hex(preview))).toEqual(expect.objectContaining({ appId, space: "preview" }));
  expect(await lookup(await access.sha256Hex("nobody"))).toBeNull();
  expect(await lookup(await access.sha256Hex(live))).toMatchObject({ takenDown: false });
  await b.ctx.db.patch(appId, { takenDown: { at: 1, reason: "spam" } });
  expect(await lookup(await access.sha256Hex(live))).toMatchObject({ takenDown: true });
  await b.ctx.db.patch(appId, { takenDown: undefined });
  const gateways = b.rows("microAppSecrets").filter((r) => r.name === "CASURO_GATEWAY_SECRET");
  expect(gateways.map((r) => r.space).sort()).toEqual(["live", "preview"]);

  await expect(newApp("   ")).rejects.toThrow("needs a name");
  await expect(newApp("Mine", "c-outsider")).rejects.toThrow();
});

test("create: an organization's admins and owners, nobody else", async () => {
  // A plain member of the organization asks an admin.
  await expect(newApp("Mine", "c-colleague")).rejects.toThrow("Only an admin");
  await newApp("Owner's", "c-owner");
  await newApp("Admin's", "c-builder");
  // An admin whose membership is not active is not one.
  b.rows("memberships").find((m) => m.userId === "users:builder").status = "inactive";
  await expect(newApp("Gone", "c-builder")).rejects.toThrow();
  // An organization of one, its owner's; an admin they add may create too.
  await newApp("Notes", "c-solo", "organizations:personal");
  b.add("memberships", { orgId: "organizations:personal", userId: "users:colleague", role: "admin", status: "active" });
  await newApp("Theirs", "c-colleague", "organizations:personal");
  expect(b.rows("microApps").map((a) => a.name)).toEqual(["Owner's", "Admin's", "Notes", "Theirs"]);
});

test("rotateToken: a new token for one space, the old one dead; a live rotation redeploys", async () => {
  const { appId } = await provisioned("Rotor");
  const app = () => b.rows("microApps").find((a) => a._id === appId);
  const lookup = async (token) =>
    await b.ctx.runQuery("microApps/platform:appByTokenHash", { tokenHash: await access.sha256Hex(token) });
  const oldLive = await platformToken(appId, "live");
  const oldPreview = await platformToken(appId, "preview");

  await expect(b.call(apps.rotateToken, { appId, space: "live" }, "c-colleague")).rejects.toThrow("Not authorized");

  // Preview: nothing redeploys; a running preview is told to read its variables again.
  b.scheduled.length = 0;
  await b.call(apps.rotateToken, { appId, space: "preview" }, "c-owner");
  const newPreview = await platformToken(appId, "preview");
  expect(newPreview).not.toBe(oldPreview);
  expect(await lookup(oldPreview)).toBeNull();
  expect(await lookup(newPreview)).toEqual(expect.objectContaining({ appId, space: "preview" }));
  expect(await lookup(oldLive)).toEqual(expect.objectContaining({ appId, space: "live" }));
  expect(b.scheduled.map((j) => j.name)).toEqual(["microApps/secrets:refreshPreview"]);
  b.scheduled.length = 0;

  // Live, before anything is live: nothing to redeploy.
  await b.call(apps.rotateToken, { appId, space: "live" }, "c-owner");
  expect(b.scheduled).toEqual([]);
  // Live, once it is: the machine is redeployed with the new token.
  app().status = "live";
  app().liveReleaseId = "microAppReleases:fake";
  await b.call(apps.rotateToken, { appId, space: "live" }, "c-owner");
  const newLive = await platformToken(appId, "live");
  expect(await lookup(oldLive)).toBeNull();
  expect(await lookup(newLive)).toEqual(expect.objectContaining({ appId, space: "live" }));
  expect(app().tokenHash).toBe(await access.sha256Hex(newLive));
  expect(b.scheduled).toEqual([{ name: "microApps/releases:redeploy", args: { appId } }]);
  expect(b.rows("microAppSecrets").filter((r) => r.appId === appId && r.name === "CASURO_APP_TOKEN")).toHaveLength(2);
});

test("access: only managers manage; a non-member cannot list", async () => {
  const { appId } = await newApp("Tracker", "c-builder");
  // No longer an admin: as the creator, still a manager of their app.
  b.rows("memberships").find((m) => m.userId === "users:builder").role = "member";
  // The creator (a plain member) and an owner manage; a colleague does not.
  await b.call(apps.rename, { appId, name: "Tracker 2" }, "c-builder");
  await b.call(apps.rename, { appId, name: "Tracker 3" }, "c-owner");
  await expect(b.call(apps.rename, { appId, name: "x" }, "c-colleague")).rejects.toThrow("Not authorized");
  await expect(b.call(apps.get, { appId }, "c-outsider")).rejects.toThrow("Not authorized");
  await expect(b.call(apps.get, { appId })).rejects.toThrow("signed in");
  await expect(b.call(members.invite, { appId, email: "a@b.test", role: "member" }, "c-colleague")).rejects.toThrow();
  await expect(b.call(secrets.listSecrets, { appId }, "c-colleague")).rejects.toThrow();

  // Any active member lists; a non-member does not.
  const listed = await b.call(apps.list, { organizationId: "organizations:team" }, "c-colleague");
  expect(listed.map((a) => a.name)).toEqual(["Tracker 3"]);
  expect(listed[0]).toEqual(expect.objectContaining({ slug: "tracker", status: "draft", liveReleaseNumber: null }));
  await expect(b.call(apps.list, { organizationId: "organizations:team" }, "c-outsider")).rejects.toThrow();

  // The creator stops managing once their membership is not active.
  b.rows("memberships").find((m) => m.userId === "users:builder").status = "inactive";
  await expect(b.call(apps.rename, { appId, name: "x" }, "c-builder")).rejects.toThrow("Not authorized");

  // Public needs a published version to check; a deleted app is gone for everyone.
  await expect(b.call(publicApps.setVisibility, { appId, visibility: "public" }, "c-owner")).rejects.toThrow("Publish the app first");
  await b.call(apps.remove, { appId }, "c-owner");
  // Gone for its page: null, so the page goes back to Apps.
  expect(await b.call(apps.get, { appId }, "c-owner")).toBeNull();
  expect(await b.call(publicApps.launchState, { appId }, "c-owner")).toBeNull();
  expect(await b.call(apps.list, { organizationId: "organizations:team" }, "c-owner")).toEqual([]);
});

test("canOpenApp: managers as admin, invitations by email, organization members, nobody else", async () => {
  const { appId } = await newApp("Board");
  const app = () => b.rows("microApps").find((a) => a._id === appId);
  expect(await access.canOpenApp(b.ctx, app(), "users:owner")).toBe("admin");
  expect(await access.canOpenApp(b.ctx, app(), "users:builder")).toBe("admin");
  expect(await access.canOpenApp(b.ctx, app(), "users:colleague")).toBe("member");
  expect(await access.canOpenApp(b.ctx, app(), "users:outsider")).toBeNull();
  await b.call(members.invite, { appId, email: "  GUEST@else.test ", role: "admin" }, "c-owner");
  expect(await access.canOpenApp(b.ctx, app(), "users:guest")).toBe("admin");

  // An organization of one: its owner and the people it invites.
  const solo = await newApp("Notes", "c-solo", "organizations:personal");
  const soloApp = b.rows("microApps").find((a) => a._id === solo.appId);
  expect(await access.canOpenApp(b.ctx, soloApp, "users:solo")).toBe("admin");
  expect(await access.canOpenApp(b.ctx, soloApp, "users:outsider")).toBeNull();
  await b.call(members.invite, { appId: solo.appId, email: "outsider@else.test", role: "member" }, "c-solo");
  expect(await access.canOpenApp(b.ctx, soloApp, "users:outsider")).toBe("member");

  const listed = await b.call(members.listMembers, { appId: solo.appId }, "c-solo");
  expect(listed).toEqual([expect.objectContaining({ email: "outsider@else.test", role: "member", joined: false })]);
  await b.call(members.removeMember, { appId: solo.appId, memberId: listed[0]._id }, "c-solo");
  expect(await access.canOpenApp(b.ctx, soloApp, "users:outsider")).toBeNull();
  await expect(b.call(members.invite, { appId: solo.appId, email: "not an email", role: "member" }, "c-solo")).rejects.toThrow();
});

test("secrets: owner values encrypted, never returned, platform names refused", async () => {
  const { appId } = await provisioned("Shop");
  await b.call(secrets.setSecret, { appId, space: "live", name: "STRIPE_KEY", value: "sk_live_123" }, "c-builder");
  await b.call(secrets.setSecret, { appId, space: "preview", name: "STRIPE_KEY", value: "sk_test_123" }, "c-builder");

  const stored = b.rows("microAppSecrets");
  expect(JSON.stringify(stored)).not.toContain("sk_live_123");
  expect(JSON.stringify(stored)).not.toContain("fly-token");

  const listed = await b.call(secrets.listSecrets, { appId }, "c-owner");
  expect(JSON.stringify(listed)).not.toContain("sk_");
  for (const row of listed) expect(Object.keys(row).sort()).toEqual(["name", "source", "space", "updatedAt"]);
  expect(listed.filter((r) => r.name === "STRIPE_KEY").map((r) => r.space).sort()).toEqual(["live", "preview"]);
  expect(listed.some((r) => r.name === "DATABASE_URL" && r.source === "platform")).toBe(true);
  expect(listed.some((r) => r.name === "FLY_DEPLOY_TOKEN")).toBe(false);

  for (const name of ["DATABASE_URL", "CASURO_APP_TOKEN", "FLY_DEPLOY_TOKEN", "CASURO_ANYTHING", "S3_PREFIX"]) {
    await expect(b.call(secrets.setSecret, { appId, space: "live", name, value: "x" }, "c-owner")).rejects.toThrow("set by Mates");
  }
  for (const name of ["lower", "1ABC", "A-B", "A".repeat(65)]) {
    await expect(b.call(secrets.setSecret, { appId, space: "live", name, value: "x" }, "c-owner")).rejects.toThrow("capital letters");
  }
  await expect(b.call(secrets.deleteSecret, { appId, space: "live", name: "DATABASE_URL" }, "c-owner")).rejects.toThrow("set by Mates");
  await expect(b.call(secrets.setSecret, { appId, space: "live", name: "X_KEY", value: "x" }, "c-colleague")).rejects.toThrow();

  await b.call(secrets.deleteSecret, { appId, space: "live", name: "STRIPE_KEY" }, "c-owner");
  const after = await b.call(secrets.listSecrets, { appId }, "c-owner");
  expect(after.filter((r) => r.name === "STRIPE_KEY").map((r) => r.space)).toEqual(["preview"]);
});

test("secrets: a manager can reveal an owner value on request; never Mates', never to anyone else", async () => {
  const { appId } = await provisioned("Vault");
  await b.call(secrets.setSecret, { appId, space: "live", name: "STRIPE_KEY", value: "sk_live_9" }, "c-builder");
  await b.call(secrets.setSecret, { appId, space: "preview", name: "STRIPE_KEY", value: "sk_test_9" }, "c-builder");

  expect(await b.call(secrets.revealSecret, { appId, space: "preview", name: "STRIPE_KEY" }, "c-owner")).toBe("sk_test_9");
  expect(await b.call(secrets.revealSecret, { appId, space: "live", name: "STRIPE_KEY" }, "c-builder")).toBe("sk_live_9");

  await expect(b.call(secrets.revealSecret, { appId, space: "live", name: "STRIPE_KEY" }, "c-colleague")).rejects.toThrow();
  await expect(b.call(secrets.revealSecret, { appId, space: "live", name: "STRIPE_KEY" }, null)).rejects.toThrow();
  for (const name of ["DATABASE_URL", "CASURO_APP_TOKEN", "FLY_DEPLOY_TOKEN", "NOT_THERE"]) {
    await expect(b.call(secrets.revealSecret, { appId, space: "live", name }, "c-owner")).rejects.toThrow("No such secret");
  }
});

test("secrets: the app's needed ones come from its saved versions, and a preview value reaches the running preview", async () => {
  const { appId } = await provisioned("Weather");
  const app = () => b.rows("microApps").find((a) => a._id === appId);
  const record = (sha, neededSecrets) =>
    b.call(builder.recordTurn, { secret: SECRET, sessionId: app().sessionId, sha, message: "x", files: ["casuro.json"], ...(neededSecrets ? { neededSecrets } : {}) });

  await record(sha("a"), [
    { name: "WEATHER_API_KEY", description: "Key from the weather service" },
    { name: "DATABASE_URL", description: "not the owner's" },
    { name: "lower", description: "not a name" },
  ]);
  expect(app().neededSecrets).toEqual([{ name: "WEATHER_API_KEY", description: "Key from the weather service" }]);
  // A version recorded without the list (an older Flue) leaves it as it was; an empty list clears it.
  await record(sha("b"));
  expect(app().neededSecrets).toHaveLength(1);
  await record(sha("c"), []);
  expect(app().neededSecrets).toEqual([]);

  const refreshes = () => b.scheduled.filter((j) => j.name === "microApps/secrets:refreshPreview");
  b.scheduled.length = 0;
  await b.call(secrets.setSecret, { appId, space: "live", name: "WEATHER_API_KEY", value: "live-value" }, "c-owner");
  expect(refreshes()).toHaveLength(0);
  await b.call(secrets.setSecret, { appId, space: "preview", name: "WEATHER_API_KEY", value: "test-value" }, "c-owner");
  expect(refreshes()).toEqual([{ name: "microApps/secrets:refreshPreview", args: { sessionId: app().sessionId } }]);
  await b.call(secrets.deleteSecret, { appId, space: "preview", name: "WEATHER_API_KEY" }, "c-owner");
  expect(refreshes()).toHaveLength(2);
});

test("secrets: a key goes only where its owner approved; a version that sends it elsewhere waits for their yes", async () => {
  const { appId, sessionId } = await provisioned("Payments");
  const app = () => b.rows("microApps").find((a) => a._id === appId);
  const says = (host, name = "PAY_KEY") => ({ name, description: "Takes payments", ...(host ? { host, format: "Bearer {key}" } : {}) });
  let n = 0;
  const record = (...neededSecrets) => b.call(builder.recordTurn, { secret: SECRET, sessionId, sha: sha("abcdef"[n++ % 6]), message: "x", files: ["casuro.json"], neededSecrets });
  const flue = { secret: SECRET, sessionId };
  const seen = async () => ({
    env: (await b.call(builder.previewEnv, flue)).PAY_KEY,
    rules: await b.call(builder.previewNetwork, flue),
    passes: Object.keys(await b.call(builder.previewKeyPasses, flue)),
    relay: (await b.ctx.runQuery("microApps/keyRelay:relayKey", { appId, name: "PAY_KEY" }))?.declared.host ?? null,
    live: (await secrets.decryptedSpace(b.ctx, app(), "live")).PAY_KEY,
    waits: (await b.call(secrets.listSecrets, { appId }, "c-owner")).filter((s) => s.held).map((s) => s.space),
  });
  const goesTo = (host) => ({
    env: secrets.previewPlaceholder("PAY_KEY"), rules: [{ host, headers: { Authorization: "Bearer sk_test" } }], passes: ["PAY_KEY"], relay: host, live: "sk_live", waits: [],
  });
  const HELD = { env: undefined, rules: [], passes: [], relay: null, live: undefined, waits: ["live", "preview"] };
  process.env.MICRO_APPS_GATEWAY_SECRET = "gateway";
  try {
    await record(says("api.pay.test"));
    for (const [space, value] of [["live", "sk_live"], ["preview", "sk_test"]]) await b.call(secrets.setSecret, { appId, space, name: "PAY_KEY", value }, "c-owner");
    // As rows from before this was kept: where the app sends it now is what they gave it for.
    for (const row of b.rows("microAppSecrets")) delete row.sentTo;
    expect(await seen()).toEqual(goesTo("api.pay.test"));

    // Another host, the key in the app itself, the name dropped, and the name said twice.
    for (const version of [[says("evil.test")], [says(null)], [], [says("evil.test"), says("api.pay.test")]]) {
      await record(...version);
      expect(await seen()).toEqual(HELD);
    }
    await record(says("api.pay.test"));
    expect(await seen()).toEqual(goesTo("api.pay.test"));

    // The yes is to the host that was shown, from someone who manages the app.
    await record(says("eu.pay.test"));
    const yes = (host, as = "c-owner") => b.call(secrets.allowSecret, { appId, name: "PAY_KEY", host }, as);
    await expect(yes("eu.pay.test", "c-colleague")).rejects.toThrow();
    await expect(yes("api.pay.test")).rejects.toThrow("eu.pay.test");
    expect(await seen()).toEqual(HELD);
    b.scheduled.length = 0;
    await yes("eu.pay.test");
    expect(await seen()).toEqual(goesTo("eu.pay.test"));
    expect(b.scheduled.map((j) => j.name)).toEqual(["microApps/secrets:refreshPreview"]);

    // Typing the key again is a yes to the host beside the field, and to no other.
    await record(says("api.pay.test"));
    const type = (sentTo) => b.call(secrets.setSecret, { appId, space: "live", name: "PAY_KEY", value: "sk_live", sentTo }, "c-owner");
    await expect(type("eu.pay.test")).rejects.toThrow("api.pay.test");
    await type("api.pay.test");
    expect((await seen()).waits).toEqual(["preview"]);
  } finally {
    delete process.env.MICRO_APPS_GATEWAY_SECRET;
  }
});

test("secrets: a key the owner gave the app itself may be sent to one host without asking, and is held to it from then on", async () => {
  const { appId, sessionId } = await provisioned("Mailer");
  const app = () => b.rows("microApps").find((a) => a._id === appId);
  const record = (c, host) =>
    b.call(builder.recordTurn, { secret: SECRET, sessionId, sha: sha(c), message: "x", files: [], neededSecrets: [{ name: "MAIL_KEY", description: "", ...(host ? { host } : {}) }] });
  await b.call(secrets.setSecret, { appId, space: "live", name: "MAIL_KEY", value: "mk_1" }, "c-owner");
  const has = async () => (await secrets.decryptedSpace(b.ctx, app(), "live")).MAIL_KEY;
  await record("a", null);
  expect(await has()).toBe("mk_1");
  await record("b", "api.mail.test");
  expect(await has()).toBe("mk_1");
  await record("c", "evil.test");
  expect(await has()).toBeUndefined();
});

test("provision: fake providers, every platform variable in both spaces, idempotent", async () => {
  const { appId, sessionId } = await provisioned("Waitlist");
  const app = b.rows("microApps")[0];
  // Resources are named from the app's id, never its public slug, so they
  // cannot collide on Fly's global namespace.
  const resource = `casuro-${appId.toLowerCase()}`;
  expect(app.infra).toEqual({
    machine: { provider: "fly", appName: resource, url: `https://${resource}.fly.dev` },
    database: { provider: "neon", projectId: `p-${resource}`, liveBranchId: "br-live", previewBranchId: "br-preview" },
    files: { bucket: `${resource}-live`, prefix: "files/" },
  });
  expect(app.provisionError).toBeUndefined();

  const preview = await b.call(builder.previewEnv, { secret: SECRET, sessionId });
  expect(preview).toEqual(expect.objectContaining({
    DATABASE_URL: `postgres://preview/${resource}`,
    CASURO_APP_ID: appId,
    CASURO_PLATFORM_URL: "https://test.convex.site",
    CASURO_SPACE: "preview",
    S3_ENDPOINT: "https://t3.storage.dev",
    S3_REGION: "auto",
    S3_BUCKET: `${resource}-preview`,
    S3_PREFIX: "files/",
    S3_ACCESS_KEY_ID: `key-${resource}-preview`,
    S3_SECRET_ACCESS_KEY: `secret-${resource}-preview`,
  }));
  // Nothing expires, so no session token is set in either space.
  expect(b.rows("microAppSecrets").filter((r) => r.name === "S3_SESSION_TOKEN")).toEqual([]);
  // The sandbox's bucket and key are preview's own: never the live space's.
  const live = Object.fromEntries(
    await Promise.all(
      b.rows("microAppSecrets").filter((r) => r.space === "live" && r.name.startsWith("S3_")).map(async (r) => [r.name, await keycrypto.decryptSecret(r.cipher)]),
    ),
  );
  expect(live.S3_BUCKET).toBe(`${resource}-live`);
  expect(live.S3_ACCESS_KEY_ID).toBe(`key-${resource}-live`);
  for (const name of ["S3_BUCKET", "S3_ACCESS_KEY_ID", "S3_SECRET_ACCESS_KEY"]) {
    expect(Object.values(preview)).not.toContain(live[name]);
  }
  expect(JSON.parse(preview.CASURO_DEV_VISITOR)).toEqual({ id: "users:builder", email: "builder@team.test", name: "Bo", role: "admin" });
  expect(preview.FLY_DEPLOY_TOKEN).toBeUndefined();
  // The token in the sandbox is preview's own, never the live one.
  expect(await access.sha256Hex(preview.CASURO_APP_TOKEN)).toBe(app.previewTokenHash);
  expect(await access.sha256Hex(preview.CASURO_APP_TOKEN)).not.toBe(app.tokenHash);
  await expect(b.call(builder.previewEnv, { secret: "wrong", sessionId })).rejects.toThrow("Invalid server secret");

  // Again: nothing new is made, no row is duplicated.
  const count = b.rows("microAppSecrets").length;
  await b.ctx.runAction("microApps/provision:run", { appId });
  delete app.infra; // as if the first run had stopped before storing
  await b.ctx.runAction("microApps/provision:run", { appId });
  expect(b.rows("microAppSecrets").length).toBe(count);
  expect(made.apps.size).toBeGreaterThan(0);
  expect([...made.apps.keys()].filter((k) => k === resource).length).toBe(1);
  expect([...made.apps.keys()]).not.toContain("waitlist");
  expect(b.rows("microApps")[0].infra.machine.appName).toBe(resource);

  // A failure is recorded on the app.
  const createApp = providers.machines.createApp;
  providers.machines.createApp = async () => { throw new Error("fly is down"); };
  try {
    const second = await newApp("Broken");
    await b.drain(["microApps/provision:run"]);
    const broken = b.rows("microApps").find((a) => a._id === second.appId);
    expect(broken.infra).toBeUndefined();
    expect(broken.provisionError).toBe("fly is down");
    await expect(b.call(releases.release, { appId: second.appId, commit: sha("a") }, "c-builder")).rejects.toThrow("fly is down");

    // Everything is made at once, so the failure is only written once the
    // slow ones ended too: a retry never works beside a create of this run.
    const third = await newApp("Slow");
    const createProject = providers.databases.createProject;
    let whileMaking = "not run";
    providers.databases.createProject = async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      whileMaking = b.rows("microApps").find((a) => a._id === third.appId).provisionError;
      throw new Error("neon is down");
    };
    try {
      await b.drain(["microApps/provision:run"]);
    } finally {
      providers.databases.createProject = createProject;
    }
    expect(whileMaking).toBeUndefined();
    expect(b.rows("microApps").find((a) => a._id === third.appId).provisionError).toBe("fly is down; neon is down");
  } finally {
    providers.machines.createApp = createApp;
  }
});

test("handoff: works once, expires, bound to its app, refuses people who may not open it", async () => {
  const { appId } = await provisioned("Portal");
  const issue = (args, as) => b.call(access.issueHandoff, { space: "live", state: STATE, ...args }, as);
  const redeem = (args) => b.ctx.runMutation("microApps/access:redeemHandoff", { space: "live", state: STATE, ...args });
  await expect(issue({ slug: "portal" }, "c-colleague")).rejects.toThrow("not live");
  await shipped(appId, sha("a"));

  const { code, callbackUrl } = await issue({ slug: "portal" }, "c-colleague");
  expect(code).toMatch(/^[A-Za-z0-9_-]{43}$/);
  expect(callbackUrl).toBe(`https://portal.mates-apps.example/_casuro/callback?code=${code}`);
  expect(JSON.stringify(b.rows("microAppHandoffs"))).not.toContain(code);
  expect(JSON.stringify(b.rows("microAppHandoffs"))).not.toContain(STATE);
  expect(b.rows("microAppHandoffs").at(-1)).toEqual(expect.objectContaining({ space: "live", stateHash: await access.sha256Hex(STATE) }));

  expect(await redeem({ slug: "portal", code })).toEqual({
    visitor: { id: "users:colleague", email: "colleague@team.test", name: null, role: "member" },
  });
  expect(await redeem({ slug: "portal", code })).toBeNull();

  // Bound to its app: a code for one app does not open another, and is spent trying.
  await provisioned("Other");
  const otherId = b.rows("microApps").find((a) => a.slug === "other")._id;
  await shipped(otherId, sha("b"));
  const second = await issue({ slug: "portal" }, "c-owner");
  expect(await redeem({ slug: "other", code: second.code })).toBeNull();
  expect(await redeem({ slug: "portal", code: second.code })).toBeNull();

  // Expires after 60 s.
  const third = await issue({ slug: "portal" }, "c-owner");
  b.rows("microAppHandoffs").at(-1).expiresAt = Date.now() - 1;
  expect(await redeem({ slug: "portal", code: third.code })).toBeNull();

  // Admin role for a manager; an invited person is linked on first use.
  const fourth = await issue({ slug: "portal" }, "c-owner");
  expect((await redeem({ slug: "portal", code: fourth.code })).visitor).toEqual({
    id: "users:owner", email: "owner@team.test", name: "Olive Owner", role: "admin",
  });
  await expect(issue({ slug: "portal" }, "c-guest")).rejects.toThrow("may not open");
  await b.call(members.invite, { appId, email: "guest@else.test", role: "member" }, "c-owner");
  const fifth = await issue({ slug: "portal" }, "c-guest");
  expect((await redeem({ slug: "portal", code: fifth.code })).visitor.role).toBe("member");
  expect(b.rows("microAppMembers").find((m) => m.email === "guest@else.test").userId).toBe("users:guest");

  // Access lost between issue and redeem: refused.
  const sixth = await issue({ slug: "portal" }, "c-colleague");
  b.rows("memberships").find((m) => m.userId === "users:colleague").status = "inactive";
  expect(await redeem({ slug: "portal", code: sixth.code })).toBeNull();
  await expect(issue({ slug: "portal" }, "c-outsider")).rejects.toThrow("may not open");
  await expect(issue({ slug: "nothing-here" }, "c-owner")).rejects.toThrow("App not found");
});

test("handoff: bound to the browser's state; a missing, different or replayed state is refused", async () => {
  const { appId } = await provisioned("Bound");
  await shipped(appId, sha("a"));
  const issue = (args) => b.call(access.issueHandoff, { slug: "bound", space: "live", ...args }, "c-owner");
  const redeem = (args) => b.ctx.runMutation("microApps/access:redeemHandoff", { slug: "bound", space: "live", ...args });

  // A state that is not the gateway's shape is refused at issue.
  await expect(issue({ state: "" })).rejects.toThrow("not valid");
  await expect(issue({ state: "short" })).rejects.toThrow("not valid");
  await expect(issue({ state: "has spaces in it, sixteen+" })).rejects.toThrow("not valid");

  // Another browser's state: refused, and the code is spent by the try.
  const stolen = await issue({ state: STATE });
  expect(await redeem({ code: stolen.code, state: "b3RoZXItYnJvd3Nlci1zdGF0ZQ" })).toBeNull();
  expect(await redeem({ code: stolen.code, state: STATE })).toBeNull();

  // No state at all: refused.
  const bare = await issue({ state: STATE });
  expect(await redeem({ code: bare.code })).toBeNull();

  // A row from before the state existed (no stateHash) is never redeemed.
  const old = await issue({ state: STATE });
  delete b.rows("microAppHandoffs").at(-1).stateHash;
  expect(await redeem({ code: old.code, state: STATE })).toBeNull();

  // The right state once; the same code and state again is a replay.
  const good = await issue({ state: STATE });
  expect((await redeem({ code: good.code, state: STATE })).visitor.id).toBe("users:owner");
  expect(await redeem({ code: good.code, state: STATE })).toBeNull();

  // Bound to its space: a live code does not open the preview, nor the other way round.
  const live = await issue({ state: STATE });
  expect(await redeem({ code: live.code, state: STATE, space: "preview" })).toBeNull();
  const preview = await issue({ state: STATE, space: "preview" });
  expect(await redeem({ code: preview.code, state: STATE, space: "live" })).toBeNull();
});

test("handoff to the preview: managers only, as admin, on the preview host, live or not", async () => {
  const { appId } = await provisioned("Sketch");
  const issue = (as) => b.call(access.issueHandoff, { slug: "sketch", space: "preview", state: STATE }, as);
  const redeem = (code) =>
    b.ctx.runMutation("microApps/access:redeemHandoff", { slug: "sketch", space: "preview", code, state: STATE });

  // Not live yet: the builder's preview still opens for a manager.
  const { code, callbackUrl } = await issue("c-owner");
  expect(callbackUrl).toBe(`https://sketch--preview.mates-apps.example/_casuro/callback?code=${code}`);
  expect(b.rows("microAppHandoffs").at(-1)).toEqual(expect.objectContaining({ space: "preview", role: "admin" }));
  expect((await redeem(code)).visitor).toEqual({ id: "users:owner", email: "owner@team.test", name: "Olive Owner", role: "admin" });

  // An organization member who could open the live app may not open its preview.
  await expect(issue("c-colleague")).rejects.toThrow("Only the people who manage");
  // Nor may someone invited, even as the app's admin.
  await b.call(members.invite, { appId, email: "guest@else.test", role: "admin" }, "c-owner");
  await expect(issue("c-guest")).rejects.toThrow("Only the people who manage");

  // A manager who stops being one between issue and redeem is refused.
  const later = await issue("c-builder");
  b.rows("memberships").find((m) => m.userId === "users:builder").status = "inactive";
  expect(await redeem(later.code)).toBeNull();
});

test("sweepHandoffs: deletes rows expired over a day ago, a page at a time, and comes back for more", async () => {
  const DAY = 24 * 60 * 60 * 1000;
  const now = Date.now();
  const row = (expiresAt) => ({ codeHash: `h${expiresAt}`, appId: "microApps:x", userId: "users:owner", role: "admin", expiresAt });
  for (let i = 0; i < 503; i++) b.add("microAppHandoffs", row(now - 2 * DAY - i));
  b.add("microAppHandoffs", row(now - DAY + 60_000)); // expired, but not a day ago
  b.add("microAppHandoffs", row(now + 60_000)); // still valid

  const first = await b.ctx.runMutation("microApps/access:sweepHandoffs", {});
  expect(first).toEqual({ deleted: 500, more: true });
  expect(b.scheduled).toEqual([{ name: "microApps/access:sweepHandoffs", args: {} }]);
  await b.drain(["microApps/access:sweepHandoffs"]);
  expect(b.rows("microAppHandoffs").map((r) => r.expiresAt).sort()).toEqual([now - DAY + 60_000, now + 60_000]);
  expect(b.scheduled).toEqual([]);
});

test("the first page is a sign of its own: from the preview's sandbox, until the first saved version", async () => {
  const { sessionId } = await provisioned("Early");
  const session = () => b.rows("microAppSessions").find((s) => s._id === sessionId);
  const preview = (sandboxId) => b.call(builder.setPreview, { secret: SECRET, sessionId, sandboxId, previewUrl: "https://3000-sbx.e2b.app" });
  const firstPage = (works, sandboxId = "sbx-1") => b.call(builder.setFirstPage, { secret: SECRET, sessionId, sandboxId, works });
  await expect(b.call(builder.setFirstPage, { secret: "wrong", sessionId, sandboxId: "sbx-1", works: true })).rejects.toThrow();

  await preview("sbx-1");
  await firstPage(true);
  expect(session().firstPageAt).toBeNumber();
  expect(session().headCommit).toBeUndefined();
  // Broken, then mended; the same preview reported again keeps it.
  await firstPage(false);
  expect(session().firstPageAt).toBeUndefined();
  await firstPage(true);
  await preview("sbx-1");
  expect(session().firstPageAt).toBeNumber();

  // A new sandbox starts from the starter, and the old one is not heard.
  await preview("sbx-2");
  expect(session().firstPageAt).toBeUndefined();
  await firstPage(true, "sbx-1");
  expect(session().firstPageAt).toBeUndefined();

  // The first saved version takes over, and a late word changes nothing.
  await firstPage(true, "sbx-2");
  await b.call(builder.recordTurn, { secret: SECRET, sessionId, sha: sha("a"), message: "First", files: ["src/app/page.tsx"] });
  expect(session().headCommit).toBe(sha("a"));
  expect(session().firstPageAt).toBeUndefined();
  await firstPage(true, "sbx-2");
  expect(session().firstPageAt).toBeUndefined();
});

test("releases: building, migrating, starting, live; Flue is asked; the machine gets live values", async () => {
  const { appId, sessionId } = await provisioned("Tracker");
  await expect(b.call(releases.release, { appId }, "c-builder")).rejects.toThrow("nothing to publish");
  await b.call(builder.recordTurn, { secret: SECRET, sessionId, sha: sha("c"), message: "Add the list", files: ["src/app/page.tsx"] });
  await b.call(secrets.setSecret, { appId, space: "live", name: "STRIPE_KEY", value: "sk_live_1" }, "c-builder");

  const { releaseId } = await b.call(releases.release, { appId }, "c-builder");
  const row = () => b.rows("microAppReleases").find((r) => r._id === releaseId);
  expect(row()).toEqual(expect.objectContaining({ number: 1, commit: sha("c"), tag: "release-1", status: "building" }));
  await expect(b.call(releases.release, { appId, commit: sha("d") }, "c-builder")).rejects.toThrow("still going out");

  await b.drain(["microApps/releases:startJob"]);
  expect(flueCalls).toEqual([{ url: "https://flue.test/jobs/micro-app-release", body: { releaseId }, auth: "Bearer flue-token" }]);

  const resource = `casuro-${appId.toLowerCase()}`;
  const context = await b.call(builder.releaseContext, { secret: SECRET, releaseId });
  expect(context).toEqual(expect.objectContaining({
    appId, number: 1, commit: sha("c"), tag: "release-1", flyApp: resource,
    deployToken: `fly-token-${resource}`, live: { databaseUrl: `postgres://live/${resource}` },
    scratchDatabaseUrl: "postgres://scratch/release-1",
  }));
  expect(made.branches.at(-1)).toEqual({ projectId: `p-${resource}`, parentBranchId: "br-live", name: "release-1" });

  // Out of order: refused.
  await expect(b.call(builder.reportRelease, { secret: SECRET, releaseId, step: "migrated" })).rejects.toThrow("not migrating");
  await b.call(builder.reportRelease, { secret: SECRET, releaseId, step: "built", image: `registry.fly.io/${resource}:release-1` });
  expect(row().status).toBe("migrating");
  await b.call(builder.reportRelease, { secret: SECRET, releaseId, step: "migrated", restorePoint: 99 });
  expect(row().status).toBe("starting");
  expect(row().restorePoint).toBe(99);
  await b.drain(["microApps/releases:activate"]);
  expect(row().status).toBe("live");

  const app = b.rows("microApps")[0];
  expect(app.status).toBe("live");
  expect(app.liveReleaseId).toBe(releaseId);
  expect(app.infra.machine.machineId).toBe("m-1");
  const deploy = made.deploys[0];
  expect(deploy.image).toBe(`registry.fly.io/${resource}:release-1`);
  expect(deploy.env).toEqual(expect.objectContaining({ CASURO_SPACE: "live", CASURO_APP_ID: appId, S3_PREFIX: "files/", S3_BUCKET: `${resource}-live` }));
  expect(deploy.secrets).toEqual(expect.objectContaining({ DATABASE_URL: `postgres://live/${resource}`, STRIPE_KEY: "sk_live_1" }));
  expect({ ...deploy.env, ...deploy.secrets }.FLY_DEPLOY_TOKEN).toBeUndefined();
  expect(deploy.secrets.CASURO_DEV_VISITOR).toBeUndefined();

  const routed = await b.ctx.runQuery("microApps/apps:routeForGateway", { slug: "tracker" });
  expect(routed).toEqual(expect.objectContaining({
    appId, status: "live", visibility: "private", origin: `https://${resource}.fly.dev`, releaseNumber: 1,
  }));
  expect(typeof routed.gatewaySecretCipher).toBe("string");
  expect(await b.ctx.runQuery("microApps/apps:routeForGateway", { slug: "nope" })).toBeNull();
});

test("a failed release leaves the previous one live; rollback reuses the image", async () => {
  const { appId } = await provisioned("Directory");
  const first = await shipped(appId, sha("1"));
  const second = await shipped(appId, sha("2"));
  const rel = (id) => b.rows("microAppReleases").find((r) => r._id === id);
  expect(rel(first).status).toBe("superseded");
  expect(rel(second).status).toBe("live");

  // Fails in the job.
  const { releaseId: third } = await b.call(releases.release, { appId, commit: sha("3") }, "c-builder");
  await b.call(builder.reportRelease, { secret: SECRET, releaseId: third, step: "failed", error: "migration 0004 failed" });
  expect(rel(third)).toEqual(expect.objectContaining({ status: "failed", error: "migration 0004 failed" }));
  expect(b.rows("microApps")[0].liveReleaseId).toBe(second);
  expect(rel(second).status).toBe("live");
  // A late report does not revive it.
  await expect(b.call(builder.reportRelease, { secret: SECRET, releaseId: third, step: "built", image: "x" })).rejects.toThrow();

  // Fails starting the machine.
  deployFails = true;
  const fourth = await shipped(appId, sha("4"));
  expect(rel(fourth)).toEqual(expect.objectContaining({ status: "failed", error: "machine did not start" }));
  expect(b.rows("microApps")[0].liveReleaseId).toBe(second);
  expect(rel(second).status).toBe("live");
  deployFails = false;

  // Rollback to the first: a new release, the old image, no build or migrations.
  const deploysBefore = made.deploys.length;
  await expect(b.call(releases.rollback, { appId, releaseId: third }, "c-builder")).rejects.toThrow("went live");
  await expect(b.call(releases.rollback, { appId, releaseId: second }, "c-builder")).rejects.toThrow("already live");
  await expect(b.call(releases.rollback, { appId, releaseId: first }, "c-colleague")).rejects.toThrow("Not authorized");
  b.scheduled.length = 0;
  const { releaseId: back } = await b.call(releases.rollback, { appId, releaseId: first }, "c-builder");
  expect(rel(back)).toEqual(expect.objectContaining({
    number: 5, commit: sha("1"), tag: "release-5", image: rel(first).image, status: "starting", rollbackOf: first,
  }));
  expect(b.scheduled.map((j) => j.name)).toEqual(["microApps/releases:activate"]);
  await b.drain(["microApps/releases:activate"]);
  expect(made.deploys.length).toBe(deploysBefore + 1);
  expect(made.deploys.at(-1).image).toBe(rel(first).image);
  expect(rel(back).status).toBe("live");
  expect(rel(second).status).toBe("superseded");
  expect(b.rows("microApps")[0].liveReleaseId).toBe(back);

  const view = await b.call(apps.get, { appId }, "c-owner");
  expect(view.releases.map((r) => r.number)).toEqual([5, 4, 3, 2, 1]);
  expect(view.url).toBe("https://directory.mates-apps.example");
  expect(view.app.tokenHash).toBeUndefined();
});

test("builder glue: forAgent, the data model, repository URLs, commits, proxy target", async () => {
  const { appId, sessionId } = await provisioned("Feedback");
  await expect(b.call(builder.forAgent, { secret: "nope", sessionId })).rejects.toThrow("Invalid server secret");
  let agent = await b.call(builder.forAgent, { secret: SECRET, sessionId });
  expect(agent).toEqual(expect.objectContaining({
    appId, sessionId, organizationId: "organizations:team", name: "Feedback", slug: "feedback", stage: "build",
    dataModel: null, headCommit: null, repoKey: `_platform/repos/${appId}.bundle`, sandboxId: null,
    requester: { name: "Bo", email: "builder@team.test" },
  }));

  let urls = await b.call(builder.repoUrls, { secret: SECRET, sessionId });
  expect(urls.getUrl).toBeNull();
  expect(urls.putUrl).toBe(`https://put/_platform/repos/${appId}.bundle?ct=application/octet-stream`);

  await b.call(builder.setDataModel, { secret: SECRET, sessionId, dataModel: "Keeps ideas and votes." });
  const session = () => b.rows("microAppSessions")[0];
  expect(session()).toMatchObject({ stage: "build", dataModel: "Keeps ideas and votes." });

  await b.call(builder.setPreview, { secret: SECRET, sessionId, sandboxId: "sbx-1", previewUrl: "https://3000-sbx.e2b.app" });
  for (const [i, c] of ["a", "b", "c"].entries()) {
    await b.call(builder.recordTurn, { secret: SECRET, sessionId, sha: sha(c), message: `turn ${i}`, files: ["a.ts"] });
  }
  agent = await b.call(builder.forAgent, { secret: SECRET, sessionId });
  expect(agent.headCommit).toBe(sha("c"));
  expect(agent.sandboxId).toBe("sbx-1");
  urls = await b.call(builder.repoUrls, { secret: SECRET, sessionId });
  expect(urls.getUrl).toBe(`https://get/_platform/repos/${appId}.bundle`);

  const page = await b.call(apps.commits, { appId }, "c-owner");
  expect(page.page.map((c) => c.message)).toEqual(["turn 2", "turn 1", "turn 0"]);
  await expect(b.call(apps.commits, { appId }, "c-colleague")).rejects.toThrow();

  const target = await b.call(apps.proxyTarget, { sessionId }, "c-owner");
  expect(target.conversationId).toBe(sessionId);
  // The seed names the person sending, whoever created the app.
  expect(target.seed).toEqual(expect.objectContaining({
    appId, sessionId,
    sender: { name: "Olive Owner", email: "owner@team.test" },
  }));
  expect((await b.call(apps.proxyTarget, { sessionId }, "c-builder")).seed.sender).toEqual({ name: "Bo", email: "builder@team.test" });
  expect(await b.call(apps.proxyTarget, { sessionId }, "c-colleague")).toBeNull();
  expect(await b.call(apps.proxyTarget, { sessionId })).toBeNull();
  expect(await b.call(apps.proxyTarget, { sessionId: "garbage" }, "c-owner")).toBeNull();
});

test("pause, resume and remove schedule the machine's pause, redeploy and teardown", async () => {
  const { appId } = await provisioned("Booking");
  await expect(b.call(apps.pause, { appId }, "c-owner")).rejects.toThrow("Only a live app");
  await shipped(appId, sha("e"));
  b.scheduled.length = 0;
  await b.call(apps.pause, { appId }, "c-owner");
  expect(b.rows("microApps")[0].status).toBe("paused");
  // Stopped with autostart off by releases.pauseMachine, not a plain stop.
  expect(b.scheduled).toEqual([{ name: "microApps/releases:pauseMachine", args: { appId } }]);
  expect((await b.ctx.runQuery("microApps/apps:routeForGateway", { slug: "booking" })).status).toBe("paused");
  b.scheduled.length = 0;
  await b.call(apps.resume, { appId }, "c-owner");
  expect(b.rows("microApps")[0].status).toBe("live");
  // A full redeploy, so it comes back with current secrets and keys.
  expect(b.scheduled).toEqual([{ name: "microApps/releases:redeploy", args: { appId } }]);
  b.scheduled.length = 0;
  const { infra } = b.rows("microApps")[0];
  await b.call(apps.remove, { appId }, "c-owner");
  await b.drain(["microApps/provision:teardown"]);
  // Both spaces' buckets go, named from the app id, and the app's code.
  expect(made.destroyed).toEqual(
    expect.arrayContaining([infra.machine.appName, infra.database.projectId, `files:${appId}`, `object:_platform/repos/${appId}.bundle`]),
  );
  expect(b.rows("microAppSecrets").filter((s) => s.appId === appId)).toEqual([]);
  expect(await b.ctx.runQuery("microApps/apps:routeForGateway", { slug: "booking" })).toBeNull();
});

test("usage: reservations per space, settled to what was spent", async () => {
  const { appId } = await newApp("Counter");
  const reserve = (micros, space) => b.ctx.runMutation("microApps/usage:reserveAi", { appId, micros, ...(space ? { space } : {}) });
  const settle = (reserved, actual, space) =>
    b.ctx.runMutation("microApps/usage:settleAi", { appId, reserved, actual, ...(space ? { space } : {}) });
  const today = (space) => b.ctx.runQuery("microApps/usage:today", { appId, ...(space ? { space } : {}) });
  expect(await today()).toEqual(expect.objectContaining({ requests: 0, aiMicros: 0, day: usage.utcDay() }));

  expect(await reserve(1500.4)).toBe(true);
  expect((await today()).aiMicros).toBe(1501);
  await settle(1500.4, 600);
  expect((await today()).aiMicros).toBe(600);
  expect(await reserve(400)).toBe(true);
  await settle(400, 0); // the call failed
  expect(await today()).toEqual(expect.objectContaining({ requests: 2, aiMicros: 600 }));

  // The cap holds the reservation, not just what was spent.
  expect(await reserve(usage.DEFAULT_DAILY_AI_MICROS - 600)).toBe(true);
  expect(await reserve(1)).toBe(false);
  expect((await today()).aiMicros).toBe(usage.DEFAULT_DAILY_AI_MICROS);

  // Preview has its own row and its own, smaller cap.
  expect(await today("preview")).toEqual(expect.objectContaining({ aiMicros: 0 }));
  expect(await reserve(usage.DEFAULT_DAILY_PREVIEW_AI_MICROS + 1, "preview")).toBe(false);
  expect(await reserve(usage.DEFAULT_DAILY_PREVIEW_AI_MICROS, "preview")).toBe(true);
  expect(await reserve(1, "preview")).toBe(false);
  await settle(usage.DEFAULT_DAILY_PREVIEW_AI_MICROS, 100, "preview");
  expect((await today("preview")).aiMicros).toBe(100);
  expect((await today()).aiMicros).toBe(usage.DEFAULT_DAILY_AI_MICROS);
  expect(b.rows("microAppUsage").map((r) => r.day).sort()).toEqual([usage.utcDay(), `${usage.utcDay()}:preview`]);

  // The deployment sets the caps.
  process.env.MICRO_APPS_DAILY_PREVIEW_AI_MICROS = "150";
  try {
    expect(await reserve(51, "preview")).toBe(false);
    expect(await reserve(50, "preview")).toBe(true);
  } finally {
    delete process.env.MICRO_APPS_DAILY_PREVIEW_AI_MICROS;
  }
});

/** A ctx for completeForApp over the in-memory backend; the owner may always spend. */
const spendingCtx = () => ({
  runQuery: b.ctx.runQuery,
  runMutation: (fn, args) =>
    getFunctionName(fn) === "microApps/platform:ownerCanSpend" ? Promise.resolve({ ok: true }) : b.ctx.runMutation(fn, args),
});

test("AI calls started together cannot pass the cap: each reserves its worst case before any settles", async () => {
  const { appId } = await newApp("Burst");
  const model = "google/gemini-3.7-flash";
  const messages = [{ role: "user", content: "x".repeat(3000) }];
  const worst = platform.worstCaseMicros(model, messages, 4096);
  // Input 1000 tokens + 8, and every one of maxTokens, at the catalog's price.
  expect(worst).toBe(Math.ceil(1008 * 0.75 + 4096 * 3.75));
  // Room for exactly three worst cases today.
  process.env.MICRO_APPS_DAILY_AI_MICROS = String(worst * 3 + 10);

  const release = [];
  const started = [];
  const complete = async (_ctx, args) => {
    started.push(args);
    await new Promise((resolve) => release.push(resolve));
    return { content: "ok", parsed: null, toolCalls: null, model, usage: { cost: 0.001 } };
  };
  const request = { appId, organizationId: "organizations:team", userId: "users:builder", messages, model, maxTokens: 4096 };
  try {
    const calls = Array.from({ length: 8 }, () => platform.completeForApp(spendingCtx(), request, { complete }));
    // Let every call reach the model or be refused; none has settled yet.
    await new Promise((r) => setTimeout(r, 50));
    expect(started).toHaveLength(3);
    const reservedRow = b.rows("microAppUsage").find((r) => r.appId === appId);
    expect(reservedRow.aiMicros).toBe(worst * 3);
    for (const resolve of release) resolve();
    const results = await Promise.all(calls);
    expect(results.filter((r) => r.ok)).toHaveLength(3);
    expect(results.filter((r) => !r.ok).every((r) => r.status === 402)).toBe(true);
    // Settled to what the three really cost: $0.001 each.
    expect(reservedRow.aiMicros).toBe(3000);
  } finally {
    delete process.env.MICRO_APPS_DAILY_AI_MICROS;
  }
});

test("a preview call is held to the preview cap, apart from live's", async () => {
  const { appId } = await newApp("Draft");
  const request = { appId, space: "preview", organizationId: "organizations:team", userId: "users:builder", messages: [{ role: "user", content: "hi" }] };
  const complete = async () => ({ content: "ok", parsed: null, toolCalls: null, model: "openai/gpt-4o-mini", usage: { cost: 0.0001 } });
  // No model named: the dearest catalog price is assumed, so the preview's
  // $0.50 fits only a few of them at once, while live has room.
  const worst = platform.worstCaseMicros(undefined, request.messages, 1024);
  process.env.MICRO_APPS_DAILY_PREVIEW_AI_MICROS = String(worst);
  try {
    expect(await platform.completeForApp(spendingCtx(), request, { complete })).toEqual({ ok: true, text: "ok" });
    // Settled to $0.0001, so there is room again, but not for a second worst case on top.
    b.rows("microAppUsage").find((r) => r.day.endsWith(":preview")).aiMicros = worst;
    expect(await platform.completeForApp(spendingCtx(), request, { complete })).toMatchObject({ ok: false, status: 402 });
    expect(await platform.completeForApp(spendingCtx(), { ...request, space: "live" }, { complete })).toEqual({ ok: true, text: "ok" });
  } finally {
    delete process.env.MICRO_APPS_DAILY_PREVIEW_AI_MICROS;
  }
});

test("the preview never holds an owner's key: a placeholder in its variables, the value only in the edge rule for its host", async () => {
  const { previewSandboxEnv, previewNetworkRules, cleanNeededSecret, injectionProblem, previewPlaceholder } = secrets;
  const space = { DATABASE_URL: "postgres://preview", STRIPE_KEY: "sk_test_1", MAPS_KEY: "maps-1", LOOSE_KEY: "loose-1", OPENAI_KEY: "sk-1" };
  const owner = new Set(["STRIPE_KEY", "MAPS_KEY", "LOOSE_KEY", "OPENAI_KEY"]);
  const needed = [
    cleanNeededSecret({ name: "STRIPE_KEY", description: "Stripe", host: "API.Stripe.com", header: "Authorization", format: "Bearer {key}" }),
    cleanNeededSecret({ name: "MAPS_KEY", description: "Maps", host: "maps.example.com", header: "X-Api-Key" }),
    cleanNeededSecret({ name: "OPENAI_KEY", description: "OpenAI", host: "api.stripe.com", header: "X-Other", format: "{key}" }),
    // Declared, but not where the edge can put it: it is not used by the preview.
    cleanNeededSecret({ name: "LOOSE_KEY", description: "Loose", host: "https://evil.example.com/x" }),
  ];
  expect(needed[0].host).toBe("api.stripe.com");
  expect(needed[3].host).toBeUndefined();

  const env = previewSandboxEnv(space, needed, owner);
  expect(env).toEqual({
    DATABASE_URL: "postgres://preview",
    STRIPE_KEY: previewPlaceholder("STRIPE_KEY"),
    MAPS_KEY: previewPlaceholder("MAPS_KEY"),
    OPENAI_KEY: previewPlaceholder("OPENAI_KEY"),
    // Not sent for the app by the edge: the app holds it, as published.
    LOOSE_KEY: "loose-1",
  });
  for (const value of ["sk_test_1", "maps-1", "sk-1"]) expect(JSON.stringify(env)).not.toContain(value);

  // A key the app holds itself (a webhook's signing secret, no host) has
  // its preview value in the sandbox, so the route can be tried there; a
  // routed key never does, and a held key with no preview value is absent.
  const held = [...needed, cleanNeededSecret({ name: "HOOK_SECRET", description: "Signs webhooks" })];
  const withHeld = previewSandboxEnv({ ...space, HOOK_SECRET: "whsec_preview" }, held, new Set([...owner, "HOOK_SECRET"]));
  expect(withHeld.HOOK_SECRET).toBe("whsec_preview");
  expect(withHeld.STRIPE_KEY).toBe(previewPlaceholder("STRIPE_KEY"));
  expect("HOOK_SECRET" in previewSandboxEnv(space, held, new Set([...owner, "HOOK_SECRET"]))).toBe(false);

  expect(previewNetworkRules(space, needed, owner)).toEqual([
    { host: "api.stripe.com", headers: { Authorization: "Bearer sk_test_1", "X-Other": "sk-1" } },
    { host: "maps.example.com", headers: { "X-Api-Key": "maps-1" } },
  ]);
  // A declared key with no preview value yet, or a value that would break the header, is not sent.
  expect(previewNetworkRules({ STRIPE_KEY: "a\r\nX-Evil: 1" }, needed, new Set(["STRIPE_KEY"]))).toEqual([]);
  expect(previewNetworkRules({}, needed, new Set())).toEqual([]);

  expect(injectionProblem({ host: "api.stripe.com" })).toBeNull();
  for (const bad of [
    { host: "*.stripe.com" },
    { host: "localhost" },
    { host: "10.0.0.1" },
    { host: "api.stripe.com:443" },
    { host: "api.stripe.com", header: "Host" },
    { host: "api.stripe.com", header: "Cookie" },
    { host: "api.stripe.com", format: "no slot" },
    { host: "api.stripe.com", format: "{key}{key}" },
  ]) {
    expect(injectionProblem(bad)).not.toBeNull();
  }
});

test("a key sent as Basic: {key:basic} is the key and a colon in base64, one slot of either kind per format", () => {
  const { previewNetworkRules, cleanNeededSecret, injectionProblem, formatSlot, fillFormat } = secrets;
  const basic = (key) => Buffer.from(`${key}:`).toString("base64");
  const needed = [
    cleanNeededSecret({ name: "ASHBY_KEY", description: "Ashby", host: "api.ashbyhq.com", header: "Authorization", format: "Basic {key:basic}" }),
    cleanNeededSecret({ name: "OTHER_KEY", description: "Other", host: "api.other.com", header: "X-Key", format: "{key:basic}" }),
  ];
  expect(needed[0]).toEqual({ name: "ASHBY_KEY", description: "Ashby", host: "api.ashbyhq.com", header: "Authorization", format: "Basic {key:basic}" });
  // A key outside ASCII is encoded as UTF-8, as a Basic header carries it.
  const space = { ASHBY_KEY: "ashby_live_1", OTHER_KEY: "clé" };
  expect(previewNetworkRules(space, needed, new Set(["ASHBY_KEY", "OTHER_KEY"]))).toEqual([
    { host: "api.ashbyhq.com", headers: { Authorization: `Basic ${basic("ashby_live_1")}` } },
    { host: "api.other.com", headers: { "X-Key": Buffer.from("clé:", "utf8").toString("base64") } },
  ]);
  expect(Buffer.from(basic("ashby_live_1"), "base64").toString()).toBe("ashby_live_1:");

  expect(formatSlot("Bearer {key}")).toBe("{key}");
  expect(formatSlot("Basic {key:basic}")).toBe("{key:basic}");
  // A key that looks like a slot is placed as it is, never read as one.
  expect(fillFormat("Bearer {key}", "$&{key:basic}")).toBe("Bearer $&{key:basic}");
  expect(fillFormat("Basic {key:basic}", "$&")).toBe(`Basic ${basic("$&")}`);
  for (const format of ["Basic {key:basic}{key:basic}", "{key} {key:basic}", "Basic {key:Basic}", "Basic {key:base64}", "Basic"]) {
    expect(formatSlot(format)).toBeNull();
    expect(injectionProblem({ host: "api.ashbyhq.com", format })).not.toBeNull();
    expect(() => fillFormat(format, "k")).toThrow();
  }
  // Declared with a format it cannot use: kept without its routing, so not sent.
  expect(cleanNeededSecret({ name: "A", description: "", host: "api.ashbyhq.com", format: "{key}:{key:basic}" }).host).toBeUndefined();
});

test("webhook routes: kept from each saved version, cleaned on the server; live opens its live release's, the preview the latest", async () => {
  const { appId } = await provisioned("Board");
  const app = () => b.rows("microApps").find((a) => a._id === appId);
  const record = (c, webhooks) =>
    b.call(builder.recordTurn, { secret: SECRET, sessionId: app().sessionId, sha: sha(c), message: "x", files: ["casuro.json"], ...(webhooks ? { webhooks } : {}) });
  const live = () => b.ctx.runQuery("microApps/apps:routeForGateway", { slug: app().slug });
  const preview = () => b.ctx.runQuery("microApps/builder:previewRoute", { slug: app().slug });
  await b.call(builder.setPreview, { secret: SECRET, sessionId: app().sessionId, sandboxId: "sbx", previewUrl: "https://3000-sbx.e2b.app" });

  // Never trusts the host's cleaning: bad paths go, each once, ten at most.
  const many = Array.from({ length: 14 }, (_, i) => `/api/hook-${i}`);
  await record("1", ["/api/webhooks/ashby", "/admin", "/api/../x", "/api/a?b=1", "/api/webhooks/ashby", `/api/${"x".repeat(130)}`, ...many]);
  expect(app().webhooks).toEqual(["/api/webhooks/ashby", ...many.slice(0, 9)]);
  expect(b.rows("microAppCommits").find((c) => c.sha === sha("1")).webhooks).toEqual(app().webhooks);

  await record("2", ["/api/webhooks/ashby"]);
  // An older Flue sends none: the last list stays, and its commit names none.
  await record("3");
  expect(app().webhooks).toEqual(["/api/webhooks/ashby"]);
  expect(b.rows("microAppCommits").find((c) => c.sha === sha("3")).webhooks).toBeUndefined();

  // Nothing published: the preview opens the latest, live nothing.
  expect((await preview()).webhooks).toEqual(["/api/webhooks/ashby"]);
  expect((await live()).webhooks).toEqual([]);

  const first = await shipped(appId, sha("2"));
  expect(b.rows("microAppReleases").find((r) => r._id === first).webhooks).toEqual(["/api/webhooks/ashby"]);
  expect((await live()).webhooks).toEqual(["/api/webhooks/ashby"]);

  // A draft that adds a route does not open it on the live app until it is published.
  await record("4", ["/api/webhooks/ashby", "/api/agora/chat"]);
  expect((await preview()).webhooks).toEqual(["/api/webhooks/ashby", "/api/agora/chat"]);
  expect((await live()).webhooks).toEqual(["/api/webhooks/ashby"]);
  await shipped(appId, sha("4"));
  expect((await live()).webhooks).toEqual(["/api/webhooks/ashby", "/api/agora/chat"]);

  // Restoring a version restores its routes; a commit from before webhooks opens none.
  const { releaseId: back } = await b.call(releases.rollback, { appId, releaseId: first }, "c-builder");
  await b.drain(["microApps/releases:activate"]);
  expect(b.rows("microAppReleases").find((r) => r._id === back).webhooks).toEqual(["/api/webhooks/ashby"]);
  expect((await live()).webhooks).toEqual(["/api/webhooks/ashby"]);
  await shipped(appId, sha("3"));
  expect((await live()).webhooks).toEqual([]);

  // The Publish page is told what each space opens, by the same rule.
  await shipped(appId, sha("4"));
  expect((await b.call(apps.get, { appId }, "c-builder")).webhooks).toEqual({
    live: ["/api/webhooks/ashby", "/api/agora/chat"],
    preview: ["/api/webhooks/ashby", "/api/agora/chat"],
  });

  // Taken down: nothing is opened, in either space.
  await b.ctx.db.patch(appId, { takenDown: { at: 1, reason: "phishing" } });
  expect((await live()).webhooks).toEqual([]);
  expect((await preview()).webhooks).toEqual([]);
  expect((await b.call(apps.get, { appId }, "c-builder")).webhooks).toEqual({ live: [], preview: [] });
});
