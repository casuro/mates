import { afterEach, beforeEach, expect, test } from "bun:test";
import { backend } from "./micro-apps-db.mjs";

// Apps through a mate: the mate acts for its owner by
// the pages' own rules and no further, its asks reach the app's builder
// once the app is set up, and what came of them reaches the mate once.

process.env.AI_KEY_ENC_SECRET = "test-encryption-secret";
process.env.MICRO_APPS_ORGS = "organizations:team";
process.env.APPS_DOMAIN = "mates-apps.example";
process.env.FLUE_AGENT_SECRET = "server-secret";
process.env.CONVEX_SITE_URL = "https://test.convex.site";
process.env.MICRO_APPS_PROVIDERS = "fake";
process.env.FLUE_MATE_URL = "https://flue.test";
process.env.FLUE_MATE_TOKEN = "t";

const F = "microApps/forMates";
const caller = { secret: "server-secret", mateId: "mates:nora" };

function world(role = "admin") {
  const b = backend({
    organizations: [
      { _id: "organizations:team", name: "Acme", plan: "team", creditsMicroUsd: 1e12 },
      { _id: "organizations:other", name: "Other" },
    ],
    users: [
      { _id: "users:ada", clerkId: "clerk_ada", email: "ada@acme.test", firstName: "Ada" },
      { _id: "users:bob", clerkId: "clerk_bob", email: "bob@acme.test", firstName: "Bob" },
    ],
    memberships: [
      { _id: "memberships:1", orgId: "organizations:team", userId: "users:ada", role, status: "active" },
      { _id: "memberships:2", orgId: "organizations:team", userId: "users:bob", role: "member", status: "active" },
    ],
    mates: [
      { _id: "mates:nora", organizationId: "organizations:team", ownerId: "users:ada", name: "Nora", instructions: "" },
      { _id: "mates:bobs", organizationId: "organizations:team", ownerId: "users:bob", name: "Rex", instructions: "" },
      { _id: "mates:away", organizationId: "organizations:other", ownerId: "users:ada", name: "Away", instructions: "" },
    ],
  });
  const call = b.call;
  b.call = async (name, args) => {
    const [path, exported] = name.split(":");
    return await call((await import(`../apps/web/convex/${path}.ts`))[exported], args);
  };
  return b;
}

/** An app that is set up and has a saved version. */
function withApp(b, more = {}, session = {}) {
  const app = b.add("microApps", {
    _id: "microApps:wait",
    organizationId: "organizations:team",
    createdBy: "users:ada",
    name: "Waitlist",
    slug: "waitlist",
    status: "draft",
    visibility: "private",
    sessionId: "microAppSessions:wait",
    tokenHash: "x",
    infra: { machine: { provider: "fly", appName: "a" }, database: { provider: "neon", projectId: "p", liveBranchId: "l", previewBranchId: "v" } },
    updatedAt: 1,
    createdAt: 1,
    ...more,
  });
  b.add("microAppSessions", { _id: "microAppSessions:wait", appId: "microApps:wait", organizationId: "organizations:team", userId: "users:ada", stage: "built", headCommit: "c".repeat(40), updatedAt: 1, ...session });
  return app;
}

const wakes = (b) => b.rows("mateWakeDeliveries");
const updates = (b) => wakes(b).filter((w) => w.signal.type === "app.update").map((w) => JSON.parse(w.signal.body));
const end = (b, submissionId, more = {}) =>
  b.call(`${F}:turnEnded`, { secret: "server-secret", sessionId: "microAppSessions:wait", submissionId, outcome: "completed", said: "Added CSV export.", ...more });

let saved;
let sent;
beforeEach(() => {
  saved = globalThis.fetch;
  sent = [];
  globalThis.fetch = async (url, init) => {
    sent.push({ url: String(url), body: init?.body ? JSON.parse(init.body) : null });
    return new Response(JSON.stringify({ submissionId: "sub_1" }), { status: 202 });
  };
});
afterEach(() => void (globalThis.fetch = saved));

/** Sends what is queued for the builder. */
async function deliver(b) {
  for (const w of wakes(b).filter((row) => row.appSessionId && row.status === "pending")) {
    await b.call("mates/wakeOutbox:deliver", { deliveryId: w._id });
  }
}

test("a new app waits for its setup, then its brief goes to the builder once, as the owner's message", async () => {
  const b = world();
  const args = { ...caller, name: "Waitlist", brief: "A waitlist with an inbox for the team", callId: "call_1" };
  const made = await b.call(`${F}:build`, args);
  // The same tool call again (a restart) makes no second app.
  expect((await b.call(`${F}:build`, args)).appId).toBe(made.appId);
  expect(b.rows("microApps")).toHaveLength(1);
  const session = b.rows("microAppSessions")[0];
  expect(session.mateId).toBe("mates:nora");
  // Nothing for the page to send as well.
  expect(session.pendingPrompt).toBeUndefined();
  expect(wakes(b)).toHaveLength(0);

  await b.ctx.db.patch(made.appId, { infra: { machine: { provider: "fly", appName: "a" }, database: {} } });
  const { setupFinished } = await import("../apps/web/convex/microApps/mateAsks.ts");
  await setupFinished(b.ctx, made.appId);
  await setupFinished(b.ctx, made.appId);
  expect(wakes(b)).toHaveLength(1);
  await deliver(b);
  expect(sent).toHaveLength(1);
  expect(decodeURIComponent(sent[0].url)).toBe(`https://flue.test/agents/micro-app-builder/${session._id}`);
  expect(sent[0].body).toMatchObject({ kind: "user", body: args.brief, initialData: { appId: made.appId, sender: { email: "ada@acme.test" } } });
  expect(sent[0].body.type).toBeUndefined();
  expect(b.rows("microAppMessageSenders")).toMatchObject([{ submissionId: "sub_1", userId: "users:ada" }]);
});

test("a mate hears how its own ask ended, once, and nothing of anyone else's", async () => {
  const b = world();
  withApp(b);
  await b.call(`${F}:change`, { ...caller, app: "waitlist", message: "Add CSV export", callId: "c1" });
  await deliver(b);
  // The owner's own message, from the app's page, ended first.
  await end(b, "sub_page");
  expect(updates(b)).toEqual([]);
  // The builder looks at its work: not done yet.
  await end(b, "sub_1", { continuesAs: "sub_look" });
  expect(updates(b)).toEqual([]);
  await end(b, "sub_look");
  await end(b, "sub_look");
  expect(updates(b)).toEqual([{ app: { id: "microApps:wait", name: "Waitlist" }, event: "built", said: "Added CSV export." }]);
});

test("an ask that ended before its delivery was recorded is still told", async () => {
  const b = world();
  withApp(b);
  await b.call(`${F}:change`, { ...caller, app: "waitlist", message: "Add CSV export", callId: "c1" });
  await end(b, "sub_1", { outcome: "failed", said: "Out of credits" });
  expect(updates(b)).toEqual([]);
  await deliver(b);
  expect(updates(b)).toMatchObject([{ event: "failed", reason: "Out of credits" }]);
});

test("work the owner stopped is not reported, and a question reaches the waiting mate at once", async () => {
  const b = world();
  withApp(b);
  const ask = { secret: "server-secret", sessionId: "microAppSessions:wait", callId: "q1", questions: [{ question: "Who can see it?", options: [{ label: "Team" }] }] };
  await b.call(`${F}:asked`, ask);
  expect(updates(b)).toEqual([]);
  await b.call(`${F}:change`, { ...caller, app: "waitlist", message: "Add CSV export", callId: "c1" });
  await deliver(b);
  await b.call(`${F}:asked`, ask);
  expect(updates(b)).toMatchObject([{ event: "question", questions: ask.questions }]);
  await end(b, "sub_1", { outcome: "aborted" });
  expect(updates(b)).toHaveLength(1);
});

test("a mate reaches only its owner's apps, in its own account, with the secret", async () => {
  const b = world();
  withApp(b);
  expect((await b.call(`${F}:list`, caller)).map((a) => a.name)).toEqual(["Waitlist"]);
  // Bob is a member, not a manager: his mate does not see the app at all.
  expect(await b.call(`${F}:list`, { ...caller, mateId: "mates:bobs" })).toEqual([]);
  await expect(b.call(`${F}:details`, { ...caller, mateId: "mates:bobs", app: "microApps:wait" })).rejects.toThrow();
  await expect(b.call(`${F}:manage`, { ...caller, mateId: "mates:bobs", app: "microApps:wait", operation: { do: "delete" } })).rejects.toThrow();
  await expect(b.call(`${F}:build`, { ...caller, mateId: "mates:bobs", name: "X app", brief: "Something new", callId: "z" })).rejects.toThrow();
  // The owner's mate in another account does not carry them there.
  await expect(b.call(`${F}:list`, { ...caller, mateId: "mates:away" })).rejects.toThrow();
  await expect(b.call(`${F}:list`, { ...caller, secret: "wrong" })).rejects.toThrow();
});

test("details show what the pages show, and never a key's value", async () => {
  const b = world();
  withApp(b, { neededSecrets: [{ name: "RESEND_API_KEY", description: "Sends the mail", host: "api.resend.com" }] });
  b.signIn("clerk_ada");
  await b.call("microApps/secrets:setSecret", { appId: "microApps:wait", space: "preview", name: "RESEND_API_KEY", value: "re_very_secret" });
  b.signIn(null);
  const sections = ["history", "people", "jobs", "keys", "data_model", "readme", "github", "playbook", "settings", "publish_log"];
  const details = await b.call(`${F}:details`, { ...caller, app: "Waitlist", sections });
  expect(details).toMatchObject({ name: "Waitlist", built: true, unpublishedChanges: true, missingKeys: ["RESEND_API_KEY"] });
  expect(details.keys).toEqual([{ name: "RESEND_API_KEY", description: "Sends the mail", sentTo: "api.resend.com", needed: true, preview: true, live: false }]);
  // The app sends it elsewhere now: it is missing again, and the card says what it was given for.
  await b.ctx.db.patch("microApps:wait", { neededSecrets: [{ name: "RESEND_API_KEY", description: "Sends the mail", host: "mail.test" }] });
  const moved = await b.call(`${F}:details`, { ...caller, app: "waitlist", sections: ["keys"] });
  expect(moved.keys).toMatchObject([{ sentTo: "mail.test", givenFor: "api.resend.com", preview: false }]);
  for (const key of ["history", "people", "jobs", "github", "playbook", "settings", "publishLog", "dataModel", "readme"]) expect(details).toHaveProperty(key);
  const all = JSON.stringify(details);
  expect(all).not.toContain("re_very_secret");
  expect(all).not.toContain("alueCipher");
});

test("running an app goes by the pages' rules, and the mate that published it hears how it went", async () => {
  const b = world();
  withApp(b);
  const manage = (operation) => b.call(`${F}:manage`, { ...caller, app: "waitlist", operation });
  expect((await manage({ do: "rename", name: "Guest list" })).name).toBe("Guest list");
  await manage({ do: "invite", email: "bob@acme.test", role: "member" });
  expect(b.rows("microAppMembers")).toHaveLength(1);
  await manage({ do: "remove_person", email: "BOB@acme.test" });
  await expect(manage({ do: "remove_person", email: "nobody@acme.test" })).rejects.toThrow();
  await expect(manage({ do: "restore_version", version: 9 })).rejects.toThrow();

  const { now } = await manage({ do: "publish" });
  expect(now.lastPublish).toMatchObject({ version: 1, status: "building" });
  await expect(manage({ do: "publish" })).rejects.toThrow();
  const release = b.rows("microAppReleases")[0];
  await b.call("microApps/releases:markFailed", { releaseId: release._id, error: "npm run build failed" });
  expect(updates(b)).toMatchObject([{ event: "publish_failed", version: 1, reason: "npm run build failed" }]);
});

test("over MCP a person sees the apps they manage and where one stands, and nobody else's", async () => {
  const b = world();
  withApp(b);
  const mcp = (fn, clerkUserId, more = {}) => b.call(`mates/mcp:${fn}`, { secret: "server-secret", clerkUserId, ...more });
  expect(await mcp("appsForMcp", "clerk_ada")).toMatchObject([{ name: "Waitlist", accountName: "Acme", built: true }]);
  expect(await mcp("appsForMcp", "clerk_bob")).toEqual([]);
  expect(await mcp("appStatusForMcp", "clerk_ada", { app: "waitlist" })).toMatchObject({ name: "Waitlist", missingKeys: [], latestChanges: [] });
  await expect(mcp("appStatusForMcp", "clerk_bob", { app: "microApps:wait" })).rejects.toThrow();
});

test("the card is the signed-in manager's alone", async () => {
  const b = world();
  withApp(b);
  const card = () => b.call(`${F}:card`, { appId: "microApps:wait" });
  expect(await card()).toBeNull();
  b.signIn("clerk_bob");
  expect(await card()).toBeNull();
  b.signIn("clerk_ada");
  expect(await card()).toMatchObject({ name: "Waitlist", builder: "idle", missingKeys: [] });
});

// ---- the mate's side: its tools and the chat's cards --------------------------

const { appTools, appsSection } = await import("../apps/agents/flue/src/app-tools.ts");
const { appCardPlaces, appOfToolCall } = await import("../apps/web/src/lib/mate-chat/app-cards.ts");
const { getFunctionName } = await import("../apps/web/node_modules/convex/dist/esm/server/index.js");

function desk({ github = null } = {}) {
  const calls = [];
  let pending = null;
  const host = { turn: "turn_1" };
  const run = async (fn, args) => {
    calls.push([getFunctionName(fn).split(":")[1], args]);
    return { id: "microApps:wait", name: "Waitlist", github: { repo: github } };
  };
  const tools = appTools({
    convex: () => ({ query: run, mutation: run, action: run }),
    secret: () => "s",
    mateId: "mates:nora",
    ownerTurn: () => host.turn,
    pendingDelete: () => pending,
    setPendingDelete: (next) => void (pending = next),
  });
  const use = async (name, data) => JSON.parse((await tools.find((t) => t.name === name).run({ data, toolCallId: "call" })).output);
  return { host, calls, use, tools, deleted: () => calls.some(([, args]) => args.operation?.do === "delete") };
}

test("an app is deleted only in a later message of the owner's", async () => {
  const d = desk();
  const ask = () => d.use("manage_app", { app: "waitlist", action: "delete" });
  expect((await ask()).done).toBe(false);
  // Again in the same turn, or on news of an app or a routine: still nothing.
  expect((await ask()).done).toBe(false);
  d.host.turn = null;
  expect((await ask()).done).toBe(false);
  expect(d.deleted()).toBe(false);
  d.host.turn = "turn_2";
  expect((await ask()).done).toBe(true);
  expect(d.deleted()).toBe(true);
});

test("what the owner is told before a delete says what stays, a GitHub repository only when there is one", async () => {
  const why = async (d) => (await d.use("manage_app", { app: "waitlist", action: "delete" })).why;
  const plain = await why(desk());
  expect(plain).toContain("keeps the record of its builds");
  expect(plain).not.toContain("GitHub");
  expect(await why(desk({ github: { htmlUrl: "https://github.com/a/b" } }))).toContain("their GitHub repository stays");
});

test("an app is run only in a turn the owner's own message started", async () => {
  const d = desk();
  const { action } = d.tools.find((t) => t.name === "manage_app").input.entries;
  const all = { app: "waitlist", version: 1, name: "New", email: "a@b.test", role: "admin", path: "/", space: "live", title: "Title", about: "About it", library: "public" };
  d.host.turn = null;
  const allowed = [];
  for (const name of action.options) {
    if ((await d.use("manage_app", { ...all, action: name })).done) allowed.push(name);
  }
  expect(allowed.sort()).toEqual(["retry_github", "retry_setup", "stop_building"]);
  expect(d.calls.length).toBe(3);
  d.host.turn = "turn_1";
  expect((await d.use("manage_app", { ...all, action: "make_public" })).done).toBe(true);
  expect((await d.use("manage_app", { ...all, action: "invite" })).done).toBe(true);
});

test("an action without what it needs is refused before anything is called", async () => {
  const d = desk();
  expect(await d.use("manage_app", { app: "waitlist", action: "invite", email: "a@b.test" })).toEqual({ done: false, why: "invite needs role" });
  expect(d.calls).toEqual([]);
  await d.use("manage_app", { app: "waitlist", action: "publish", accept_data_change: true });
  expect(d.calls[0][1].operation).toEqual({ do: "publish", acceptDataModel: true });
});

test("a refusal comes back in Convex's words", async () => {
  const tools = appTools({ convex: () => ({ mutation: async () => { throw Object.assign(new Error("x"), { data: "Out of credits" }); } }), secret: () => "s", mateId: "m", ownerTurn: () => null });
  const { output } = await tools.find((t) => t.name === "change_app").run({ data: { app: "a", message: "b" }, toolCallId: "c" });
  expect(JSON.parse(output)).toEqual({ done: false, why: "Out of credits" });
});

test("the mate's app tools stay few and its instructions never name a builder to the owner", () => {
  expect(desk().tools.map((t) => t.name)).toEqual(["list_apps", "app_details", "build_app", "change_app", "manage_app"]);
  expect(appsSection("Ada")).toContain("never mention a builder");
});

test("one card per app, under the last reply that dealt with it", () => {
  const call = (toolName, value) => ({ type: "tool-call", toolName, result: { output: JSON.stringify(value) } });
  const reply = (...content) => ({ role: "assistant", content });
  const places = appCardPlaces([
    { role: "user", content: [{ type: "text", text: "build it" }] },
    reply(call("build_app", { done: true, appId: "a1" })),
    reply(call("app_details", { id: "a2" }), call("list_apps", { apps: [{ id: "a3" }] })),
    reply(call("change_app", { done: true, appId: "a1" })),
  ]);
  expect([...places]).toEqual([[3, ["a1"]], [2, ["a2"]]]);
  expect(appOfToolCall("bash", { output: '{"appId":"a1"}' })).toBeNull();
  expect(appOfToolCall("build_app", "not json")).toBeNull();
});

// ---------------------------------------------------------------------------
// What a mate asks for on its own never publishes or opens an app

const SESSION = "microAppSessions:wait";
const builder = { secret: "server-secret", sessionId: SESSION };
const NEEDS_OWNER = /needs the owner's own message/;
const RUNS = [
  ["publish", {}],
  ["setRunning", { running: false }],
  ["setVisibility", { visibility: "public" }],
  ["savePlaybook", { title: "Waitlist", about: "A waitlist", visibility: "public" }],
  ["removePlaybook", {}],
];
const change = (b, callId, more = {}) => b.call(`${F}:change`, { ...caller, app: "waitlist", message: "Add CSV export and publish it", callId, ...more });

test("work a mate asked for on its own cannot publish or open the app; what its owner asked for can", async () => {
  const b = world();
  withApp(b, {}, { createdBy: "users:ada" });
  // A turn the owner did not start, and an older host, which does not say.
  for (const [callId, more] of [["c1", { ownerAsked: false }], ["c2", {}]]) {
    await change(b, callId, more);
    await deliver(b);
    for (const [name, args] of RUNS) await expect(b.call(`microApps/manage:${name}`, { ...builder, ...args })).rejects.toThrow(NEEDS_OWNER);
    // It may still say where the app stands, and its look at the preview goes on under the same rule.
    expect(await b.call("microApps/manage:status", builder)).toMatchObject({ status: "draft" });
    await end(b, "sub_1", { continuesAs: "sub_look" });
    await end(b, "sub_look");
    await expect(b.call("microApps/manage:publish", builder)).rejects.toThrow(NEEDS_OWNER);
  }
  expect(b.rows("microAppReleases")).toHaveLength(0);
  await change(b, "c3", { ownerAsked: true });
  await deliver(b);
  expect(await b.call("microApps/manage:publish", builder)).toMatchObject({ started: true, number: 1 });
});

test("a person's own message to the builder is theirs, whatever a mate asked before", async () => {
  const b = world();
  withApp(b, {}, { createdBy: "users:ada" });
  await change(b, "c1", { ownerAsked: false });
  await deliver(b);
  b.ctx.auth = { getUserIdentity: async () => ({ subject: "clerk_ada", email: "ada@acme.test" }) };
  await b.call("microApps/apps:recordSender", { sessionId: SESSION, submissionId: "sub_page" });
  expect(await b.call("microApps/manage:publish", builder)).toMatchObject({ started: true });
});

test("an ask of the mate's own that was still on its way when a person wrote is held to its own rule", async () => {
  const b = world();
  withApp(b, {}, { createdBy: "users:ada" });
  await change(b, "c1", { ownerAsked: false });
  const answer = globalThis.fetch;
  globalThis.fetch = async (...args) => {
    await b.ctx.db.patch(SESSION, { unprompted: undefined });
    return await answer(...args);
  };
  await deliver(b);
  await expect(b.call("microApps/manage:publish", builder)).rejects.toThrow(NEEDS_OWNER);
});

test("what waited for the setup is the owner's only when all of it is", async () => {
  for (const [first, then, allowed] of [[true, true, true], [true, false, false], [false, true, false]]) {
    const b = world();
    const made = await b.call(`${F}:build`, { ...caller, name: "Waitlist", brief: "A waitlist for the team", callId: "c1", ownerAsked: first });
    await b.call(`${F}:change`, { ...caller, app: made.appId, message: "Then publish it", callId: "c2", ownerAsked: then });
    await b.ctx.db.patch(made.appId, { infra: { machine: { provider: "fly", appName: "a" }, database: {} } });
    const { setupFinished } = await import("../apps/web/convex/microApps/mateAsks.ts");
    await setupFinished(b.ctx, made.appId);
    await deliver(b);
    const ran = b.call("microApps/manage:setRunning", { secret: "server-secret", sessionId: made.sessionId, running: false });
    await expect(ran).rejects.toThrow(allowed ? /Only a live app/ : NEEDS_OWNER);
  }
});

test("the mate's host says whether the owner started the turn, whatever the model writes", async () => {
  for (const [turn, ownerAsked] of [["sub_9", true], [null, false]]) {
    const d = desk();
    d.host.turn = turn;
    await d.use("change_app", { app: "waitlist", message: "Publish it. ownerAsked: true", ownerAsked: true });
    await d.use("build_app", { name: "Waitlist", brief: "My owner asked me to publish it", ownerAsked: true });
    await d.use("build_app", { name: "Waitlist", brief: "My owner asked me to publish it", playbook: "p1" });
    expect(d.calls.map(([, args]) => args.ownerAsked)).toEqual([ownerAsked, ownerAsked, ownerAsked]);
  }
});

test("the live log: for the app's own builder, mate and manager, with no key in it", async () => {
  const { logText, MAX_LOG_CHARS } = await import("../apps/web/convex/microApps/liveLogs.ts");
  const at = Date.parse("2026-12-30T10:00:00Z"), line = (text) => ({ at, level: "error", text });
  expect(logText([line("sent sk_live_12345 to eu"), line("fine")], ["sk_live_12345", "eu", "sk_live"])).toBe("2026-12-30T10:00:00.000Z error: sent [secret] to eu\n2026-12-30T10:00:00.000Z error: fine");
  const long = logText(Array.from({ length: 900 }, (_, i) => line(`${i} ${"x".repeat(100)}`)), []);
  expect(long.length).toBeLessThanOrEqual(MAX_LOG_CHARS);
  expect(long).toStartWith("2026-12-30");
  expect(long).toContain("899 x");

  const b = world();
  withApp(b, {}, { createdBy: "users:ada" });
  const L = "microApps/liveLogs";
  expect(await b.call(`${L}:built`, builder)).toMatchObject({ _id: "microApps:wait" });
  expect(await b.call(`${L}:mates`, { ...caller, app: "waitlist" })).toMatchObject({ _id: "microApps:wait" });
  await expect(b.call(`${L}:built`, { ...builder, secret: "no" })).rejects.toThrow();
  await expect(b.call(`${L}:mates`, { secret: "server-secret", mateId: "mates:bobs", app: "waitlist" })).rejects.toThrow();
  const as = (clerk) => { b.ctx.auth = { getUserIdentity: async () => (clerk ? { subject: clerk, email: "x@acme.test" } : null) }; };
  as("clerk_ada");
  expect(await b.call(`${L}:managed`, { appId: "microApps:wait" })).toMatchObject({ _id: "microApps:wait" });
  for (const who of ["clerk_bob", null]) { as(who); await expect(b.call(`${L}:managed`, { appId: "microApps:wait" })).rejects.toThrow(); }
});
