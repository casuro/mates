import { afterEach, beforeEach, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createAppManage, WORDS } from "../apps/desktop/electron/cloud/app-manage.cjs";
import { createCloud } from "../apps/desktop/electron/cloud/index.cjs";
import { rules, SERVER, standIn, until } from "./desktop-cloud-server.mjs";

setDefaultTimeout(30_000);
const locks = { encrypt: (t) => `locked:${Buffer.from(t).toString("base64")}`, decrypt: (kept) => Buffer.from(kept.replace("locked:", ""), "base64").toString() };
const API = "microApps/", sha = (n) => String(n).repeat(40).slice(0, 40);
const commit = (n, message = `Change ${n}`) => ({ _id: `k${n}`, sha: sha(n), message, files: [], at: n * 1000 });
const release = (n, status, of = n) => ({ _id: `r${n}`, number: n, commit: sha(of), status, createdAt: n, updatedAt: n });
const page = (list, next = "") => ({ page: list, isDone: !next, continueCursor: next });
const repo = (more = {}) => ({ configured: true, signedIn: true, repo: { fullName: "ada/guest-list", htmlUrl: "https://github.com/ada/guest-list", state: "pushed", lastPushedCommit: sha(2), lastPushedAt: 9000, lastError: null, stoppedReason: null, ...more } });
const account = (installationId, login, type = "User") => ({ installationId, login, type, avatarUrl: "https://img.test/face.png" });
const refused = (code, message) => Object.assign(new Error("ConvexError"), { data: { code, message } });
let dir, s, cloud, told, answers;
const set = (name, value) => s.set(API + name, value), called = (name) => s.called(API + name), subs = () => [...s.convex.subs].filter((x) => x.args?.appId === "a1").length;
const now = () => told.at(-1)[1], api = () => cloud.appSettings;
const app = (more, view = {}) => { s.apps.a1 = s.appView("a1", { app: { name: "Guest list", ...more }, ...view }); s.tell("microApps/apps:get"); };

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "mates-app-settings-")); told = []; answers = {}; s = standIn();
  Object.assign(s.db, { "microApps/flag:enabled": true, "microApps/apps:list": [s.app("a1", { name: "Guest list" }), s.app("theirs", { mine: false })] });
  app();
  s.does = (name, args) => { const a = answers[name.replace(API, "")]; return typeof a === "function" ? a(args) : a ?? null; };
  cloud = createCloud({ dir, secrets: locks, server: SERVER, clients: s.clients, fetch: s.fetch, settle: 10, locale: "en-GB", openLink: (url) => s.opened.push(url), on: { appSettings: (id, value) => told.push([id, value]) } });
  cloud.start();
  const done = cloud.signIn();
  await until(() => s.opened.length, "the browser");
  cloud.openUrl(s.back());
  await done;
  await until(() => cloud.state().apps?.length, "the apps");
  s.opened.length = 0;
});
afterEach(async () => { await cloud.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test("the window has all there is to an app, follows it while open and nothing after", async () => {
  s.db["microApps/members:listMembers"] = [{ _id: "p1", email: "bo@example.com", role: "member", joined: false, createdAt: 1 }];
  const before = subs();
  expect(await api().open("a1")).toEqual({
    name: "Guest list", address: null, running: "draft", who: { is: "private", canBePublic: false, note: null, reasons: [] }, versions: [], moreVersions: false,
    github: { step: "idle", accounts: [], repo: null, changes: [] }, secrets: [], people: [{ id: "p1", email: "bo@example.com", role: "member", joined: false }],
  });
  expect(told).toEqual([]);
  s.tell("microApps/members:listMembers"); // nothing new in it
  expect(told).toEqual([]);
  app({ status: "live", name: "Guests" });
  expect(told.length).toBe(1);
  expect(now()).toMatchObject({ name: "Guests", running: "live", address: "a1-app.casuro.test" });
  expect(subs()).toBeGreaterThan(before);
  await api().close("a1");
  expect(subs()).toBe(before);
  app({ name: "Again" });
  expect(told.length).toBe(1);
  await expect(api().restore("a1", sha(1))).rejects.toThrow("Open the app's settings first.");
  s.set("core/auth/index:isOrgAdmin", false);
  await expect(api().open("theirs")).rejects.toThrow("Only its maker or an admin");
});

test("versions: the code's history with what was published, older pages on asking, and nothing lost as new ones come", async () => {
  s.db["microApps/apps:commits"] = ({ cursor }) => (cursor === "older" ? page([commit(1, "First\n\nwith a body")]) : page([commit(3), commit(2)], "older"));
  s.db["microApps/localWork:state"] = { commit: sha(3), host: "cloud", claim: null, restores: true };
  app({ status: "live", liveReleaseId: "r2" }, { releases: [release(3, "failed", 3), release(2, "live", 2), release(1, "superseded", 1)] });
  const first = await api().open("a1");
  expect(first.moreVersions).toBe(true);
  expect(first.versions).toEqual([
    { commit: sha(3), title: "Change 3", at: 3000, number: null, live: false, canRestore: false }, // the code as it is
    { commit: sha(2), title: "Change 2", at: 2000, number: 2, live: true, canRestore: true },
  ]);
  expect(await api().olderVersions("a1")).toBe(false);
  expect(now().versions.at(-1)).toEqual({ commit: sha(1), title: "First", at: 1000, number: 1, live: false, canRestore: true });
  expect(now().moreVersions).toBe(false);
  set("apps:commits", page([commit(4), commit(3)], "other")); // 2 went out of the first page
  expect(now().versions.map((v) => v.title)).toEqual(["Change 4", "Change 3", "Change 2", "First"]);
  expect(await api().olderVersions("a1")).toBe(false);

  answers["localWork:restore"] = { ok: true, head: sha(5) };
  await api().restore("a1", sha(1));
  expect(called("localWork:restore")).toEqual([{ appId: "a1", commit: sha(1) }]);
  for (const [answer, says] of [[{ refused: "busy", by: "Mates", until: 1 }, "The builder is at work on this app."], [{ refused: "busy", by: "Ada's Mac", until: 1 }, "Ada's Mac is at work on this app."], [{ refused: "moved", head: sha(5) }, "A newer version was saved just now."], [{ refused: "gone" }, "This app is gone."], [{ refused: "check", why: "This app has no such version." }, "This app has no such version."], [{ refused: "missing" }, "The version could not be restored."]]) {
    answers["localWork:restore"] = answer;
    await expect(api().restore("a1", sha(1))).rejects.toThrow(says);
  }
  expect(called("releases:rollback")).toEqual([]);
});

test("on a server that cannot restore any version, a published one goes live again, and not while one is going out", async () => {
  s.refuse = { "microApps/localWork:state": new Error("Could not find public function") };
  s.db["microApps/apps:commits"] = page([commit(3), commit(2), commit(1)]);
  const releases = [release(2, "live", 2), release(1, "superseded", 1)];
  app({ status: "live", liveReleaseId: "r2" }, { releases });
  expect((await api().open("a1")).versions.map((v) => v.canRestore)).toEqual([false, false, true]);
  await api().restore("a1", sha(1));
  expect(called("releases:rollback")).toEqual([{ appId: "a1", releaseId: "r1" }]);
  await expect(api().restore("a1", sha(3))).rejects.toThrow("cannot be restored now");
  app({ status: "live", liveReleaseId: "r2" }, { releases: [release(3, "building", 3), ...releases] });
  expect(now().versions.some((v) => v.canRestore)).toBe(false);
  await expect(api().restore("a1", sha(1))).rejects.toThrow("cannot be restored now");
});

test("GitHub: how the copy stands, in the web's words", async () => {
  s.db["microApps/apps:commits"] = page([7, 6, 5, 4, 3, 2, 1].map((n) => commit(n)));
  s.db["microApps/github:forApp"] = repo({ lastPushedCommit: sha(6) });
  const { github } = await api().open("a1");
  expect(github.repo).toEqual({ name: "ada/guest-list", url: "https://github.com/ada/guest-list", state: "copied", text: null, commit: "6666666", at: 9000 });
  expect(github.changes.length).toBe(5);
  expect(github.changes.slice(0, 2)).toEqual([{ commit: "7777777", title: "Change 7", at: 7000, url: null }, { commit: "6666666", title: "Change 6", at: 6000, url: `https://github.com/ada/guest-list/commit/${sha(6)}` }]);
  for (const [more, state, text] of [
    [{ state: "queued" }, "copying", WORDS.copying], [{ state: "pushing" }, "copying", WORDS.copying], [{ state: "failed" }, "failed", WORDS.failed], [{ state: "failed", lastError: "No room" }, "failed", "No room"],
    [{ state: "stopped", stoppedReason: "diverged" }, "stopped", WORDS.stopped], [{ lastPushedCommit: null, lastPushedAt: null }, "empty", WORDS.empty],
  ]) { set("github:forApp", repo(more)); expect(now().github.repo).toMatchObject({ state, text }); }
  await api().retryGithub("a1"); await api().disconnectGithub("a1");
  expect([called("github:retry"), called("github:disconnect")]).toEqual([[{ appId: "a1" }], [{ appId: "a1" }]]);
  set("github:forApp", { configured: false, signedIn: false, repo: null });
  expect(now().github).toBeNull();
});

test("the words are those the web has", () => {
  const web = ["settings/who-can-open.tsx", "code/github-section.tsx"].map((f) => fs.readFileSync(new URL(`../apps/web/src/components/apps/back/${f}`, import.meta.url), "utf8")).join("\n").replace(/\$?\{PRODUCT_NAME\}/g, "Mates"); // named by its server where it is shown (cloud/index.cjs)
  for (const text of Object.values(WORDS)) expect(web).toContain(text);
});

test("GitHub: signed in with one account it is connected at once, with several one is picked", async () => {
  s.db["microApps/github:forApp"] = { configured: true, signedIn: true, repo: null };
  answers["github:accounts"] = { accounts: [account(1, "ada")] };
  await api().open("a1");
  await api().connectGithub("a1");
  expect(called("github:connect")).toEqual([{ appId: "a1", installationId: 1 }]);
  expect(s.opened).toEqual([]);
  expect(now().github.step).toBe("idle");

  answers["github:accounts"] = { accounts: [account(1, "ada"), account(2, "bakery", "Organization")] };
  await api().connectGithub("a1");
  expect(now().github).toMatchObject({ step: "pick", accounts: [{ id: 1, login: "ada", organization: false }, { id: 2, login: "bakery", organization: true }] });
  await until(() => now().github.accounts[0].picture, "the pictures");
  await expect(api().pickGithub("a1", 3)).rejects.toThrow("Pick one of your accounts.");
  let go; answers["github:connect"] = () => new Promise((r) => { go = r; });
  const twice = [api().pickGithub("a1", 2), api().pickGithub("a1", 2)];
  await until(() => go, "it to be asked");
  expect(now().github).toMatchObject({ step: "connecting", accounts: [] });
  await api().cancelGithub("a1"); // too late to
  go(null); await Promise.all(twice);
  expect(called("github:connect").length).toBe(2); // one here, one above
  answers["github:connect"] = () => { throw refused("taken", "That name is taken on GitHub"); };
  await api().connectGithub("a1");
  await expect(api().pickGithub("a1", 1)).rejects.toThrow("That name is taken on GitHub.");
  expect(now().github.step).toBe("idle");
  await api().connectGithub("a1"); await api().cancelGithub("a1");
  expect(now().github).toMatchObject({ step: "idle", accounts: [] });
});

test("GitHub: signed out, the person's browser does it, and the app goes on by itself once it is done", async () => {
  await api().open("a1");
  const done = api().connectGithub("a1");
  await until(() => s.opened.length, "the browser");
  const url = new URL(s.opened[0]);
  expect(url.origin + url.pathname).toBe("https://app.test/api/mates/plugins/github/connect");
  expect(Object.fromEntries(url.searchParams)).toEqual({ organizationId: "org1", popup: "1", install: "1", desktop: "1", person: "user_1" });
  expect(now().github.step).toBe("signing-in");
  expect(called("github:accounts")).toEqual([]);
  answers["github:accounts"] = { accounts: [account(4, "ada")] };
  set("github:forApp", { configured: true, signedIn: true, repo: null });
  await done;
  expect(called("github:connect")).toEqual([{ appId: "a1", installationId: 4 }]);
  expect(s.opened.length).toBe(1);
});

test("GitHub: a sign-in GitHub has forgotten opens the browser too; pressed again it opens again; cancel and close end it quietly", async () => {
  s.db["microApps/github:forApp"] = { configured: true, signedIn: true, repo: null };
  answers["github:accounts"] = () => { throw refused("not_signed_in", "Sign in to GitHub first"); };
  await api().open("a1");
  const first = api().connectGithub("a1");
  await until(() => s.opened.length === 1, "the browser");
  const second = api().connectGithub("a1");
  await first;
  await until(() => s.opened.length === 2, "the browser again");
  await api().cancelGithub("a1"); await second;
  expect(now().github.step).toBe("idle");
  const third = api().connectGithub("a1");
  await until(() => s.opened.length === 3, "the browser once more");
  await api().close("a1"); await third;
  expect(called("github:connect")).toEqual([]);
});

test("GitHub: nobody comes back, and the app stops waiting", async () => {
  const takes = {}, opened = [], seen = [];
  const manage = createAppManage({
    api: () => new Proxy({}, { get: (_, a) => new Proxy({}, { get: (_, b) => new Proxy({}, { get: (_, c) => `${b}:${c}` }) }) }), rules: () => rules, line: (t) => t, signedInFirst() {}, doc() {}, soon: (p) => p, ask: async () => null,
    watch: (list, fn, args, use) => { takes[fn] = use; list.push(() => {}); }, openLink: (url) => opened.push(url), home: () => "org1", person: () => "user_1", pictures: { now: () => null, ready: async () => {} }, appUrl: () => "https://app.test", on: (id, v) => seen.push(v), poll: 5, wait: 20,
  });
  const open = manage.calls.open("a1");
  for (const [name, value] of Object.entries({ "apps:get": { app: { name: "A", status: "draft" }, releases: [], url: null }, "apps:commits": page([]), "publicApps:launchState": { visibility: "private", launch: null, takenDown: null, published: false }, "secrets:listSecrets": [], "members:listMembers": [], "github:forApp": { configured: true, signedIn: false, repo: null }, "localWork:state": null })) takes[name](value);
  await open;
  await expect(manage.calls.connectGithub("a1")).rejects.toThrow("Nobody finished signing in to GitHub");
  expect(opened.length).toBe(1);
  expect(seen.at(-1).github.step).toBe("idle");
});

test("secrets: which there are and where, never a value; a value goes to the server and is in no log and no file", async () => {
  const VALUE = "sk-very-secret-1", logs = ["log", "error", "warn", "info"].map((k) => spyOn(console, k).mockImplementation(() => {}));
  try {
    const kept = (name, space, source = "owner") => ({ name, space, source, updatedAt: 1 });
    s.db["microApps/secrets:listSecrets"] = [kept("ZED", "live"), kept("MAIL_KEY", "preview"), kept("ALPHA", "preview"), kept("ALPHA", "live"), kept("DATABASE_URL", "live", "platform")];
    app({ neededSecrets: [{ name: "PAY_KEY", description: "Takes payments", host: "api.pay.test" }, { name: "MAIL_KEY", description: "", host: "" }] });
    expect((await api().open("a1")).secrets).toEqual([
      { name: "PAY_KEY", purpose: "Takes payments", host: "api.pay.test", needed: true, preview: false, live: false }, { name: "MAIL_KEY", purpose: null, host: null, needed: true, preview: true, live: false },
      { name: "ALPHA", purpose: null, host: null, needed: false, preview: true, live: true }, { name: "ZED", purpose: null, host: null, needed: false, preview: false, live: true },
    ]);
    const was = s.calls.length;
    for (const [what, says] of [[{ name: "ALPHA", preview: VALUE, add: true }, "ALPHA is already in the list."], [{ name: "NEW_KEY" }, "Give it a value."], [{ name: "", live: VALUE }, ""]]) await expect(api().saveSecret("a1", what)).rejects.toThrow(says);
    expect(s.calls.length).toBe(was);
    expect(await api().saveSecret("a1", { name: "NEW_KEY", preview: VALUE, live: `${VALUE}-live`, add: true })).toEqual({ name: "NEW_KEY" });
    expect(called("secrets:setSecret")).toEqual([{ appId: "a1", space: "preview", name: "NEW_KEY", value: VALUE, sentTo: null }, { appId: "a1", space: "live", name: "NEW_KEY", value: `${VALUE}-live`, sentTo: null }]);
    await api().saveSecret("a1", { name: "PAY_KEY", live: VALUE });
    expect(called("secrets:setSecret").at(-1)).toMatchObject({ name: "PAY_KEY", sentTo: "api.pay.test" });
    answers["secrets:setSecret"] = ({ space }) => { if (space === "live") throw new Error(`refused ${VALUE}`); return null; };
    const failed = await api().saveSecret("a1", { name: "NEW_KEY", preview: VALUE, live: VALUE }).catch((e) => e.message);
    expect(failed).toBe("Saved NEW_KEY (preview). Not saved: NEW_KEY (live). The secret could not be saved. Try again.");
    // A server from before the host was sent along (0.100.1) refuses the call for it: it goes again without. A refusal in words does not.
    const before = called("secrets:setSecret").length;
    answers["secrets:setSecret"] = (args) => { if ("sentTo" in args) throw new Error(`[CONVEX M(microApps/secrets:setSecret)] [Request ID: 1] Server Error ${VALUE}`); return null; };
    expect(await api().saveSecret("a1", { name: "PAY_KEY", live: VALUE })).toEqual({ name: "PAY_KEY" });
    expect(called("secrets:setSecret").slice(before)).toEqual([{ appId: "a1", space: "live", name: "PAY_KEY", value: VALUE, sentTo: "api.pay.test" }, { appId: "a1", space: "live", name: "PAY_KEY", value: VALUE }]);
    answers["secrets:setSecret"] = () => { throw refused(undefined, "PAY_KEY is now sent to api.other.test. Check it and try again"); };
    await expect(api().saveSecret("a1", { name: "PAY_KEY", live: VALUE })).rejects.toThrow("PAY_KEY is now sent to api.other.test");
    expect(called("secrets:setSecret").length).toBe(before + 3);
    await api().removeSecret("a1", { name: "ZED", space: "live" });
    expect(called("secrets:deleteSecret")).toEqual([{ appId: "a1", space: "live", name: "ZED" }]);
    expect(s.calls.some((c) => /reveal/i.test(c.name))).toBe(false);
    set("secrets:listSecrets", [kept("NEW_KEY", "preview"), { ...kept("PAY_KEY", "live"), held: true }]);
    await until(() => now().secrets.some((x) => x.name === "PAY_KEY"));
    // Given for another host: it is to be given again.
    expect(now().secrets.find((x) => x.name === "PAY_KEY")).toMatchObject({ host: "api.pay.test", live: false });
    await cloud.close(); // whatever is kept is written by then
    const files = fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => fs.readFileSync(path.join(f.parentPath, f.name), "utf8"));
    expect(files.length).toBeGreaterThan(0);
    for (const where of [...files, JSON.stringify(told), JSON.stringify(logs.map((l) => l.mock.calls.map((c) => c.map(String))))]) { expect(where).not.toContain(VALUE); expect(where).not.toContain(Buffer.from(VALUE).toString("base64")); }
  } finally { logs.forEach((l) => l.mockRestore()); }
});

test("who can open it, with what Mates' check says of it", async () => {
  await api().open("a1");
  const launch = (state, reasons = []) => ({ state, reasons, at: 1 });
  for (const [value, who] of [
    [{ visibility: "private", launch: launch("checking") }, { is: "public", canBePublic: true, note: WORDS.checking, reasons: [] }], [{ visibility: "private", launch: launch("review", ["Asks for a password"]) }, { is: "public", canBePublic: true, note: WORDS.review, reasons: ["Asks for a password"] }],
    [{ visibility: "private", launch: launch("refused", ["No"]) }, { is: "private", canBePublic: true, note: WORDS.refused, reasons: ["No"] }], [{ visibility: "public", launch: launch("passed", ["old"]) }, { is: "public", canBePublic: true, note: null, reasons: [] }],
    [{ visibility: "private", launch: launch("refused", ["No"]), takenDown: { reason: "Spam" } }, { is: "private", canBePublic: false, note: "Taken down by Mates: Spam", reasons: [] }],
  ]) { set("publicApps:launchState", { takenDown: null, published: true, ...value }); expect(now().who).toEqual(who); }
  await api().setWho("a1", "public");
  expect(called("publicApps:setVisibility")).toEqual([{ appId: "a1", visibility: "public" }]);
  await expect(api().setWho("a1", "everyone")).rejects.toThrow("Choose Private or Public.");
});

test("people are added, given another role and removed, and a refusal comes in the server's words", async () => {
  s.db["microApps/members:listMembers"] = [{ _id: "p1", email: "bo@example.com", role: "member", joined: true, createdAt: 1 }];
  await api().open("a1");
  await expect(api().addPerson("a1", { email: "bo", role: "member" })).rejects.toThrow("Enter an email address.");
  await expect(api().addPerson("a1", { email: "cy@example.com", role: "owner" })).rejects.toThrow("Choose Admin or Member.");
  await api().addPerson("a1", { email: " Cy@Example.com ", role: "member" });
  await api().setPersonRole("a1", "p1", "admin");
  expect(called("members:invite")).toEqual([{ appId: "a1", email: "cy@example.com", role: "member" }, { appId: "a1", email: "bo@example.com", role: "admin" }]);
  await expect(api().setPersonRole("a1", "p9", "admin")).rejects.toThrow("no longer in the list");
  answers["members:removeMember"] = () => { throw Object.assign(new Error(), { data: "The last admin stays" }); };
  await expect(api().removePerson("a1", "p1")).rejects.toThrow("The last admin stays.");
});

test("an app that cannot be read says so, one that goes says so in its window, and both can be opened again", async () => {
  s.refuse = { "microApps/members:listMembers": new Error("no") };
  await expect(api().open("a1")).rejects.toThrow("This app could not be read.");
  s.refuse = null;
  expect((await api().open("a1")).name).toBe("Guest list");
  delete s.apps.a1; s.tell("microApps/apps:get");
  expect(now()).toEqual({ error: "This app is gone." });
  app();
  expect((await api().open("a1")).name).toBe("Guest list");
});

test("the model an app is built on is the server's to keep, and is followed in its view", async () => {
  s.db["microApps/builderModel:choice"] = { model: "casuro/auto", thinkingLevel: null, options: [] };
  await cloud.apps.get("a1");
  await until(async () => (await cloud.apps.get("a1")).runs, "the model");
  expect((await cloud.apps.get("a1")).runs).toEqual({ on: "cloud", model: "casuro/auto" });
  await cloud.apps.setRuns("a1", { on: "cloud", model: "openai/gpt-6.1-terra", effort: "high" });
  expect(called("builderModel:setChoice")).toEqual([{ appId: "a1", model: "openai/gpt-6.1-terra", thinkingLevel: "high" }]);
  await expect(cloud.apps.setRuns("a1", { on: "claude", model: "x" })).rejects.toThrow("Mates' models");
});
