// Mates Cloud in a test run: the app's own cloud code, talking to the stand-in server of its unit tests
// (tests/desktop-cloud-server.mjs) inside the app's main process, so nothing real is ever asked or signed in to.
// `bun run build` first: it makes electron/cloud/clients.cjs, which stands in here for the sources it is made from.
const fs = require("node:fs");
const { registerHooks } = require("node:module");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const settings = require("./cloud-settings.cjs");
const appManage = require("./cloud-app-manage.cjs");
const gateway = require("./gateway.cjs");
const { standInAvatars } = require("./cloud-avatars.cjs");

// The server's file shares a clock with the unit tests, which takes two names from bun's test runner. There is none here, and the clock stays off.
registerHooks({ resolve: (name, from, next) => (name === "bun:test" ? { url: "data:text/javascript,export const beforeAll = () => {}, afterAll = beforeAll;", shortCircuit: true } : next(name, from)) });

// main.cjs takes createCloud as it loads, before the server below is there: so it is replaced at once, and never falls back on the real one.
let uses = null;
const code = require("../electron/cloud/index.cjs"), create = code.createCloud;
code.createCloud = (o) => { if (!uses) throw new Error("The stand-in for Mates Cloud is not there yet."); return create({ ...o, ...uses }); };

async function standInCloud(app) {
  process.env.CLOUD_CLIENTS = "built"; // which the server's file reads
  const { SERVER, standIn } = await import(pathToFileURL(path.join(app, "../../tests/desktop-cloud-server.mjs")).href);
  delete process.env.CLOUD_CLIENTS;
  const server = standIn(), { appServer } = await import(pathToFileURL(path.join(app, "../../tests/desktop-app-server.mjs")).href), local = server.local = appServer(server, path.join(process.env.E2E_DIR, "server")); // apps built on this Mac
  Object.assign(server.db, settings.answers(), appManage.answers(), { "mates/phone:line": { configured: true, needsApproval: false, upgradeUrl: "/settings/billing", eligibility: { ok: true, billing: "stripe" }, line: null }, "mates/phoneRequests:forMate": null, "mates/phone:calls": [] }); // no mate has a number
  // One app that is not published yet, and two of somebody else's, one of them published. The one made in the test begins as on the server: its description waits to be taken once.
  const anApp = (id, more, view) => { server.apps[id] = server.appView(id, { app: more, ...view }); return server.app(id, { mine: true, updatedAt: Date.now(), ...more }); };
  Object.assign(server.db, { "microApps/flag:enabled": true, "microApps/apps:list": [anApp("a1", { name: "Guest list", status: "draft" }, {}), ...[["a3", "Potluck", "live"], ["a4", "Door list", "draft"]].map(([id, name, status]) => anApp(id, { name, status, mine: false, updatedAt: Date.now() - 60_000, url: status === "live" ? "https://potluck.casuro.test" : null }, {}))] });
  const list = (make) => server.set("microApps/apps:list", make(server.db["microApps/apps:list"])), look = () => server.set("microApps/apps:get", server.db["microApps/apps:get"]);
  const became = (id, more) => { Object.assign(server.apps[id].app, more); look(); list((l) => l.map((a) => (a._id === id ? { ...a, ...more, updatedAt: Date.now() } : a))); return null; };
  server.became = became;
  server.gateway = gateway.asked;
  server.lessons = new Map();
  server.mateLinks = new Map();
  /** The builder saved a version: there is something to publish. */
  server.built = (id) => { server.apps[id].session.headCommit = "c1"; look(); };
  const appCalls = {
    create: (a) => { const made = anApp("a2", { name: a.name, status: "draft" }, { session: { pendingPrompt: a.prompt } }); setTimeout(() => list((l) => [made, ...l]), 300); return { appId: "a2", sessionId: "s-a2" }; },
    takePendingPrompt: ({ appId }) => { const { session } = server.apps[appId], text = session.pendingPrompt ?? null; delete session.pendingPrompt; return text; },
    rename: ({ appId, name }) => became(appId, { name }), pause: ({ appId }) => became(appId, { status: "paused" }), resume: ({ appId }) => became(appId, { status: "live" }),
    remove: ({ appId }) => { list((l) => l.filter((a) => a._id !== appId)); delete server.apps[appId]; return null; },
    release: ({ appId }) => { const v = server.apps[appId]; v.releases = [{ _id: "r1", number: 1, commit: "c1", status: "live", createdAt: Date.now(), updatedAt: Date.now() }]; return became(appId, { status: "live", url: "https://bread-orders.casuro.test", liveReleaseId: "r1" }); },
  };
  const avatars = standInAvatars(server);
  // `slow` in cloud.json of the test's folder: how long the server takes to be reached, in milliseconds.
  let slow = 0; try { ({ slow } = JSON.parse(fs.readFileSync(path.join(process.env.E2E_DIR, "cloud.json"), "utf8"))); } catch { /* at once */ }
  if (slow) server.clients.ConvexClient = class extends server.clients.ConvexClient {
    up(is) { if (is && !this.reached) setTimeout(() => { this.reached = true; super.up(true); }, slow); else super.up(is); }
    setAuth(token, told) { super.setAuth((how) => new Promise((r) => setTimeout(r, slow)).then(() => token(how)), told); }
  };
  uses = { server: SERVER, clients: server.clients, fetch: server.fetch, openLink: (url) => server.opened.push(url), pace: { steady: 50, around: 50, checks: [400, 400], tick: 20 } }; // minutes in the app
  // As the real one does it: the new mate's id comes back first, and the list with it in a moment later.
  server.does = (name, args) => {
    if (local.handles(name, args)) return local.does(name, args);
    if (name === "mates/approvals:decide") return void server.set("mates/approvals:pendingForOwner", []);
    if (name === "mates/mac:open") return { baseUrl: "https://casuro.test/api/mac-ai/v1", token: args.model, planner: "mates/mac-planner", quick: "mates/mac-quick", expiresAt: Date.now() + 3_600_000 };
    if (name === "microApps/access:issueHandoff") return gateway.handoff(args);
    const forApp = /^microApps\/(?:apps|releases):(\w+)$/.exec(name)?.[1];
    if (forApp && appCalls[forApp]) return appCalls[forApp](args);
    if (name.startsWith("mates/avatars:")) return avatars(name, args);
    if (name === "mates/index:update") { const { mateId, avatarId, ...to } = args; if (avatarId !== undefined || to.shape) server.wear(mateId, avatarId ?? null); return void server.set("mates/index:list", server.db["mates/index:list"].map((m) => (m._id === mateId ? { ...m, ...to } : m))); }
    if (name === "mates/index:remove") return void server.set("mates/index:list", server.db["mates/index:list"].filter((m) => m._id !== args.mateId));
    if (name !== "mates/index:create") return appManage.change(server, name, args) ?? settings.change(server, name, args) ?? null;
    if (server.noMore) throw new Error(server.noMore);
    const { name: called, instructions, shape, model, thinkingLevel } = args, id = `made-${server.calls.length}`, made = server.mate(id, { name: called, instructions, shape, model, thinkingLevel, avatar: args.avatarId ? server.wornAs(args.avatarId) : null, ...(server.access ? { approval: args.approval ?? "ask" } : {}) });
    setTimeout(() => server.set("mates/index:list", [...server.db["mates/index:list"], made]), 400);
    return id;
  };
  // The real one is still there after the app was closed. This one goes with it, except for what `keeps` put aside: its mates and what was said.
  const aside = path.join(process.env.E2E_DIR, "server.json");
  server.keeps = () => fs.writeFileSync(aside, JSON.stringify({ mates: server.db["mates/index:list"], chats: server.chats, access: server.access, macs: server.macs, clientIds: server.clientIds, macChat: server.macChat }));
  try { const was = JSON.parse(fs.readFileSync(aside, "utf8")); server.db["mates/index:list"] = was.mates; Object.assign(server.chats, was.chats); Object.assign(server.macs, was.macs); Object.assign(server.clientIds, was.clientIds); server.macChat = was.macChat; server.access = was.access; fs.rmSync(aside); } catch { /* nothing was put aside */ }
  /** Whether the server has the setting for what a mate may do without asking. */
  server.knowsAccess = (on) => { server.access = on; server.set("mates/index:list", server.db["mates/index:list"].map(({ approval, ...m }) => (on ? { ...m, approval: approval ?? "ask" } : m))); };
  return server;
}

module.exports = { standInCloud };
