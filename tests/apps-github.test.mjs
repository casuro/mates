import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { generateKeyPairSync, verify } from "node:crypto";
import { backend } from "./micro-apps-db.mjs";

// An app's code in its owner's GitHub, a mirror:
// only the app's managers reach
// it, connect names the repository after the app and takes the next free
// name, the push states move as Flue reports, and nothing is pushed once
// the copy has stopped or been removed. GitHub and Flue are faked by URL.

process.env.AI_KEY_ENC_SECRET = "test-encryption-secret";
process.env.MICRO_APPS_ORGS = "organizations:team";
process.env.FLUE_AGENT_SECRET = "server-secret";
process.env.FLUE_MATE_URL = "https://flue.test";
process.env.FLUE_MATE_TOKEN = "flue-token";
process.env.MICRO_APPS_PROVIDERS = "fake";
process.env.GITHUB_MATE_CLIENT_ID = "client-id";
process.env.GITHUB_MATE_CLIENT_SECRET = "client-secret";
process.env.GITHUB_MATE_APP_ID = "12345";
process.env.GITHUB_MATE_APP_SLUG = "casuro-test";
// As GitHub hands a private key out: PKCS#1 PEM.
const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
process.env.GITHUB_MATE_APP_PRIVATE_KEY = keys.privateKey.export({ type: "pkcs1", format: "pem" });

const SECRET = "server-secret";
const sha = (c) => c.repeat(40);

// Every request made, and the answer for each by method and path.
const requests = [];
let answer = () => new Response("{}", { status: 404 });
const realFetch = globalThis.fetch;
globalThis.fetch = async (input, init = {}) => {
  const url = new URL(String(input));
  const request = { method: init.method ?? "GET", url: url.toString(), path: url.pathname, headers: init.headers ?? {}, body: init.body ? JSON.parse(init.body) : undefined };
  requests.push(request);
  if (url.origin === "https://flue.test") return new Response(JSON.stringify({ started: true }), { status: 202 });
  return answer(request);
};
const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
const sent = (method, path) => requests.filter((r) => r.method === method && r.path === path);

const INSTALLATIONS = {
  installations: [
    { id: 7, account: { login: "olive", type: "User", avatar_url: "https://a/olive" } },
    { id: 8, account: { login: "acme", type: "Organization", avatar_url: "https://a/acme" } },
  ],
};

let github, builder, playbooks, files;
beforeAll(async () => {
  github = await import("../apps/web/convex/microApps/github.ts");
  builder = await import("../apps/web/convex/microApps/builder.ts");
  playbooks = await import("../apps/web/convex/microApps/playbooks.ts");
  files = (await import("../apps/web/convex/microApps/providers/index.ts")).providersFromEnv().files;
});
afterAll(() => {
  globalThis.fetch = realFetch;
});

let b;
beforeEach(async () => {
  requests.length = 0;
  answer = () => new Response("{}", { status: 404 });
  const { encryptSecret } = await import("../apps/web/convex/lib/keycrypto.ts");
  b = backend({
    users: [
      { _id: "users:owner", clerkId: "c-owner", email: "owner@team.test" },
      { _id: "users:member", clerkId: "c-member", email: "member@team.test" },
    ],
    organizations: [{ _id: "organizations:team", name: "Team", kind: "organization" }],
    memberships: [
      { orgId: "organizations:team", userId: "users:owner", role: "owner", status: "active" },
      { orgId: "organizations:team", userId: "users:member", role: "member", status: "active" },
    ],
    microApps: [
      {
        _id: "microApps:app", organizationId: "organizations:team", createdBy: "users:owner", name: "Tracker", slug: "tracker",
        status: "draft", visibility: "private", tokenHash: "x", sessionId: "microAppSessions:s",
        repo: { kind: "casuro", key: "_platform/repos/microApps:app.bundle" }, readme: "# Tracker", createdAt: 1, updatedAt: 1,
      },
    ],
    microAppSessions: [
      { _id: "microAppSessions:s", appId: "microApps:app", organizationId: "organizations:team", createdBy: "users:owner", stage: "build", headCommit: sha("a"), createdAt: 1, updatedAt: 1 },
    ],
    matePlugins: [{ organizationId: "organizations:team", ownerId: "users:owner", pluginId: "github", status: "added", addedAt: 1 }],
    matePluginConnections: [
      {
        organizationId: "organizations:team", ownerId: "users:owner", pluginId: "github",
        resource: "https://api.githubcopilot.com/mcp/", authorizationServer: "https://github.com/login/oauth",
        tokenEndpoint: "https://github.com/login/oauth/access_token", clientId: "client-id",
        encryptedAccessToken: await encryptSecret("user-token"), expiresAt: Date.now() + 3_600_000, connectedAt: 1,
      },
    ],
  });
});

const app = () => b.rows("microApps").find((a) => a._id === "microApps:app");
const pushesStarted = () => b.scheduled.filter((s) => s.name === "microApps/github:startPush");

/** GitHub as it answers a person who has olive's and acme's installations, with `taken` names already on the account. */
function gitHubWith(taken = [], { selected = false, addStatus = 204 } = {}) {
  answer = (r) => {
    if (r.method === "GET" && r.path === "/user/installations") {
      return json({ installations: INSTALLATIONS.installations.map((i) => ({ ...i, repository_selection: selected ? "selected" : "all" })) });
    }
    if (r.method === "PUT" && r.path === "/user/installations/7/repositories/99") return new Response(null, { status: addStatus });
    if (r.method === "POST" && (r.path === "/user/repos" || r.path === "/orgs/acme/repos")) {
      const owner = r.path === "/user/repos" ? "olive" : "acme";
      if (taken.includes(r.body.name)) return json({ message: "Repository creation failed.", errors: [{ resource: "Repository", code: "custom", field: "name", message: "name already exists on this account" }] }, 422);
      return json({ id: 99, full_name: `${owner}/${r.body.name}`, html_url: `https://github.com/${owner}/${r.body.name}`, default_branch: "main", owner: { login: owner } }, 201);
    }
    return json({}, 404);
  };
}

async function connected() {
  gitHubWith();
  await b.call(github.connect, { appId: "microApps:app", installationId: 7 }, "c-owner");
  await b.drain(["microApps/github:startPush"]);
}

// ---------------------------------------------------------------------------

test("only the app's managers see or change its GitHub copy", async () => {
  expect(await b.call(github.forApp, { appId: "microApps:app" }, "c-member")).toBeNull();
  expect(await b.call(github.forApp, { appId: "microApps:app" }, null)).toBeNull();
  expect(await b.call(github.forApp, { appId: "microApps:app" }, "c-owner")).toEqual({ configured: true, signedIn: true, repo: null });
  gitHubWith();
  await expect(b.call(github.accounts, { appId: "microApps:app" }, "c-member")).rejects.toThrow("Not authorized");
  await expect(b.call(github.connect, { appId: "microApps:app", installationId: 7 }, "c-member")).rejects.toThrow("Not authorized");
  await expect(b.call(github.retry, { appId: "microApps:app" }, "c-member")).rejects.toThrow("Not authorized");
  await expect(b.call(github.disconnect, { appId: "microApps:app" }, "c-member")).rejects.toThrow("Not authorized");
  expect(sent("GET", "/user/installations")).toEqual([]);
  // Flue's functions want the server secret.
  await expect(b.call(github.recordPush, { secret: "wrong", appId: "microApps:app", ok: true })).rejects.toThrow();
  await expect(b.call(github.pushTicket, { secret: "wrong", appId: "microApps:app" })).rejects.toThrow();
});

test("configured needs every GitHub variable; signedIn needs the viewer's own connection", async () => {
  const slug = process.env.GITHUB_MATE_APP_SLUG;
  delete process.env.GITHUB_MATE_APP_SLUG;
  try {
    expect((await b.call(github.forApp, { appId: "microApps:app" }, "c-owner")).configured).toBe(false);
  } finally {
    process.env.GITHUB_MATE_APP_SLUG = slug;
  }
  for (const row of [...b.rows("matePluginConnections")]) await b.ctx.db.delete(row._id);
  expect((await b.call(github.forApp, { appId: "microApps:app" }, "c-owner")).signedIn).toBe(false);
  await expect(b.call(github.accounts, { appId: "microApps:app" }, "c-owner")).rejects.toMatchObject({ data: { code: "not_signed_in" } });
});

test("accounts lists the installations GitHub gives the viewer's token", async () => {
  gitHubWith();
  expect(await b.call(github.accounts, { appId: "microApps:app" }, "c-owner")).toEqual({
    accounts: [
      { installationId: 7, login: "olive", type: "User", avatarUrl: "https://a/olive" },
      { installationId: 8, login: "acme", type: "Organization", avatarUrl: "https://a/acme" },
    ],
  });
  expect(sent("GET", "/user/installations")[0].headers.Authorization).toBe("Bearer user-token");
});

test("connect takes the next free name, creates the repository private and empty, and queues the first push", async () => {
  gitHubWith(["tracker"]);
  const result = await b.call(github.connect, { appId: "microApps:app", installationId: 8 }, "c-owner");
  expect(result).toEqual({ fullName: "acme/tracker-2", htmlUrl: "https://github.com/acme/tracker-2" });
  expect(sent("POST", "/orgs/acme/repos").map((r) => r.body.name)).toEqual(["tracker", "tracker-2"]);
  expect(sent("POST", "/orgs/acme/repos")[1].body).toMatchObject({ private: true, auto_init: false });
  expect(app().github).toMatchObject({
    installationId: 8, accountLogin: "acme", accountType: "Organization", repoId: 99, fullName: "acme/tracker-2",
    defaultBranch: "main", connectedBy: "users:owner", state: "queued",
  });
  expect(pushesStarted()).toHaveLength(1);
  await b.drain(["microApps/github:startPush"]);
  const flue = requests.filter((r) => r.url === "https://flue.test/jobs/micro-app-github-push");
  expect(flue.map((r) => r.body)).toEqual([{ appId: "microApps:app" }]);
  expect(flue[0].headers.Authorization).toBe("Bearer flue-token");

  // Connected once is enough.
  await expect(b.call(github.connect, { appId: "microApps:app", installationId: 8 }, "c-owner")).rejects.toMatchObject({ data: { code: "already_connected" } });
});

test("a personal account's repository is created with POST /user/repos; an installation not listed is refused", async () => {
  gitHubWith();
  await expect(b.call(github.connect, { appId: "microApps:app", installationId: 404 }, "c-owner")).rejects.toMatchObject({ data: { code: "not_installed" } });
  expect(app().github).toBeUndefined();
  await b.call(github.connect, { appId: "microApps:app", installationId: 7 }, "c-owner");
  expect(sent("POST", "/user/repos").map((r) => r.body.name)).toEqual(["tracker"]);
  expect(app().github.fullName).toBe("olive/tracker");
});

test("an installation on selected repositories is given the new repository before the first push", async () => {
  gitHubWith([], { selected: true });
  await b.call(github.connect, { appId: "microApps:app", installationId: 7 }, "c-owner");
  expect(sent("PUT", "/user/installations/7/repositories/99")[0].headers.Authorization).toBe("Bearer user-token");
  expect(app().github.state).toBe("queued");
  expect(pushesStarted()).toHaveLength(1);

  // Refused: nothing recorded, nothing pushed, and the person is told what to allow.
  b.scheduled.length = 0;
  await b.ctx.db.patch("microApps:app", { github: undefined });
  gitHubWith([], { selected: true, addStatus: 403 });
  await expect(b.call(github.connect, { appId: "microApps:app", installationId: 7 }, "c-owner")).rejects.toMatchObject({
    data: { code: "cannot_create", message: expect.stringContaining("installation settings") },
  });
  expect(app().github).toBeUndefined();
  expect(pushesStarted()).toHaveLength(0);
});

test("GitHub refusing to create the repository is cannot_create, with its reason", async () => {
  answer = (r) => (r.path === "/user/installations" ? json(INSTALLATIONS) : json({ message: "Resource not accessible by integration" }, 403));
  await expect(b.call(github.connect, { appId: "microApps:app", installationId: 7 }, "c-owner")).rejects.toMatchObject({
    data: { code: "cannot_create", message: expect.stringContaining("Resource not accessible by integration") },
  });
  expect(app().github).toBeUndefined();
});

test("pushTicket hands out a token for the one repository, the release tags, and marks the copy pushing", async () => {
  await connected();
  await b.ctx.db.insert("microAppReleases", { appId: "microApps:app", number: 1, commit: sha("a"), tag: "release-1", status: "live", createdBy: "users:owner", createdAt: 1, updatedAt: 1 });
  await b.ctx.db.insert("microAppReleases", { appId: "microApps:app", number: 2, commit: sha("b"), tag: "release-2", status: "superseded", createdBy: "users:owner", createdAt: 2, updatedAt: 2 });
  // Versions that never shipped get no tag.
  for (const [number, status] of [[3, "failed"], [4, "building"], [5, "migrating"], [6, "starting"]]) {
    await b.ctx.db.insert("microAppReleases", { appId: "microApps:app", number, commit: sha("c"), tag: `release-${number}`, status, createdBy: "users:owner", createdAt: number, updatedAt: number });
  }
  const realGet = files.presignGet;
  files.presignGet = async ({ key }) => `https://get/${key}`;
  answer = (r) =>
    r.method === "POST" && r.path === "/app/installations/7/access_tokens"
      ? json({ token: "install-token", repositories: [{ id: 99, full_name: "olive/renamed", html_url: "https://github.com/olive/renamed" }] }, 201)
      : json({}, 404);
  let ticket;
  try {
    ticket = await b.call(github.pushTicket, { secret: SECRET, appId: "microApps:app" });
  } finally {
    files.presignGet = realGet;
  }
  expect(ticket).toEqual({
    bundleUrl: "https://get/_platform/repos/microApps:app.bundle",
    // The repository was renamed on GitHub: the mirror follows its id.
    remoteUrl: "https://github.com/olive/renamed.git",
    token: "install-token",
    branch: "main",
    tags: [
      { name: "release-1", commit: sha("a"), message: "Release 1" },
      { name: "release-2", commit: sha("b"), message: "Release 2" },
    ],
  });
  const tokenRequest = sent("POST", "/app/installations/7/access_tokens")[0];
  expect(tokenRequest.body).toEqual({ repository_ids: [99], permissions: { contents: "write" } });
  // The app's JWT, signed with its PKCS#1 key, issued by the app's id.
  const [header, payload, signature] = tokenRequest.headers.Authorization.replace(/^Bearer /, "").split(".");
  expect(verify("RSA-SHA256", Buffer.from(`${header}.${payload}`), keys.publicKey, Buffer.from(signature, "base64url"))).toBe(true);
  expect(JSON.parse(Buffer.from(payload, "base64url").toString()).iss).toBe("12345");
  expect(app().github).toMatchObject({ state: "pushing", fullName: "olive/renamed", htmlUrl: "https://github.com/olive/renamed" });
});

test("recordPush: pushed with the commit, failed with the reason, diverged stops the copy for good", async () => {
  await connected();
  await b.call(github.recordPush, { secret: SECRET, appId: "microApps:app", ok: true, commit: sha("a") });
  expect(app().github).toMatchObject({ state: "pushed", lastPushedCommit: sha("a") });
  expect(app().github.lastPushedAt).toBeNumber();

  await b.call(github.recordPush, { secret: SECRET, appId: "microApps:app", ok: false, error: "network down" });
  expect(app().github).toMatchObject({ state: "failed", lastError: "network down", lastPushedCommit: sha("a") });
  // A failed push is queued again on retry.
  await b.call(github.retry, { appId: "microApps:app" }, "c-owner");
  expect(app().github.state).toBe("queued");
  expect(pushesStarted()).toHaveLength(1);

  await b.call(github.recordPush, { secret: SECRET, appId: "microApps:app", ok: false, diverged: true });
  expect(app().github).toMatchObject({ state: "stopped", stoppedReason: "diverged" });
  // Nothing moves it once stopped: not a late report, not retry.
  await b.call(github.recordPush, { secret: SECRET, appId: "microApps:app", ok: true, commit: sha("b") });
  await b.call(github.retry, { appId: "microApps:app" }, "c-owner");
  expect(app().github).toMatchObject({ state: "stopped", lastPushedCommit: sha("a") });
});

test("a recorded commit queues a push; none while stopped, none after disconnect", async () => {
  await connected();
  const turn = (c) => b.call(builder.recordTurn, { secret: SECRET, sessionId: "microAppSessions:s", sha: sha(c), message: "turn", files: [] });
  await turn("b");
  expect(app().github.state).toBe("queued");
  expect(pushesStarted()).toHaveLength(1);
  b.scheduled.length = 0;

  await b.call(github.recordPush, { secret: SECRET, appId: "microApps:app", ok: false, diverged: true });
  await turn("c");
  expect(pushesStarted()).toHaveLength(0);
  expect(app().github.state).toBe("stopped");
  expect(await b.call(github.pushTicket, { secret: SECRET, appId: "microApps:app" })).toEqual({ skip: "copying to GitHub has stopped" });

  await b.call(github.disconnect, { appId: "microApps:app" }, "c-owner");
  expect(app().github).toBeUndefined();
  await turn("d");
  expect(pushesStarted()).toHaveLength(0);
  expect(await b.call(github.pushTicket, { secret: SECRET, appId: "microApps:app" })).toEqual({ skip: "the app is not connected to GitHub" });
  // Disconnecting asked nothing of GitHub.
  expect(requests.filter((r) => r.url.startsWith("https://api.github.com") && r.method === "DELETE")).toEqual([]);
});

test("an app with no copy queues nothing when a commit is recorded", async () => {
  await b.call(builder.recordTurn, { secret: SECRET, sessionId: "microAppSessions:s", sha: sha("b"), message: "turn", files: [] });
  expect(pushesStarted()).toHaveLength(0);
  expect(app().github).toBeUndefined();
});

test("forBuilder says where the code is, for the builder's tool", async () => {
  expect(await b.call(github.forBuilder, { secret: SECRET, sessionId: "microAppSessions:s" })).toEqual({ repo: null });
  await connected();
  expect(await b.call(github.forBuilder, { secret: SECRET, sessionId: "microAppSessions:s" })).toEqual({
    repo: { fullName: "olive/tracker", htmlUrl: "https://github.com/olive/tracker", state: "queued" },
  });
});

test("a playbook made from a connected app does not carry the connection", async () => {
  await connected();
  const ready = await b.call(playbooks.prepareSave, { appId: "microApps:app", title: "Tracker", about: "Tracks", visibility: "organization" }, "c-owner");
  expect(JSON.stringify(ready)).not.toContain("olive/tracker");
  const playbookId = await b.ctx.db.insert("microAppPlaybooks", {
    slug: "tracker-x", title: "Tracker", about: "Tracks", order: 100, repoKey: ready.repoKey, headCommit: sha("a"),
    sourceAppId: "microApps:app", organizationId: "organizations:team", visibility: "organization", kind: "app", published: true, createdAt: 1, updatedAt: 1,
  });
  const { appId } = await b.call(playbooks.begin, { organizationId: "organizations:team", playbookId }, "c-owner");
  expect(b.rows("microApps").find((a) => a._id === appId).github).toBeUndefined();
});
