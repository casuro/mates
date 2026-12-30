import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { STEPS } from "../apps/desktop/electron/cloud/apps.cjs";
import { signInOf } from "../apps/desktop/electron/cloud/apps.cjs";
import { createCloud } from "../apps/desktop/electron/cloud/index.cjs";
import { SERVER, standIn, until } from "./desktop-cloud-server.mjs";
import { memoryDisk } from "./desktop-memory-disk.mjs";
import { quickClock } from "./desktop-quick-clock.mjs";

quickClock();
const disk = memoryDisk();
setDefaultTimeout(30_000);
const secrets = { encrypt: (t) => `locked:${Buffer.from(t).toString("base64")}`, decrypt: (kept) => Buffer.from(kept.replace("locked:", ""), "base64").toString() };
let dir, s, cloud, told, all;

function make() {
  told = { notices: [], items: [], cleared: [], apps: [], activity: 0 };
  const c = createCloud({
    dir, secrets, server: SERVER, clients: s.clients, fetch: s.fetch, settle: 10, locale: "en-GB",
    openLink: (url) => s.opened.push(url), notify: (n) => told.notices.push(n),
    on: { item: (id, i) => told.items.push([id, i]), cleared: (id) => told.cleared.push(id), app: (id, a) => told.apps.push([id, a]), activity: () => told.activity++ },
  });
  all.push(c);
  return c;
}
beforeEach(() => { dir = disk.folder(); all = []; s = standIn(); s.db["microApps/flag:enabled"] = true; cloud = make(); });
afterEach(async () => { for (const c of all) await c.close(); fs.rmSync(dir, { recursive: true, force: true }); });

async function signIn(c = cloud) {
  c.start();
  const done = c.signIn();
  await until(() => s.opened.length, "the browser");
  c.openUrl(s.back());
  await done;
  await until(() => c.state().link === "ready" && c.state().account.admin !== undefined, "the mates");
}
/** The server's list and apps: [app, what `get` says of it]. */
function has(...apps) { s.db["microApps/apps:list"] = apps.map(([a]) => a); for (const [a, view] of apps) s.apps[a._id] = s.appView(a._id, view); }
const change = (id, view) => { s.apps[id] = s.appView(id, view); s.set("microApps/apps:get", s.db["microApps/apps:get"]); };
const row = (id = "a1") => cloud.state().apps?.find((a) => a.id === id);
const said = async (id = "a1") => (await cloud.apps.chat(id)).map((i) => `${i.kind}: ${i.text}`);
const built = { headCommit: "c1" };
const release = (n, status, more = {}) => ({ _id: `r${n}`, number: n, commit: `c${n}`, status, createdAt: n * 1000, updatedAt: n * 1000 + 5, ...more });
const ASK = { type: "dynamic-tool", toolName: "ask_owner", toolCallId: "ask1", state: "output-available", input: { questions: [{ question: "Which look?", options: [{ label: "Warm", colors: ["#fff8ec", "red"] }, { label: "Plain" }] }, { question: "How many guests?", options: [{ label: "4" }, { label: "8" }] }] }, output: "asked" };

test("there are no apps where the organization has none, or nobody is signed in", async () => {
  s.db["microApps/flag:enabled"] = false;
  cloud.start();
  expect(cloud.state().apps).toBeNull();
  await signIn();
  expect(cloud.state().apps).toBeNull();
  expect(cloud.state().mates.map((m) => m.name)).toEqual(["Mia", "Max"]);
  await expect(cloud.apps.create({ prompt: "A waitlist" })).rejects.toThrow("There are no apps here.");
  s.set("microApps/flag:enabled", true);
  await until(() => cloud.state().apps);
  s.set("microApps/flag:enabled", false);
  expect(cloud.state().apps).toBeNull();
  s.set("microApps/flag:enabled", true);
  expect(cloud.state().apps).toEqual([]);
});

test("a server that does not know apps still gives its mates", async () => {
  s.refuse = { "microApps/flag:enabled": new Error("Could not find public function") };
  await signIn();
  expect(cloud.state()).toMatchObject({ link: "ready", apps: null });
  expect(cloud.state().mates.map((m) => m.name)).toEqual(["Mia", "Max"]);
  await cloud.send("m1", "Hello");
  expect(s.chats.m1.sends.length).toBe(1);
  expect((await cloud.activity.get()).rows).toEqual([]);
});

test("the list says how each app stands, newest first, and is there at the next start without a connection", async () => {
  const at = Date.now();
  has(
    [s.app("draft", { updatedAt: at - 5 }), { session: built }], [s.app("live", { updatedAt: at - 4, status: "live", url: "https://live-app.casuro.test" }), { session: built }],
    [s.app("paused", { updatedAt: at - 3, status: "paused" }), { session: built }], [s.app("broken", { updatedAt: at - 2 }), { app: { provisionError: "No database could be made" } }],
    [s.app("out", { updatedAt: at - 1 }), { session: built, releases: [release(1, "migrating")] }], [s.app("asks", { updatedAt: at }), { session: built }],
  );
  s.chat.user("s-asks", "Bookings", "x1");
  s.chat.answer("s-asks", "x1", [ASK, { type: "text", text: "It works.", state: "done" }]);
  s.chat.end("s-asks", "x1");
  await signIn();
  await until(() => row("asks")?.status === "waiting" && row("broken").status === "failed" && row("out").status === "building", "how they stand");
  expect(cloud.state().apps.map((a) => [a.id, a.status, a.doing])).toEqual([["asks", "waiting", "Waiting for you"], ["out", "building", "Publishing"], ["broken", "failed", null], ["paused", "paused", null], ["live", "live", null], ["draft", "ready", null]]);
  expect(row("live").url).toBe("https://live-app.casuro.test");
  await cloud.close();
  s.down = true;
  cloud = make();
  cloud.start();
  expect(cloud.state().apps.map((a) => a.status)).toEqual(["waiting", "ready", "failed", "paused", "live", "ready"]); // whether one is on its way out is not known from last time
});

test("a cover is read once, kept, and let go with its picture", async () => {
  has([s.app("a1", { coverUrl: "https://img.test/one" })], [s.app("a2")]);
  await signIn();
  await until(() => row());
  const first = row().cover;
  expect(first).toMatch(/^[0-9a-f]{24}$/);
  expect(row("a2").cover).toBeNull();
  expect(await cloud.apps.cover("a1")).toBe("data:image/png;base64,AQID");
  await cloud.apps.cover("a1");
  expect(s.asked.filter((a) => a.url === "https://img.test/one").length).toBe(1);
  expect(await cloud.apps.cover("a2")).toBeNull();
  s.set("microApps/apps:list", [s.app("a1", { coverUrl: "https://img.test/two" })]);
  expect(row().cover).not.toBe(first);
  expect(fs.readdirSync(path.join(dir, "covers"))).toEqual([]);
});

test("a new app starts its builder on the whole of what was written, once", async () => {
  await signIn();
  await until(() => cloud.state().apps);
  const prompt = `Build a waitlist for Saturday mornings. ${"More about it. ".repeat(400)}`.trim();
  s.does = (name, args) => {
    if (name === "microApps/apps:create") { has([s.app("a1", { updatedAt: Date.now() }), { session: { pendingPrompt: args.prompt } }]); setTimeout(() => s.set("microApps/apps:list", s.db["microApps/apps:list"]), 5); return { appId: "a1", sessionId: "s-a1" }; }
    if (name === "microApps/apps:takePendingPrompt") return prompt.slice(0, 4000);
  };
  expect(await cloud.apps.create({ prompt })).toBe("a1");
  expect(row()).toBeDefined();
  expect(s.called("microApps/apps:create")).toEqual([{ organizationId: "org1", name: "Waitlist for Saturday mornings", prompt: prompt.slice(0, 4000) }]);
  await cloud.apps.get("a1");
  await until(() => s.chats["s-a1"]?.sends.length, "the first message");
  expect(s.chats["s-a1"].sends.map((x) => x.message?.body ?? x.body)).toEqual([prompt]);
  await until(() => row().status === "building");
  expect(row()).toMatchObject({ doing: "Waiting for the builder", since: expect.any(Number) });
  expect(await said()).toEqual([`user: ${prompt}`]);
  expect(s.called("microApps/apps:takePendingPrompt").length).toBe(1);
  s.chat.answer("s-a1", "sub-1", "The first version works.");
  s.chat.end("s-a1", "sub-1");
  await until(() => told.notices.length);
  expect(told.notices).toEqual([{ appId: "a1", title: "a1", body: "The first version works.", kind: "done", at: expect.any(Number) }]);
  expect(row()).toMatchObject({ status: "ready", unread: true, doing: null });
  await cloud.apps.seen("a1");
  expect(row().unread).toBe(false);
});

test("a first message that could not be sent is not lost", async () => {
  await signIn();
  await until(() => cloud.state().apps);
  s.chat.of("s-a1").refuse = { status: 500, body: {} };
  s.does = (name) => { if (name === "microApps/apps:create") { has([s.app("a1", { updatedAt: Date.now() })]); s.set("microApps/apps:list", s.db["microApps/apps:list"]); return { appId: "a1", sessionId: "s-a1" }; } return "A waitlist"; };
  await cloud.apps.create({ prompt: "A waitlist" });
  await until(async () => (await said()).some((l) => l.startsWith("error: Your message could not be sent")), "what went wrong");
  await cloud.close();
  s.chat.of("s-a1").refuse = null;
  cloud = make();
  cloud.start();
  await until(() => cloud.state().link === "ready");
  await cloud.apps.get("a1");
  await until(() => s.chats["s-a1"].sends.length);
  expect(s.chats["s-a1"].sends[0]).toMatchObject({ body: "A waitlist" });
  expect(s.called("microApps/apps:takePendingPrompt").length).toBe(1);
});

test("the server's refusal of a new app is passed on, and out of credits makes none", async () => {
  await signIn();
  await until(() => cloud.state().apps);
  s.does = () => { throw Object.assign(new Error("x"), { data: "Only an admin of this account can create an app" }); };
  await expect(cloud.apps.create({ prompt: "A waitlist" })).rejects.toThrow("Only an admin of this account can create an app.");
  s.set("mates/index:spendStanding", { canSpend: false, blockedReason: "Out of credits", available: 0 });
  const before = s.called("microApps/apps:create").length;
  await expect(cloud.apps.create({ prompt: "A waitlist" })).rejects.toThrow("Out of credits. The app was not made.");
  expect(s.called("microApps/apps:create").length).toBe(before);
});

test("the builder's chat: a message goes out while it works, its own pictures are not shown, and it can be stopped", async () => {
  has([s.app("a1", { updatedAt: Date.now() }), { session: built }]);
  s.chat.user("s-a1", "Bread orders", "x1");
  await signIn();
  await until(() => row());
  await cloud.apps.get("a1");
  await until(() => row().status === "building");
  s.chat.answer("s-a1", "x1", [{ type: "dynamic-tool", toolName: "write", toolCallId: "t1", state: "input-available", input: { path: "a.tsx" } }]);
  await until(() => row().doing === "Writing the app");
  await cloud.apps.send("a1", "And a delivery day");
  expect(s.chats["s-a1"].sends.map((x) => x.body)).toEqual(["And a delivery day"]);
  expect(s.chats["s-a1"].sends[0]).not.toHaveProperty("unprompted");
  await cloud.apps.send("a1", "And publish it", { unprompted: true });
  expect(s.chats["s-a1"].sends.at(-1)).toMatchObject({ body: "And publish it", unprompted: true });
  s.chat.user("s-a1", "[Design review] The pictures you asked for.", "x2");
  await until(() => row().doing === "Checking the design");
  expect(await said()).toEqual(["user: Bread orders", "step: Writing the app: a.tsx", "user: And a delivery day", "user: And publish it"]);
  await cloud.apps.stop("a1");
  expect(s.chats["s-a1"].aborts).toBe(1);
});

test("a message to the builder can answer an earlier one", async () => {
  has([s.app("a1", { updatedAt: Date.now() }), { session: built }]);
  s.chat.user("s-a1", "Bread orders", "x1");
  s.chat.answer("s-a1", "x1", "It has a delivery day.");
  s.chat.end("s-a1", "x1");
  await signIn();
  await until(() => row());
  const to = (await cloud.apps.chat("a1")).at(-1);
  await cloud.apps.send("a1", "Make it a window", { replyTo: to.id });
  expect(s.chats["s-a1"].sends[0].body).toBe("> From your message:\n> It has a delivery day.\n\nMake it a window");
  expect((await cloud.apps.chat("a1")).at(-1)).toMatchObject({ kind: "user", text: "Make it a window", reply: { id: to.id, kind: "mate", text: "It has a delivery day." } });
  await until(async () => told.items.some(([id, i]) => id === "a1" && i.reply?.id === to.id));
});

test("its questions are answered as a message, or put away", async () => {
  has([s.app("a1", { updatedAt: Date.now() }), { session: built }]);
  s.chat.user("s-a1", "Bookings", "x1");
  s.chat.answer("s-a1", "x1", [ASK]);
  s.chat.end("s-a1", "x1");
  await signIn();
  await until(() => row());
  await cloud.apps.get("a1");
  await until(() => row().status === "waiting");
  expect((await cloud.apps.get("a1")).ask).toEqual({ id: "ask1", questions: [{ question: "Which look?", options: [{ label: "Warm", colors: ["#fff8ec"] }, { label: "Plain" }] }, { question: "How many guests?", options: [{ label: "4" }, { label: "8" }] }] });
  s.chats["s-a1"].refuse = { status: 500, body: {} };
  await expect(cloud.apps.answer("a1", "ask1", { 0: "Warm" })).rejects.toThrow("could not be sent");
  expect((await cloud.apps.get("a1")).ask?.id).toBe("ask1"); // still there to answer
  s.chats["s-a1"].refuse = null;
  await cloud.apps.answer("a1", "ask1", { 0: "Warm" });
  expect(s.chats["s-a1"].sends.map((x) => x.body)).toEqual(["Which look? Warm"]);
  expect((await cloud.apps.get("a1")).ask).toBeNull();
  await cloud.apps.answer("a1", "ask1", { 0: "Plain" }); // a second press
  expect(s.chats["s-a1"].sends.length).toBe(1);
  s.chat.answer("s-a1", "sub-1", [{ ...ASK, toolCallId: "ask2" }]);
  s.chat.end("s-a1", "sub-1");
  await until(() => row().status === "waiting");
  await cloud.apps.answer("a1", "ask2", null);
  expect(row().status).toBe("ready");
  expect(s.chats["s-a1"].sends.length).toBe(1);
});

test("publishing: what there is to publish, its steps, its end, and agreeing to what it changes", async () => {
  has([s.app("a1", { updatedAt: Date.now() }), { session: { ...built, dataModel: "orders" } }]);
  await signIn();
  await until(() => row());
  expect(await cloud.apps.get("a1")).toMatchObject({ builder: { name: "Builder", face: "penguin" }, canPublish: true, version: null, publishing: null, publishError: null, newData: null, problem: null, preview: "ready", previewUrl: "https://a1-app--preview.casuro.test" });
  await cloud.apps.publish("a1");
  expect(s.called("microApps/releases:release")).toEqual([{ appId: "a1" }]);
  change("a1", { session: { ...built, dataModel: "orders" }, releases: [release(1, "migrating")] });
  expect(told.apps.at(-1)[1]).toMatchObject({ canPublish: false, publishing: { version: 1, step: "migrating" } });
  expect(row()).toMatchObject({ status: "building", doing: "Publishing" });
  const live = release(1, "live", { dataModel: "orders" });
  change("a1", { app: { liveReleaseId: "r1" }, session: { ...built, dataModel: "orders" }, releases: [live] });
  expect(await cloud.apps.get("a1")).toMatchObject({ canPublish: false, version: 1, publishing: null });
  expect(told.notices).toEqual([{ appId: "a1", title: "a1", body: "Version 1 is live.", kind: "done" }]);
  change("a1", { app: { liveReleaseId: "r1" }, session: { headCommit: "c2", dataModel: "orders, windows" }, releases: [live] });
  expect(await cloud.apps.get("a1")).toMatchObject({ canPublish: true, version: 1, newData: "orders, windows" });
  await expect(cloud.apps.publish("a1")).rejects.toThrow("Agree to it first");
  await cloud.apps.publish("a1", { newData: true });
  expect(s.called("microApps/releases:release").at(-1)).toEqual({ appId: "a1", acceptDataModel: true });
  change("a1", { app: { liveReleaseId: "r1" }, session: { headCommit: "c2" }, releases: [release(2, "failed", { error: "It did not start" }), live] });
  expect(await cloud.apps.get("a1")).toMatchObject({ publishError: "It did not start", version: 1, canPublish: true });
  expect(row().status).toBe("failed");
  expect(told.notices.at(-1)).toMatchObject({ kind: "failed", body: "Publishing failed. Open the app to see why." });
});

test("rename, pause, resume, set up again and delete ask the server, for an app of one's own", async () => {
  s.db["core/auth/index:isOrgAdmin"] = false;
  has([s.app("a1")], [s.app("theirs", { mine: false, status: "live", url: "https://theirs.test" })]);
  await signIn();
  await until(() => row());
  s.opened.length = 0;
  await cloud.apps.openWeb("a1");
  expect(s.opened).toEqual(["https://app.test/apps/a1"]);
  await expect(cloud.apps.rename("a1", " ")).rejects.toThrow("Give the app a name.");
  await cloud.apps.rename("a1", "  Bread   orders ");
  await cloud.apps.pause("a1"); await cloud.apps.resume("a1"); await cloud.apps.retry("a1"); await cloud.apps.remove("a1");
  expect(s.calls.filter((c) => c.name.startsWith("microApps")).map((c) => [c.name, c.args])).toEqual([["microApps/apps:rename", { appId: "a1", name: "Bread orders" }], ["microApps/apps:pause", { appId: "a1" }], ["microApps/apps:resume", { appId: "a1" }], ["microApps/apps:retrySetup", { appId: "a1" }], ["microApps/apps:remove", { appId: "a1" }]]);
  expect(row("theirs").mine).toBe(false);
  for (const go of [() => cloud.apps.get("theirs"), () => cloud.apps.pause("theirs"), () => cloud.apps.send("theirs", "hi")]) await expect(go()).rejects.toThrow("Only its maker or an admin");
});

test("the working copy: its computer is started, kept awake while shown, and started again when asked", async () => {
  has([s.app("a1"), { session: {} }]);
  await signIn();
  await until(() => row());
  const { view } = cloud.apps;
  expect((await cloud.apps.get("a1")).preview).toBe("building");
  await expect(view.open("a1")).rejects.toThrow("There is no page to show yet.");
  expect(view.working("a1")).toBe(true);
  change("a1", { session: built });
  s.wakes = async () => ({ state: "started" });
  expect(await view.open("a1")).toEqual({ url: "https://a1-app--preview.casuro.test/", started: true });
  expect(told.apps.map(([, a]) => a.preview)).toEqual(["building", "ready", "waking", "ready"]);
  expect(await view.open("a1")).toEqual({ url: "https://a1-app--preview.casuro.test/", started: false });
  expect(s.woken).toEqual(["s-a1"]);
  const asked = s.asked.find((a) => a.url.endsWith("/api/flue/apps/s-a1/preview"));
  expect(asked).toMatchObject({ method: "POST", headers: { "x-casuro-account": "org1", authorization: expect.stringMatching(/^Bearer /) } });
  s.wakes = async () => ({ error: "no" });
  await expect(view.wake("a1")).rejects.toThrow("The preview did not start. Try again.");
  expect((await cloud.apps.get("a1")).preview).toBe("failed");
  s.wakes = async () => ({ state: "running" });
  await view.open("a1");
  expect((await cloud.apps.get("a1")).preview).toBe("ready");
  view.close("a1");
});

test("its sign-in: a code for this visit to this app's own working copy, and for nothing else", async () => {
  has([s.app("a1"), { session: built }]);
  await signIn();
  await until(() => row());
  s.does = (_n, { slug, state }) => ({ callbackUrl: `https://${slug}--preview.casuro.test/__casuro/callback?code=k&state=${state}`, code: "k" });
  const at = (more = {}, on = "https://app.test/apps/open/a1-app") => `${on}?${new URLSearchParams({ space: "preview", state: "st", return: "https://a1-app--preview.casuro.test/orders", ...more })}`;
  await expect(cloud.apps.view.enter(at())).rejects.toThrow("could not be opened"); // nothing is shown
  await cloud.apps.view.open("a1");
  const to = new URL(await cloud.apps.view.enter(at()));
  expect(to.host).toBe("a1-app--preview.casuro.test");
  expect(to.searchParams.get("code")).toBe("k");
  expect(s.called("microApps/access:issueHandoff")).toEqual([{ slug: "a1-app", space: "preview", state: "st" }]);
  for (const bad of [at({ space: "live" }), at({ state: "" }), at({}, "https://evil.test/apps/open/a1-app"), at({}, "https://app.test/apps/open/other"), "x"]) await expect(cloud.apps.view.enter(bad)).rejects.toThrow("could not be opened");
  expect(s.called("microApps/access:issueHandoff").length).toBe(1);
  expect(JSON.stringify([told, cloud.state()])).not.toContain("code=k");
});

test("what is live: its own address, read anew after an update, with a sign-in of its own while it is shown", async () => {
  const on = (liveReleaseNumber) => s.app("a1", { slug: "a1-app", status: "live", url: "https://a1-app.casuro.test", liveReleaseNumber });
  has([on(1), { session: built }], [s.app("a2"), {}]);
  await signIn();
  await until(() => row());
  const { view } = cloud.apps, at = `https://app.test/apps/open/a1-app?${new URLSearchParams({ space: "live", state: "st", return: "https://a1-app.casuro.test/orders" })}`;
  s.does = (_n, { slug, state }) => ({ callbackUrl: `https://${slug}.casuro.test/_casuro/callback?code=k&state=${state}`, code: "k" });
  await expect(view.enter(at)).rejects.toThrow("could not be opened"); // it is not shown
  await expect(view.open("a2:live")).rejects.toThrow("This app is not live.");
  expect(await view.open("a1:live")).toEqual({ url: "https://a1-app.casuro.test", started: false });
  expect(new URL(await view.enter(at)).host).toBe("a1-app.casuro.test");
  expect(s.called("microApps/access:issueHandoff")).toEqual([{ slug: "a1-app", space: "live", state: "st" }]);
  s.set("microApps/apps:list", [on(2)]);
  let anew = false;
  await until(() => { void view.open("a1:live").then((v) => { anew ||= v.started; }); return anew; }, "the new version");
  expect((await view.open("a1:live")).started).toBe(false);
  view.close("a1:live");
  await expect(view.enter(at)).rejects.toThrow("could not be opened");
  expect(s.woken).toEqual([]);
});

test("whose sign-in address is taken: Mates' own, and on a developer's computer whatever port it is on", async () => {
  const page = "/apps/open/a1-app?space=preview&state=s", takes = (appUrl, on, rest = page) => Boolean(signInOf(appUrl, on + rest));
  for (const [appUrl, on, is] of [
    ["https://app.getmates.co", "https://app.getmates.co", true], ["https://app.getmates.co", "http://app.getmates.co", false], ["https://app.getmates.co", "https://app.getmates.co:444", false],
    ["https://app.getmates.co", "http://localhost:3000", false], ["https://app.getmates.co", "https://localhost:3000", false], ["https://localhost:3000", "https://localhost:3001", false],
    ["http://localhost:3000", "http://localhost:3000", true], ["http://localhost:3000", "http://localhost:3001", true], ["http://localhost:3000", "http://evil.test:3000", false],
    ["http://localhost:3000", "http://localhost.evil.test:3000", false], ["http://localhost:3000", "https://localhost:3001", false], ["http://staging.test", "http://staging.test:81", false],
  ]) expect([appUrl, on, takes(appUrl, on)]).toEqual([appUrl, on, is]);
  expect(takes("https://app.getmates.co", "https://app.getmates.co", "/apps/open/a1-app?space=live&state=s")).toBe(true);
  for (const bad of ["/apps/open/a1-app?space=other&state=s", "/apps/open/a1-app?space=preview", "/apps/a1-app?space=preview&state=s", "/apps/open/a1/b?space=preview&state=s"]) expect([bad, takes("http://localhost:3000", "http://localhost:3001", bad)]).toEqual([bad, false]);
});

test("activity: turns, routines, calls, failures and versions, newest first, and kept, also signed out", async () => {
  s.db["mates/index:list"] = [s.mate("m1", { name: "Mia", lastMessageAt: Date.now() })];
  has([s.app("a1", { updatedAt: 1000 }), { app: { liveReleaseId: "r2" }, session: built, releases: [release(2, "live"), release(1, "superseded")] }]);
  const signal = (sub, attributes, body) => s.chat.add("m1", { type: "message-appended", message: { id: `g-${sub}`, role: "system", purpose: "dispatch", display: "diagnostic", submissionId: sub, timestamp: new Date().toISOString(), signal: { attributes }, parts: [{ type: "text", text: JSON.stringify(body), state: "done" }] } });
  const pause = () => new Promise((r) => setTimeout(r, 3));
  s.chat.user("m1", "Chase the **Hartley** invoice", "q1"); s.chat.answer("m1", "q1", "Sent.\n\nThey pay on Friday."); s.chat.end("m1", "q1"); await pause();
  signal("q2", { occurrenceId: "r:1" }, { routineId: "r", title: "Morning reviews", prompt: "Read them" }); s.chat.answer("m1", "q2", "Six new ones."); s.chat.end("m1", "q2"); await pause();
  signal("q3", { direction: "inbound", role: "guest", outcome: "message" }, { otherParty: "+14155550142", summary: "Dana pays on Friday.", transcript: [{ speaker: "caller", text: "secret words" }] }); s.chat.end("m1", "q3"); await pause();
  s.chat.user("m1", "Order flour", "q4"); s.chat.end("m1", "q4", "failed", { message: "x" }); await pause();
  s.chat.user("m1", "Never mind", "q5"); s.chat.end("m1", "q5", "aborted");
  await signIn();
  await until(() => row());
  await cloud.activity.get();
  await until(async () => (await cloud.activity.get()).rows.length === 6, "the rows");
  const { rows, cursor } = await cloud.activity.get();
  expect(cursor).toBeNull();
  expect(rows.map((r) => [r.mateId || r.appId, r.kind, r.title])).toEqual([["m1", "error", "Order flour"], ["m1", "call", "Answered a call from +14155550142"], ["m1", "routine", "Morning reviews"], ["m1", "done", "Chase the Hartley invoice"], ["a1", "app", "Published version 2"], ["a1", "app", "Published version 1"]]);
  expect(rows.slice(1, 4).map((r) => r.text)).toEqual(["Dana pays on Friday.", "Six new ones.", "Sent. They pay on Friday."]);
  expect(told.activity).toBeGreaterThan(0);
  s.chat.user("m1", "One more", "q6"); s.chat.answer("m1", "q6", "Done."); s.chat.end("m1", "q6");
  s.set("mates/index:list", [s.mate("m1", { name: "Mia", lastMessageAt: Date.now() + 1000 })]);
  await until(async () => (await cloud.activity.get()).rows[0].title === "One more");
  await cloud.close();
  cloud = make();
  cloud.start();
  expect((await cloud.activity.get()).rows.length).toBe(7);
  await cloud.signOut();
  expect((await cloud.activity.get()).rows.length).toBe(7);
});

test("signed out, an app's chat is still there to read, and nothing in it can be done or is waited for", async () => {
  has([s.app("a1", { name: "Guest list" }), { session: built }]);
  await signIn();
  await until(() => row());
  s.chat.user("s-a1", "A guest list, please", "b1"); s.chat.answer("s-a1", "b1", "It is ready."); s.chat.end("s-a1", "b1");
  await until(async () => (await cloud.apps.chat("a1")).length === 2, "the chat");
  await cloud.signOut();
  const said = async () => (await cloud.apps.chat("a1")).map((i) => i.text);
  expect(await said()).toEqual(["A guest list, please", "It is ready."]);
  expect(await cloud.apps.older("a1")).toBe(false);
  await cloud.close();
  cloud = make();
  cloud.start();
  expect(row()).toMatchObject({ name: "Guest list", doing: null, since: null });
  expect(await said()).toEqual(["A guest list, please", "It is ready."]);
  await expect(cloud.apps.rename("a1", "Guests")).rejects.toThrow("Sign in to Mates Cloud first.");
});

test("the builder's words are the ones its chat on the web has", () => {
  const web = fs.readFileSync(new URL("../apps/web/src/components/apps/app-builder-chat.tsx", import.meta.url), "utf8"), table = /const TOOL_ROWS[^{]*\{([\s\S]*?)\n\};/.exec(web)[1];
  expect(Object.fromEntries([...table.matchAll(/^\s+(\w+): \{.*?running: "([^"]+)", done: "([^"]+)"/gm)].map((m) => [m[1], [m[2], m[3]]]))).toEqual(STEPS);
});
