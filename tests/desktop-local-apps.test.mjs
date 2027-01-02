import { expect, setDefaultTimeout, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { appServer } from "./desktop-app-server.mjs";
import { able, copied, gitKit, standInKit, standInProjects } from "./desktop-app-tools.cjs";
import { SERVER, standIn, until } from "./desktop-cloud-server.mjs";

// The apps of the window, on this Mac and in Casuro, as main.cjs joins them. Real git, the real builder, sync and cloud code; the agent, the tools, the
// previews and the server are stand-ins.

setDefaultTimeout(40_000);
const require = createRequire(import.meta.url), electron = path.resolve(import.meta.dir, "../apps/desktop/electron");
const load = (name) => require(path.join(electron, name));
const { createLocalApps } = load("local-apps/index.cjs"), { createBuilder } = load("local-apps/builder.cjs"), { createGit } = load("local-apps/git.cjs"), { createDoor } = load("tools.cjs"), { createBackends } = load("backends.cjs"), { createCloud } = load("cloud/index.cjs");
const git = copied(createGit({ kit: gitKit }));
const secrets = { encrypt: (t) => Buffer.from(t).toString("base64"), decrypt: (kept) => Buffer.from(kept, "base64").toString() };
const quiet = (ms = 60) => new Promise((r) => setTimeout(r, ms));

const writes = (file, text, said = "It is there.") => async ({ tool, say }) => { await tool("write_file", { path: file, text }); await tool("check", {}); await tool("finish", { done: said }); say(said); };
/** One person's world: their Mac, their server, and what the stand-ins heard. Each test has its own, so they run side by side. */
function world() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mates-local-")), s = standIn(), w = appServer(s, path.join(root, "server")), m = {};
  const on = { tools: true, plans: { claude: true, codex: true } }, plays = [], runs = [], heard = [], opened = [], notices = [];
  s.db["microApps/flag:enabled"] = true; w.creates = true; s.does = (name, args) => (w.handles(name, args) ? w.does(name, args) : null);

  /** The app on its data: `m`. Called again after `close`, it is a restart. */
  function start() {
    const dir = path.join(root, "apps"), kit = standInKit({ had: () => on.tools }), projects = standInProjects({ dir: path.join(dir, "code"), git, picture: async () => Buffer.from("picture") }), { folder } = projects;
    let b = null;
    const agent = (name) => ({ forget: async () => [], run({ tools, onEvent, ...o }) {
      const at = { stopped: false }; runs.push({ name, ...o });
      const tool = async (called, args) => { const res = await fetch(tools.url, { method: "POST", headers: { authorization: `Bearer ${tools.token}` }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: called, arguments: args } }) }), { result } = JSON.parse((await res.text()).split("data: ")[1]); if (result.isError) throw new Error(result.content[0].text); return result.content; };
      (async () => { onEvent({ kind: "session", id: o.session || `s${runs.length}` }); try { await (plays.shift() ?? (async ({ say }) => say("Done.")))({ tool, say: (text) => onEvent({ kind: "text", text }) }); onEvent({ kind: "done" }); } catch (e) { onEvent({ kind: "done", ...(at.stopped ? { stopped: true } : { error: e.message }) }); } })();
      return { stop() { at.stopped = true; at.stop?.(); } };
    } });
    const changed = () => { if (changed.is) return; changed.is = true; setImmediate(() => { changed.is = false; b?.state(); }); };
    const tell = (channel) => (...a) => b?.tell("cloud", channel, ...a), send = (...a) => heard.push(a);
    const cloud = createCloud({ dir: path.join(root, "cloud"), secrets, server: SERVER, clients: s.clients, fetch: s.fetch, settle: 10, lostAfter: 200, locale: "en-GB", openLink: (url) => s.opened.push(url), on: { state: changed, app: tell("on:app"), item: tell("on:item"), cleared: tell("on:cleared"), appSettings: tell("on:appSettings") } });
    const agents = { claude: agent("claude"), codex: agent("codex"), cloud: agent("cloud") };
    const apps = createLocalApps({ dir, kit, git, projects, cloud, ready: (a) => on.plans[a], send, changed, notify: (n) => notices.push(n), openFolder: async (d) => opened.push(d), soonest: 20, makeBuilder: (its) => createBuilder({ dir: path.join(dir, "chats"), projects, git, agents, createDoor, ...its }) });
    b = createBackends({ mac: { has: () => false, state: () => ({ mates: [], needs: [], can: {} }) }, cloud, apps, preview: { closeAll() {}, close() {} }, send, changed });
    cloud.start(); apps.start(); b.state();
    const h = (name) => (...args) => b.handlers[`apps.${name}`](...args);
    Object.assign(m, {
      start, cloud, apps, kit: kit.is, folder, api: Object.fromEntries(["create", "get", "chat", "send", "stop", "publish", "setHost", "setRuns", "rename", "remove", "openFolder", "getKit", "answer", "cover", "openWeb"].map((n) => [n, h(n)])), settings: (name, ...a) => b.handlers[`appSettings.${name}`](...a),
      rows: () => b.state().apps, row: (id) => b.state().apps.find((r) => r.id === id), async close() { await apps.close(); await cloud.close(); },
      async signIn() { const n = s.opened.length, done = cloud.signIn(); await until(() => s.opened.length > n, "the browser"); cloud.openUrl(s.back()); await done; await until(() => cloud.state().link === "ready" && cloud.state().account.admin !== undefined && cloud.state().apps, "the cloud"); await quiet(); },
      said: async (id) => (await b.handlers["apps.chat"](id)).map((i) => `${i.kind}${i.queued ? " (waits)" : ""}: ${i.text}`),
      /** Nothing is under way for it any more. */
      still: (id) => until(async () => { const r = m.row(id); if (r?.doing || apps.working()) return false; await quiet(30); return !m.row(id)?.doing && !apps.working(); }, "it to be still"),
    });
  }
  const make = async (more = {}) => { plays.push(writes("src/app/page.tsx", "one\ntwo\nthree\nfour\n")); const id = await m.api.create({ prompt: "A guest list", host: "dynamic", runs: { on: "claude" }, ...more }); await m.still(id); return id; };
  const restart = async () => { await m.close(); start(); await quiet(); };
  /** A version somebody saved elsewhere. */
  async function elsewhere(a, file, text, message = "Made elsewhere") {
    const at = path.join(root, `other-${Math.random().toString(36).slice(2)}`), kept = path.join(root, "server", `${a.id}-kept`);
    if (a.head) await git.clone(at, kept, a.head); else { fs.mkdirSync(at, { recursive: true }); fs.writeFileSync(path.join(at, "package.json"), "{}\n"); await git.init(at); }
    fs.mkdirSync(path.dirname(path.join(at, file)), { recursive: true });
    fs.writeFileSync(path.join(at, file), text);
    const { sha } = await git.commit(at, { message });
    await git.bundle(at, path.join(at, "all.bundle"));
    w.saved(a, sha, path.join(at, "all.bundle"));
    return sha;
  }
  const read = (id, file) => fs.readFileSync(path.join(m.folder(id), file), "utf8");

  start();
  return { root, s, w, m, on, plays, runs, heard, opened, notices, make, restart, elsewhere, read };
}
const it = (name, act) => test.concurrent.skipIf(!able)(name, async () => {
  const its = world();
  try { await act(its); } finally { await its.m.close(); fs.rmSync(its.root, { recursive: true, force: true }); }
});

it("signed out, an app is made, built, looked at and renamed here, and nothing asks for an account", async ({ m, opened, notices, make, restart }) => {
  expect(m.rows()).toEqual([]);
  const id = await make();
  expect(m.row(id)).toMatchObject({ name: "Guest list", host: "dynamic", where: "mac", status: "ready", unread: true, mine: true, url: null });
  expect(await m.api.get(id)).toMatchObject({ preview: "ready", canPublish: true, version: null, runs: { on: "claude" }, kit: null, folder: m.folder(id) });
  expect(await m.said(id)).toEqual(["user: A guest list", "step: Updated the app: page.tsx", "step: Checked the app", "mate: It is there.", "step: Saved a version"]);
  await m.api.rename(id, "Guests");
  await m.api.openFolder(id);
  expect(opened).toEqual([m.folder(id)]);
  expect(notices).toEqual([{ appId: id, title: "Guest list", body: "It is there.", kind: "done" }]);
  expect(await m.api.cover(id)).toStartWith("data:image/jpeg;base64,");
  await expect(m.api.publish(id)).rejects.toThrow("Sign in to Mates Cloud first.");
  await expect(m.api.setHost(id, "cloud")).rejects.toThrow("Sign in to Mates Cloud first.");
  await expect(m.settings("saveSecret", id, { name: "KEY", preview: "x" })).rejects.toThrow("Sign in");
  expect(m.row(id).host).toBe("dynamic");
  expect(await m.settings("open", id)).toMatchObject({ name: "Guests", github: null, versions: [{ title: "A guest list", canRestore: false }] });
  await restart();
  expect(m.row(id)).toMatchObject({ name: "Guests", where: "mac" });
  expect((await m.said(id)).length).toBe(5);
});

it("without the tools it waits with its message, and goes on by itself once they are there", async ({ m, on, plays, runs, heard, restart }) => {
  on.tools = false; m.kit({ is: "none" });
  plays.push(writes("src/app/page.tsx", "x\n"));
  const id = await m.api.create({ prompt: "A guest list", host: "mac", runs: { on: "codex", model: "gpt" } });
  await quiet();
  expect(await m.api.get(id)).toMatchObject({ kit: { is: "none" }, preview: "building", folder: null });
  expect(m.row(id)).toMatchObject({ status: "waiting", doing: "Waiting for you" });
  expect(await m.said(id)).toEqual(["user (waits): A guest list"]);
  m.kit({ is: "downloading", done: 1, total: 2 });
  expect(heard.filter(([c]) => c === "on:app").at(-1)[2].kit).toEqual({ is: "downloading", done: 1, total: 2 });
  expect(m.row(id)).toMatchObject({ status: "building", doing: "Downloading its tools" });
  await restart();
  expect(await m.said(id)).toEqual(["user (waits): A guest list"]);
  await m.api.getKit();
  await until(() => runs.length, "the builder");
  await m.still(id);
  expect(runs[0]).toMatchObject({ name: "codex" });
  expect((await m.said(id)).filter((l) => l.startsWith("user"))).toEqual(["user: A guest list"]);
});

it("made signed out: the first publishing gives it its place, once, and puts live what is here", async ({ s, w, m, make }) => {
  const id = await make();
  await m.signIn();
  await quiet();
  expect(w.apps.size).toBe(0);
  fs.writeFileSync(path.join(m.folder(id), "by-hand"), "mine\n");
  await m.api.publish(id);
  expect(w.apps.size).toBe(1);
  const [a] = w.apps.values();
  expect(a.releases.map((r) => r.commit)).toEqual([await git.head(m.folder(id))]);
  expect(s.called("microApps/releases:release")[0]).toMatchObject({ expectedCommit: a.head });
  await until(() => m.row(id).status === "live");
  expect(m.rows().length).toBe(1);
  expect(await m.api.get(id)).toMatchObject({ version: 1, canPublish: false });
  await m.api.send(id, "Another");
  await m.still(id);
  expect(w.apps.size).toBe(1);
});

it("made signed in and free to be anywhere, it is in Mates after its first turn, with its picture; one of this Mac alone is not", async ({ w, m, make }) => {
  await m.signIn();
  const id = await make(), only = await make({ host: "mac" });
  await until(() => w.covers.length, "its cover");
  expect([...w.apps.values()].map((a) => [a.clientId, a.head])).toEqual([[id, await git.head(m.folder(id))]]);
  expect(w.saves[0]).toMatchObject({ appId: w.saves[0].appId, parent: null, message: expect.stringContaining("A guest list") });
  expect(m.rows().map((r) => r.id).toSorted()).toEqual([id, only].toSorted());
  expect(m.rows().every((r) => r.where === "mac")).toBe(true);
});

it("to the cloud and back: the work and the chat go along, and each side is told what it missed", async ({ s, w, m, runs, make, elsewhere, read }) => {
  await m.signIn();
  const id = await make(), [a] = w.apps.values(), chat = `s-${a.id}`;
  await m.api.get(id);
  await m.api.setHost(id, "cloud");
  expect(m.row(id)).toMatchObject({ id, where: "cloud" });
  expect(m.rows().length).toBe(1);
  expect(await m.api.get(id)).toMatchObject({ folder: null, kit: null });
  await m.api.send(id, "Add colours");
  await until(() => s.chats[chat]?.sends.length);
  expect(s.chats[chat].sends[0].body).toStartWith("Add colours");
  expect(s.chats[chat].sends[0].body).toContain("A guest list");
  await elsewhere(a, "colours", "red\n");
  s.chat.answer(chat, s.chats[chat].sends[0].submissionId, "Now in red.");
  s.chat.end(chat, s.chats[chat].sends[0].submissionId);
  await until(async () => (await m.said(id)).includes("mate: Now in red."));
  await m.still(id);
  await expect(m.api.setRuns(id, { on: "codex" })).rejects.toThrow("Change its host first.");
  await m.api.setHost(id, "dynamic");
  await m.api.setRuns(id, { on: "codex" });
  expect(m.row(id).where).toBe("mac");
  expect(read(id, "colours")).toBe("red\n");
  await m.api.send(id, "Make it blue");
  await m.still(id);
  expect(runs.at(-1).name).toBe("codex");
  expect(runs.at(-1).prompt).toContain("Now in red.");
  expect(runs.at(-1).prompt).toEndWith("Make it blue");
  const said = (await m.said(id)).filter((l) => !l.startsWith("step"));
  expect(said).toEqual(["user: A guest list", "mate: It is there.", "note: Now on Mates", "user: Add colours", "mate: Now in red.", "note: Now on Codex", "user: Make it blue", "mate: Done."]);
});

it("its model does not depend on where it is: Mates' build here too, stay chosen over a move, and there is always one", async ({ m, on, runs, make }) => {
  await m.signIn();
  const id = await make(), model = { on: "cloud", model: "m/a" };
  await m.api.setRuns(id, model);
  expect([m.row(id).where, (await m.api.get(id)).runs]).toEqual(["mac", model]);
  await m.api.send(id, "Go on"); await m.still(id);
  expect(runs.at(-1).name).toBe("cloud");
  await m.api.setHost(id, "cloud");
  await until(async () => (await m.api.get(id)).runs?.model === "m/a", "the model there");
  on.tools = false; await m.close(); m.start(); await quiet();
  await until(() => m.row(id)?.where === "cloud" && m.cloud.state().link === "ready"); await m.api.get(id);
  await m.api.setHost(id, "mac");
  expect(m.row(id)).toMatchObject({ host: "mac", where: "cloud", going: "mac" });
  expect(await m.api.get(id)).toMatchObject({ runs: model, kit: { is: "none" } });
  on.tools = true; await m.close(); m.start(); await quiet();
  await until(() => m.row(id)?.where === "mac", "the move");
  expect(m.row(id).going).toBeUndefined();
  expect((await m.api.get(id)).runs).toEqual(model);
  const other = await make({ host: "mac", runs: model });
  expect([m.row(other).where, runs.at(-1).name]).toEqual(["mac", "cloud"]);
});

it("after a restart without a connection, all that was said on both sides is there", async ({ s, w, m, make }) => {
  await m.signIn();
  const id = await make(), [a] = w.apps.values(), chat = `s-${a.id}`;
  await m.api.setHost(id, "cloud");
  await m.api.send(id, "Add colours");
  await until(() => s.chats[chat]?.sends.length);
  s.chat.answer(chat, s.chats[chat].sends[0].submissionId, "Now in red."); s.chat.end(chat, s.chats[chat].sends[0].submissionId);
  await until(async () => (await m.said(id)).includes("mate: Now in red."));
  const before = await m.said(id);
  await m.close(); s.reach(false); m.start(); await quiet();
  expect(m.row(id)).toMatchObject({ where: "cloud" });
  expect(await m.said(id)).toEqual(before);
  s.reach(true);
});

it("switched in the middle of a turn: the turn ends here, its work goes along, and what is written meanwhile is read there", async ({ s, w, m, plays, make, read }) => {
  await m.signIn();
  let go; const gate = new Promise((r) => { go = r; }), id = await make(), [a] = w.apps.values();
  plays.push(async (x) => { await x.tool("write_file", { path: "late", text: "still\n" }); await gate; x.say("Finished here."); });
  await m.api.send(id, "Something long");
  await until(() => fs.existsSync(path.join(m.folder(id), "late")));
  await m.api.setHost(id, "cloud");
  expect(m.row(id)).toMatchObject({ where: "mac", status: "building", host: "cloud" });
  await m.api.send(id, "And this");
  expect((await m.said(id)).at(-1)).toBe("user (waits): And this");
  expect(s.chats[`s-${a.id}`]?.sends ?? []).toEqual([]);
  go();
  await until(() => m.row(id).where === "cloud" && s.chats[`s-${a.id}`]?.sends.length, "the move");
  expect(a.head).toBe(await git.head(m.folder(id)));
  expect(read(id, "late")).toBe("still\n");
  expect(a.host).toBe("cloud");
  expect(s.chats[`s-${a.id}`].sends[0].body).toContain("Finished here.");
});

it("closed in the middle of a move, it goes on with it at the next start", async ({ w, m, make, restart }) => {
  await m.signIn();
  const id = await make(), [a] = w.apps.values();
  fs.writeFileSync(path.join(m.folder(id), "by-hand"), "mine\n");
  let hung = false;
  w.after = async (what) => { if (what === "upload" && !hung) { hung = true; await new Promise(() => {}); } };
  void m.api.setHost(id, "cloud").catch(() => {});
  await until(() => hung);
  await restart();
  await until(() => m.row(id)?.where === "cloud", "the move");
  expect(a.head).toBe(await git.head(m.folder(id)));
  expect(m.rows().length).toBe(1);
});

it("an app of the cloud comes here when it is first opened, as its newest version, and is one row", async ({ w, m, elsewhere, read }) => {
  const a = w.add({ name: "Orders" });
  await elsewhere(a, "page", "there\n");
  await m.signIn();
  expect(m.row(a.id)).toMatchObject({ where: "cloud", host: "dynamic" });
  await m.api.get(a.id);
  await until(() => m.row(a.id).where === "mac", "it to come");
  expect(read(a.id, "page")).toBe("there\n");
  expect(m.rows().length).toBe(1);
  // Somebody saves a newer one while it is open.
  await m.still(a.id);
  await elsewhere(a, "page", "newer\n");
  await until(() => { try { return read(a.id, "page") === "newer\n"; } catch { return false; } }, "the newer version");
});

it("one that needs what only the cloud has stays there and says so once; one put there by its owner stays without a word", async ({ w, m, elsewhere }) => {
  const a = w.add({ name: "Orders" });
  await elsewhere(a, "needs", "secrets");
  await m.signIn();
  await m.api.get(a.id);
  await until(async () => (await m.said(a.id)).length, "why");
  await m.still(a.id);
  await m.api.get(a.id); await quiet(100);
  expect(await m.said(a.id)).toEqual(["note: This app stays in Mates Cloud. Its preview needs its secrets, which this Mac does not have."]);
  expect(m.row(a.id).where).toBe("cloud");
  await expect(m.api.setRuns(a.id, { on: "claude" })).rejects.toThrow("stays in Mates Cloud");
  const id = await m.api.create({ prompt: "Bread", host: "dynamic", runs: { on: "cloud" } }), b = w.apps.get(id);
  await elsewhere(b, "page", "x\n");
  await m.api.get(id); await quiet(100);
  expect(m.row(id).where).toBe("cloud");
});

it("without a plan on this Mac, or once it needs the cloud, a free one goes on there; one of this Mac stays", async ({ m, on, plays, runs, make }) => {
  await m.signIn();
  const id = await make(), only = await make({ host: "mac" });
  on.plans = { claude: false, codex: false };
  await m.api.send(id, "Go on");
  await until(() => m.row(id).where === "cloud");
  on.plans = { claude: false, codex: true };
  await m.api.send(only, "Go on");
  await m.still(only);
  expect([m.row(only).where, runs.at(-1).name]).toEqual(["mac", "codex"]);
  on.plans = { claude: true, codex: true };
  const third = await make();
  plays.push(writes("needs", "ai"));
  await m.api.send(third, "Add an assistant");
  await until(() => m.row(third).where === "cloud");
  expect(await m.said(third)).toContain("note: Its preview needs AI, which only Mates Cloud has.");
});

it("away for days, the turns are kept here and go up when Mates is back", async ({ s, w, m, plays, make, read }) => {
  await m.signIn();
  const id = await make(), [a] = w.apps.values(), { length } = w.saves;
  s.reach(false);
  await until(() => m.cloud.state().link !== "ready");
  for (const n of [1, 2]) { plays.push(writes("page", `day ${n}\n`)); await m.api.send(id, `Day ${n}`); await until(() => fs.existsSync(path.join(m.folder(id), "page")) && read(id, "page") === `day ${n}\n`); await until(() => !m.row(id).doing); }
  expect(m.row(id).where).toBe("mac");
  await expect(m.api.setHost(id, "cloud")).rejects.toThrow("cannot be reached");
  s.reach(true);
  await until(async () => a.head === (await git.head(m.folder(id))), "the save");
  expect(w.saves.length).toBe(length + 1);
});

it("begun on both sides before either was saved, both are kept and it goes on being saved", async ({ w, m, make, elsewhere, read }) => {
  w.check = () => "Not this one.";
  await m.signIn();
  const id = await make(), [a] = w.apps.values();
  expect(a.head).toBe(null);
  await elsewhere(a, "page", "there\n");
  w.check = () => null;
  await m.api.send(id, "Go on"); await m.still(id);
  await until(async () => a.head === (await git.head(m.folder(id))), "the save");
  expect(read(id, "page")).toBe("there\n");
  expect(read(id, "src/app/page.tsx")).toContain("four");
});

it("with nothing but the starter here, the cloud's first version is taken as it is", async ({ root, w, m, make, elsewhere }) => {
  w.check = () => "Not this one.";
  await m.signIn();
  const id = await make(), [a] = w.apps.values(), first = (await git.log(m.folder(id))).at(-1).sha, at = path.join(root, "bare");
  fs.mkdirSync(at); fs.writeFileSync(path.join(at, "package.json"), "{ }\n"); await git.init(at);
  const head = await elsewhere(a, "page", "there\n");
  await git.fetch(at, path.join(root, "server", `${a.id}-kept`));
  expect(first).not.toBe(head);
  expect(await git.merge(at, head)).toEqual({ merged: true, sha: head });
  expect(fs.readFileSync(path.join(at, "page"), "utf8")).toBe("there\n");
});

it("a mate publishes it and hears how that goes", async ({ m, make }) => {
  await m.signIn();
  const id = await make(), out = await m.apps.forMates.publish(id);
  expect(await until(() => m.apps.forMates.release(id, out), "the release")).toMatchObject({ version: 1, failed: null, isPrivate: true });
});

it("a newer version is looked at here before it is published", async ({ s, w, m, heard, make, elsewhere, read }) => {
  await m.signIn();
  const id = await make(), [a] = w.apps.values();
  s.tell = () => {}; // this Mac has not heard of it yet
  await elsewhere(a, "page", "there\n");
  await expect(m.api.publish(id)).rejects.toThrow("Look at it, then publish");
  expect([a.releases.length, read(id, "page")]).toEqual([0, "there\n"]);
  await m.api.publish(id);
  expect(a.releases[0].commit).toBe(await git.head(m.folder(id)));
});

it("deleted on the server: what was made here stays here, and one that only came for a visit goes", async ({ w, m, make, elsewhere, read }) => {
  const a = w.add({ name: "Orders" });
  await elsewhere(a, "page", "there\n");
  await m.signIn();
  const id = await make(), mine = [...w.apps.values()].find((x) => x.clientId === id);
  await m.api.get(a.id);
  await until(() => m.row(a.id).where === "mac"); await m.still(a.id); await m.still(id);
  for (const x of [a, mine]) { x.deleted = true; w.tell(x); }
  await until(async () => !m.row(a.id) && (await m.said(id)).at(-1).startsWith("note: This app was deleted"), "both");
  expect(fs.existsSync(m.folder(a.id))).toBe(false);
  expect(read(id, "src/app/page.tsx")).toContain("four");
  await quiet(100);
  expect(w.apps.size).toBe(2); // not put back by itself
  await m.api.publish(id);
  expect([...w.apps.values()].filter((x) => !x.deleted).length).toBe(1);
});

it("signed in as someone else: what came from Mates is not theirs to see, what was made here stays, and nothing of it goes to them", async ({ s, w, m, make, elsewhere }) => {
  const a = w.add({ name: "Orders" });
  await elsewhere(a, "page", "there\n");
  await m.signIn();
  const id = await make();
  await m.api.get(a.id);
  await until(() => m.row(a.id).where === "mac"); await m.still(a.id);
  await m.cloud.signOut();
  await until(() => m.cloud.state().link === "ended");
  expect(m.rows().map((r) => r.id).toSorted()).toEqual([a.id, id].toSorted());
  s.person = { ...s.person, id: "user_2", first_name: "Ben" }; s.set("microApps/apps:list", []);
  await m.signIn();
  expect(m.rows().map((r) => r.id)).toEqual([id]);
  const { length } = w.saves;
  await m.api.send(id, "Go on"); await m.still(id);
  await expect(m.api.publish(id)).rejects.toThrow("another account");
  expect(w.saves.length).toBe(length);
});

it("its settings: versions of the folder with a way back, and the first secret gives it its place", async ({ s, w, m, plays, make, read }) => {
  await m.signIn();
  const id = await make({ host: "mac" });
  plays.push(writes("src/app/page.tsx", "worse\n"));
  await m.api.send(id, "Change it"); await m.still(id);
  const { versions, github } = await m.settings("open", id);
  expect(versions.map((v) => [v.title, v.canRestore])).toEqual([["Change it", false], ["A guest list", true]]);
  expect(github).toMatchObject({ step: "idle" });
  await m.settings("restore", id, versions[1].commit);
  expect(read(id, "src/app/page.tsx")).toContain("four");
  expect((await m.settings("open", id)).versions.length).toBe(3);
  expect(w.apps.size).toBe(0);
  await m.settings("saveSecret", id, { name: "API_KEY", preview: "x" });
  expect(w.apps.size).toBe(1);
  expect(s.called("microApps/secrets:setSecret")[0]).toMatchObject({ appId: [...w.apps.keys()][0], name: "API_KEY" });
});

it("removed, it is gone on both sides", async ({ w, m, make }) => {
  await m.signIn();
  const id = await make();
  await m.api.remove(id);
  expect(m.rows()).toEqual([]);
  expect(fs.existsSync(m.folder(id))).toBe(false);
  expect([...w.apps.values()].every((a) => a.deleted)).toBe(true);
});

it("its preview: stopped by the person it stays so, until they start it", async ({ m, make }) => {
  const id = await make({ host: "mac" }), { view } = m.apps;
  expect(await view.open(id)).toMatchObject({ local: true });
  expect(await view.usage(id)).toEqual({ memory: 300e6, cpu: 4 });
  await view.stop(id);
  expect((await m.api.get(id)).preview).toBe("stopped");
  expect(await view.usage(id)).toBe(null);
  await expect(view.open(id)).rejects.toThrow("The preview is stopped.");
  await view.start(id);
  expect((await m.api.get(id)).preview).toBe("ready");
  await expect(view.stop("other")).rejects.toThrow("not on this Mac");
});

it("its builder publishes it, says where it stands and reads what it prints there", async ({ s, w, m, plays, make }) => {
  const { does } = s;
  s.does = (name, args) => (name === "microApps/liveLogs:forManager" ? { log: `error: ${args.appId} has no visitor` } : does(name, args));
  s.db["microApps/publicApps:launchState"] = () => ({ visibility: "public", launch: null, takenDown: null, published: true });
  await m.signIn();
  const id = await make(), seen = {}, ask = async (words, play) => { plays.push(play); await m.api.send(id, words); await m.still(id); };
  await ask("Say where it stands", async ({ tool }) => { seen.before = JSON.parse((await tool("app_status", {}))[0].text); seen.none = await tool("app_logs", {}).catch((e) => e.message); });
  expect(seen.before).toMatchObject({ is: "not published", version: null });
  expect(seen.none).toContain("not published yet");
  await ask("Change it and publish it", async ({ tool }) => { await tool("write_file", { path: "page", text: "new\n" }); await tool("check", {}); await tool("publish_app", {}); await tool("finish", { done: "Changed." }); });
  const [a] = w.apps.values();
  expect(a.releases.map((r) => r.commit)).toEqual([await git.head(m.folder(id))]);
  expect(await m.said(id)).toContain("note: Publishing. It takes a few minutes.");
  await until(() => m.row(id).status === "live");
  await ask("What is wrong?", async ({ tool }) => { seen.after = JSON.parse((await tool("app_status", {}))[0].text); seen.log = (await tool("app_logs", {}))[0].text; await tool("publish_app", {}); });
  expect(seen.after).toMatchObject({ is: "live", version: 1, whoCanOpen: "public", unpublishedChanges: false });
  expect(seen.log).toBe(`error: ${a.id} has no visitor`);
  expect(await m.said(id)).toContain("note: The newest version is live already.");
  expect(a.releases.length).toBe(1);
  expect(await m.apps.forMates.logs(id)).toBe(seen.log);
  await ask("Pause it", async ({ tool }) => { await tool("set_app_running", { running: false }); });
  expect(a.status).toBe("paused");
});
