import { afterEach, beforeEach, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

// Work on an app never gets lost between a Mac and Casuro. Real git and real bundles; the server is a stand-in with localWork.ts's rules.

const require = createRequire(import.meta.url), electron = path.resolve(import.meta.dir, "../apps/desktop/electron/local-apps");
const { createSync } = require(path.join(electron, "sync.cjs")), { createGit } = require(path.join(electron, "git.cjs"));
const TOOLS = "/Library/Developer/CommandLineTools/usr", here = fs.existsSync(`${TOOLS}/bin/git`) && fs.existsSync("/usr/bin/sandbox-exec");
const it = test.skipIf(!here);
const git = createGit({ kit: { paths: () => ({ git: `${TOOLS}/bin/git`, gitCore: `${TOOLS}/libexec/git-core` }) } });
const ADA = { server: "casuro", person: "ada" }, BEN = { server: "casuro", person: "ben" };
const no = (code, text = code) => Object.assign(new Error(text), { code });
const gate = () => { let open; const shut = new Promise((r) => { open = r; }); return { shut, open }; };

let root;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), "mates-sync-")); });
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

/** Casuro, as far as an app's saved history goes. */
function casuro() {
  const s = { apps: new Map(), made: 0, saves: 0, last: 0, check: () => null, after: async () => {} };
  const kept = (n) => path.join(root, `kept-${n}.bundle`);
  s.of = (device, me = { online: true, by: ADA, admin: true }) => ({
    me,
    ready: () => Boolean(me.online && me.by), who: () => me.by && { org: "org", admin: me.admin, by: me.by },
    async create({ clientId, name }) {
      if (!me.online) throw no("offline");
      const there = [...s.apps.values()].find((a) => a.clientId === clientId && a.by === me.by.person);
      if (there?.deleted) throw new Error("This app was removed.");
      const a = there || { id: `cloud${++s.made}`, clientId, name, by: me.by.person, head: null, bundle: null, history: [], claim: null };
      s.apps.set(a.id, a);
      await s.after("create");
      return { appId: a.id };
    },
    find(id) { if (!me.online) throw no("offline"); const a = s.apps.get(id); return a && !a.deleted && a.by === me.by.person ? a : null; },
    async head(id) { const a = this.find(id); return a && { commit: a.head, bundleUrl: a.bundle }; },
    async claim(id) { const a = this.find(id); if (!a) return { refused: "gone" }; if (a.claim && a.claim !== device) return { refused: "busy", by: a.claim, until: 0 }; a.claim = device; return { ok: true, head: a.head }; },
    async renew(id) { return this.claim(id); },
    async release(id) { const a = this.find(id); if (a?.claim === device) a.claim = null; },
    async download(url, file) { if (!me.online) throw no("offline"); fs.copyFileSync(url, file); },
    async save({ appId, parent, commit, message, file }) {
      const a = this.find(appId);
      if (!a) return { refused: "gone" };
      if (a.history.includes(commit)) return { ok: true, head: a.head };
      if (a.claim && a.claim !== device) return { refused: "busy", by: a.claim, until: 0 };
      if (parent !== a.head) return { refused: "moved", head: a.head };
      const up = kept(++s.last);
      fs.copyFileSync(file, up);
      await s.after("upload");
      if (!me.online) throw no("offline");
      const why = s.check(message);
      if (why) return { refused: "check", why };
      if (parent !== a.head) return { refused: "moved", head: a.head };
      Object.assign(a, { head: commit, bundle: up }); a.history.push(commit); s.saves++;
      await s.after("save");
      return { ok: true, head: commit };
    },
  });
  return s;
}

/** A Mac: its folders, its sync and what its builder makes of a conflict. */
function mac(server, name) {
  const dir = path.join(root, name), m = { dir, checks: [], solved: [], gone: [], ready: [], server };
  const folder = (id) => path.join(dir, "apps", id, "code");
  m.at = folder;
  m.projects = {
    folder, has: (id) => fs.existsSync(path.join(folder(id), "package.json")),
    async fromBundle(id, file, commit) { return { sha: await git.clone(folder(id), file, commit) }; },
    ready: async (id) => { m.ready.push(id); }, check: async () => m.checks.shift() || { ok: true, log: "" },
  };
  m.solve = async () => false;
  m.make = () => (m.sync = createSync({ dir, git, projects: m.projects, server, solve: async (id, about) => { m.solved.push(about); return m.solve(id, about); }, gone: (r) => { m.gone.push(r.id); r.cloud = null; r.base = null; } }));
  m.make();
  m.write = (r, file, text) => { fs.mkdirSync(path.dirname(path.join(folder(r.id), file)), { recursive: true }); fs.writeFileSync(path.join(folder(r.id), file), text); };
  m.read = (r, file) => { try { return fs.readFileSync(path.join(folder(r.id), file), "utf8"); } catch { return null; } };
  /** What the builder does in a turn. */
  m.turn = async (r, act, how) => { await m.sync.before(r); await act(); await git.commit(folder(r.id), { message: "A turn" }); await m.sync.after(r, how); };
  m.start = async (id = "one") => { const r = { id, name: "App" }; m.write(r, "package.json", "{}\n"); m.write(r, "page", "one\ntwo\nthree\n"); await git.init(folder(id)); return r; };
  m.open = (cloud) => ({ id: cloud, name: "App", cloud, org: "org", by: ADA, base: null });
  m.words = async (r) => (await git.log(folder(r.id))).map((c) => c.message);
  return m;
}

it("an app goes to Mates in one place, and opens on another Mac as its newest version", async () => {
  const c = casuro(), a = mac(c.of("a"), "a"), b = mac(c.of("b"), "b"), r = await a.start();
  await Promise.all([a.sync.place(r), a.sync.place(r)]);
  await a.sync.place(r);
  expect(c.made).toBe(1);
  await a.sync.send(r);
  expect(await a.sync.unsent(r)).toBe(false);
  const its = b.open(r.cloud);
  await b.sync.take(its);
  expect(b.read(its, "page")).toBe("one\ntwo\nthree\n");
  expect(its.base).toBe(r.base);
  expect(fs.readdirSync(path.join(a.dir, "bundles"))).toEqual([]);
});

it("a place that was asked for and never answered is not asked for twice", async () => {
  const c = casuro(), a = mac(c.of("a"), "a"), r = await a.start();
  c.after = async () => { throw no("offline"); };
  await expect(a.sync.place(r)).rejects.toThrow();
  const told = JSON.parse(JSON.stringify(r)); // Mates is started again
  c.after = async () => {};
  a.make();
  await a.sync.place(told);
  expect(c.made).toBe(1);
  expect(told.cloud).toBe("cloud1");
});

it("the same app on two Macs: a save is refused because the head moved, and both sides' work ends up in both", async () => {
  const c = casuro(), a = mac(c.of("a"), "a"), b = mac(c.of("b"), "b"), r = await a.start();
  await a.sync.place(r); await a.sync.send(r);
  const its = b.open(r.cloud);
  await b.sync.take(its);
  a.server.me.online = false;
  await a.turn(r, () => a.write(r, "page", "ONE\ntwo\nthree\n")); // away
  await b.turn(its, () => b.write(its, "page", "one\ntwo\nTHREE\n"));
  a.server.me.online = true;
  await a.sync.sendQuietly(r);
  expect(a.read(r, "page")).toBe("ONE\ntwo\nTHREE\n");
  expect(a.ready).toEqual(["one"]);
  await b.sync.before(its);
  expect(b.read(its, "page")).toBe("ONE\ntwo\nTHREE\n");
  expect(await git.head(b.at(its.id))).toBe(await git.head(a.at(r.id)));
});

it("somebody saves while this Mac's upload is under way", async () => {
  const c = casuro(), a = mac(c.of("a"), "a"), b = mac(c.of("b"), "b"), r = await a.start();
  await a.sync.place(r); await a.sync.send(r);
  const its = b.open(r.cloud);
  await b.sync.take(its);
  b.write(its, "other", "from b\n");
  a.write(r, "mine", "from a\n");
  let once = true;
  c.after = async (what) => { if (what === "upload" && once) { once = false; await b.sync.send(its); } };
  await a.sync.send(r);
  expect([a.read(r, "other"), a.read(r, "mine")]).toEqual(["from b\n", "from a\n"]);
  expect(c.apps.get(r.cloud).head).toBe(await git.head(a.at(r.id)));
});

async function apartFromEachOther() {
  const c = casuro(), a = mac(c.of("a"), "a"), b = mac(c.of("b"), "b"), r = await a.start();
  await a.sync.place(r); await a.sync.send(r);
  const its = b.open(r.cloud);
  await b.sync.take(its);
  await b.turn(its, () => b.write(its, "page", "from b\n"));
  a.write(r, "page", "from a\n");
  await git.commit(a.at(r.id), { message: "Mine" });
  return { c, a, b, r, its };
}

it("a conflict the builder solves is one version of both", async () => {
  const { c, a, r } = await apartFromEachOther();
  a.solve = async (id, { conflicts }) => { expect(conflicts).toEqual(["page"]); a.write(r, "page", "from both\n"); await git.commit(a.at(id), { message: "Joined" }); return true; };
  await a.sync.after(r);
  expect(c.apps.get(r.cloud).head).toBe(await git.head(a.at(r.id)));
  expect(await a.words(r)).toEqual(expect.arrayContaining(["Joined", "Mine", "A turn", "Starter"]));
  expect(r.stuck).toBeUndefined();
});

it("a conflict nobody solves changes nothing on either side, is not tried again by itself, and is after the next turn", async () => {
  const { c, a, r } = await apartFromEachOther(), head = c.apps.get(r.cloud).head;
  await expect(a.sync.send(r)).rejects.toThrow("do not fit together");
  expect(a.read(r, "page")).toBe("from a\n");
  expect(await git.merging(a.at(r.id))).toBe(false);
  expect(c.apps.get(r.cloud).head).toBe(head);
  expect(await a.sync.unsent(r)).toBe(true);
  await a.sync.sendQuietly(r);
  expect(a.solved.length).toBe(1);
  // The turn may begin with it, and ends with it solved.
  a.solve = async (id) => { if (!(await git.merging(a.at(id)))) return false; a.write(r, "page", "from both\n"); await git.commit(a.at(id), { message: "Joined" }); return true; };
  const wait = a.solve; a.solve = async () => false;
  await a.sync.before(r);
  a.solve = wait;
  await a.sync.after(r);
  expect(await a.sync.unsent(r)).toBe(false);
});

it("closed in the middle of a merge, it is brought to an end the next time", async () => {
  const { c, a, r } = await apartFromEachOther();
  a.solve = () => new Promise(() => {}); // it never comes back
  void a.sync.send(r).catch(() => {});
  while (!a.solved.length) await new Promise((go) => setTimeout(go, 10));
  a.solve = async () => false;
  a.make();
  await expect(a.sync.send(r)).rejects.toThrow("do not fit together");
  expect(a.read(r, "page")).toBe("from a\n");
  expect(c.saves).toBe(2);
});

it("two sides that go together but do not pass the check are not sent until they do", async () => {
  const c = casuro(), a = mac(c.of("a"), "a"), b = mac(c.of("b"), "b"), r = await a.start();
  await a.sync.place(r); await a.sync.send(r);
  const its = b.open(r.cloud);
  await b.sync.take(its); await b.turn(its, () => b.write(its, "other", "b\n"));
  a.write(r, "mine", "a\n");
  a.checks.push({ ok: false, log: "Type error" });
  await expect(a.sync.send(r)).rejects.toThrow("do not fit together");
  expect(a.solved[0]).toMatchObject({ conflicts: [], log: "Type error" });
  expect(await a.sync.unsent(r)).toBe(true);
  const { saves } = c;
  a.make(); // also after a restart
  a.checks.push({ ok: false, log: "Type error" });
  await expect(a.sync.send(r)).rejects.toThrow("do not fit together");
  expect(c.saves).toBe(saves);
  await a.sync.send(r);
  expect(c.saves).toBe(saves + 1);
});

it("away for days: every turn is kept, and all of it goes in one save", async () => {
  const c = casuro(), a = mac(c.of("a"), "a"), r = await a.start();
  await a.sync.place(r); await a.sync.send(r);
  a.server.me.online = false;
  for (const n of [1, 2, 3, 4]) await a.turn(r, () => a.write(r, "page", `day ${n}\n`));
  await a.sync.sendQuietly(r);
  await expect(a.sync.send(r)).rejects.toMatchObject({ code: "offline" });
  expect(c.saves).toBe(1);
  a.server.me.online = true;
  await a.sync.sendQuietly(r);
  expect(c.saves).toBe(2);
  expect((await a.words(r)).length).toBe(5);
  expect(c.apps.get(r.cloud).head).toBe(r.base);
});

it("closed in the middle of an upload, and after a save whose answer was lost", async () => {
  const c = casuro(), a = mac(c.of("a"), "a"), r = await a.start();
  await a.sync.place(r); await a.sync.send(r);
  a.write(r, "page", "new\n");
  let kept;
  c.after = (what) => { if (what === "upload") kept = JSON.stringify(r); return what === "upload" ? new Promise(() => {}) : undefined; };
  void a.sync.send(r).catch(() => {});
  while (!kept) await new Promise((go) => setTimeout(go, 10));
  expect(fs.readdirSync(path.join(a.dir, "bundles")).length).toBe(1);
  const again = JSON.parse(kept);
  c.after = async (what) => { if (what === "save") throw no("offline"); };
  a.make(); a.sync.tidy();
  expect(fs.existsSync(path.join(a.dir, "bundles"))).toBe(false);
  await a.sync.sendQuietly(again).catch((e) => expect(e.code).toBe("offline")); // it was saved, and nobody heard
  expect(await a.sync.unsent(again)).toBe(true);
  c.after = async () => {};
  a.make();
  await a.sync.sendQuietly(again);
  expect(await a.sync.unsent(again)).toBe(false);
  expect(c.saves).toBe(2);
});

it("signed in as someone else: nothing goes to them, and it goes on when the first is back", async () => {
  const c = casuro(), a = mac(c.of("a"), "a"), r = await a.start(), { me } = a.server;
  await a.sync.place(r); await a.sync.send(r);
  me.by = null;
  await a.turn(r, () => a.write(r, "page", "signed out\n"));
  expect(a.sync.whyNot(r)).toContain("Sign in");
  me.by = BEN;
  await a.turn(r, () => a.write(r, "page", "as Ben\n"));
  await a.sync.sendQuietly(r);
  expect(a.sync.whyNot(r)).toContain("another account");
  expect(c.saves).toBe(1);
  me.by = ADA;
  await a.sync.sendQuietly(r);
  expect(c.saves).toBe(2);
  // One that another person asked a place for, and never heard of, gets one of its own.
  const two = await a.start("two");
  c.after = async () => { throw no("offline"); };
  await a.sync.place(two).catch(() => {});
  c.after = async () => {};
  me.by = BEN;
  await a.sync.place(two);
  expect(c.apps.get(two.cloud).by).toBe("ben");
});

it("deleted on the server: what is here stays, and it can have a new place", async () => {
  const c = casuro(), a = mac(c.of("a"), "a"), r = await a.start();
  await a.sync.place(r); await a.sync.send(r);
  c.apps.get(r.cloud).deleted = true;
  await a.turn(r, () => a.write(r, "page", "still here\n"));
  expect(a.gone).toEqual(["one"]);
  expect(a.read(r, "page")).toBe("still here\n");
  await a.sync.place(r); // under its old id it was removed
  await a.sync.send(r);
  expect(c.made).toBe(2);
  expect(c.apps.get(r.cloud).head).toBe(await git.head(a.at(r.id)));
});

it("one turn at a time: elsewhere at work it does not begin, and a cut line keeps its turn", async () => {
  const c = casuro(), a = mac(c.of("a"), "a"), b = mac(c.of("b"), "b"), r = await a.start();
  await a.sync.place(r); await a.sync.send(r);
  const its = b.open(r.cloud), g = gate();
  const turn = a.turn(r, () => g.shut);
  while (!c.apps.get(r.cloud).claim) await new Promise((go) => setTimeout(go, 5));
  await expect(b.sync.before(its)).rejects.toThrow("a is building this app right now");
  g.open(); await turn;
  await b.sync.before(its);
  expect(c.apps.get(r.cloud).claim).toBe("b");
  b.sync.letGo(its);
});

it("what was changed by hand is its own version, sent when it is asked for and never by itself", async () => {
  const c = casuro(), a = mac(c.of("a"), "a"), r = await a.start();
  await a.sync.place(r); await a.sync.send(r);
  a.write(r, "page", "by hand\n");
  await a.sync.sendQuietly(r);
  expect(c.saves).toBe(1);
  await a.sync.send(r);
  expect((await a.words(r))[0]).toBe("Changes made in the folder");
  expect(c.saves).toBe(2);
});

it("a version Mates does not take is said once, kept here, and not sent again by itself", async () => {
  const c = casuro(), a = mac(c.of("a"), "a"), r = await a.start();
  await a.sync.place(r);
  c.check = () => "This app is too big.";
  await expect(a.sync.send(r)).rejects.toThrow("too big");
  c.check = () => { throw new Error("asked again"); };
  await a.sync.sendQuietly(r);
  c.check = () => null;
  await a.turn(r, () => a.write(r, "page", "smaller\n"));
  expect(await a.sync.unsent(r)).toBe(false);
});
