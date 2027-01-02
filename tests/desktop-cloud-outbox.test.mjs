// A message to a mate on the server has one id for life: it is on the disk before it leaves and until it is known to be taken, whatever happens in between.
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { createCloud } from "../apps/desktop/electron/cloud/index.cjs";
import { createOutbox } from "../apps/desktop/electron/cloud/outbox.cjs";
import { SERVER, standIn, until } from "./desktop-cloud-server.mjs";
import { memoryDisk } from "./desktop-memory-disk.mjs";
import { quickClock } from "./desktop-quick-clock.mjs";

quickClock();
const disk = memoryDisk();
setDefaultTimeout(30_000);
const secrets = { encrypt: (t) => `locked:${t}`, decrypt: (t) => t.replace("locked:", "") };
let dir, s, cloud, all, told, post;

function make(more = {}) {
  told = [];
  const c = createCloud({
    dir, secrets, server: SERVER, clients: s.clients, settle: 10, resend: 20, deviceName: () => "Desk", openLink: (url) => s.opened.push(url),
    // `post`: what happens to a message on its way, in place of the server or around it.
    fetch: (url, init) => (init?.method === "POST" && /\/flue\/mates\/[^/]+$/.test(String(url?.url ?? url)) && post ? post(() => s.fetch(url, init), JSON.parse(init.body)) : s.fetch(url, init)),
    on: { item: (id, i) => told.push([id, i]) }, ...more,
  });
  all.push(c);
  return c;
}
beforeEach(() => { dir = disk.folder(); all = []; post = null; s = standIn(); cloud = make(); });
afterEach(async () => { s.reach(true); for (const c of all) await c.close(); fs.rmSync(dir, { recursive: true, force: true }); });

async function signIn(c = cloud, person) {
  if (person) { s.alive = true; s.person = { ...s.person, id: person }; }
  s.opened.length = 0;
  c.start();
  const done = c.signIn();
  await until(() => s.opened.length, "the browser");
  c.openUrl(s.back());
  await done;
  await until(() => c.state().link === "ready" && c.state().account.credits, "the mates");
}
/** The app dies: nothing is said goodbye to, and what it still had under way goes nowhere. The next one starts on a copy of what was on the disk. */
async function dies(more) {
  const next = disk.folder();
  fs.cpSync(dir, next, { recursive: true });
  const old = cloud, was = dir;
  dir = next; post = null;
  await old.close();
  fs.rmSync(was, { recursive: true, force: true });
  cloud = make(more);
  cloud.start();
}
const kept = () => { try { return JSON.parse(fs.readFileSync(path.join(dir, "outbox.json"), "utf8")); } catch { return []; } };
const lines = async (id = "m1") => (await cloud.chat(id)).map((i) => `${i.kind}${i.queued ? " queued" : ""}${i.sending ? " sending" : ""}: ${i.text}`);
const sends = (id = "m1") => s.chat.of(id).sends.map((x) => x.body);
const LOST = async () => { throw new TypeError("no connection"); };
const quiet = (ms = 120) => new Promise((r) => setTimeout(r, ms));
const answers = (id = "m1") => { const { submissionId } = s.chat.of(id).sends.at(-1); s.chat.answer(id, submissionId, "Done"); s.chat.end(id, submissionId); };

test("the answer is lost after the server took it: it is sent again by itself, and by hand, and is there once", async () => {
  await signIn(); await cloud.chat("m1");
  // The server has it, but nobody hears so, not even through the chat.
  let hidden = true; const got = [];
  post = async (go, body) => { got.push(body); if (hidden) throw new TypeError("no connection"); return go(); };
  await cloud.send("m1", "pay it");
  expect(await lines()).toEqual(["user sending: pay it"]);
  await cloud.send("m1", " pay it "); // Send, pressed again
  expect(kept().length).toBe(1);
  hidden = false;
  await until(() => !kept().length, "the answer");
  expect(new Set(got.map((b) => b.idempotencyKey)).size).toBe(1);
  expect(new Set(got.map((b) => b.body))).toEqual(new Set(["pay it"]));
  expect(sends()).toEqual(["pay it"]);
  expect(await lines()).toEqual(["user: pay it"]);
});

for (const [how, again] of [["202", false], ["409 submission_conflict", true]]) test(`taken twice without an answer, and the repeat is a ${how}: one message, one item`, async () => {
  await signIn(); await cloud.chat("m1");
  s.chat.lose("m1", 2); s.chat.changed("m1", again);
  await cloud.send("m1", "pay it");
  await until(() => !kept().length, "the outbox to empty");
  await cloud.send("m1", "and this"); // another one is another one
  expect((await lines()).filter((l) => l.endsWith("pay it"))).toEqual(["user: pay it"]);
  expect(sends()[0]).toBe("pay it");
  expect(sends().filter((t) => t === "pay it").length).toBe(1);
});

test("409 agent_instance_exists is no yes: the message is the person's again at the first try, and stays open at a later one", async () => {
  await signIn(); await cloud.chat("m1");
  s.chat.of("m1").refuse = s.refusals.exists;
  await expect(cloud.send("m1", "one")).rejects.toThrow("could not be sent");
  expect([kept(), await lines()]).toEqual([[], []]);
  let n = 0;
  post = (go) => (n++ ? go() : LOST());
  await cloud.send("m1", "two");
  await until(() => n > 3, "more tries");
  expect(await lines()).toEqual(["user sending: two"]);
  s.chat.of("m1").refuse = null;
  await until(() => sends().length, "the message to go");
  await until(() => !kept().length);
  expect(sends()).toEqual(["two"]);
});

test("out of credits is a refusal at the first try only; later the message stays open, and the chat says whether it is there", async () => {
  await signIn(); await cloud.chat("m1");
  s.chat.of("m1").refuse = s.refusals.credits;
  await expect(cloud.send("m1", "one")).rejects.toThrow("Out of credits. Your message was not sent.");
  expect([kept(), await lines()]).toEqual([[], []]);
  // Taken, not a word of it, and from then on 402: the server's name for it is made of its id.
  let n = 0;
  post = (go) => (n++ ? go() : LOST());
  await cloud.send("m1", "two");
  // The chat, which does not exist yet, is looked at steadily, however far apart the tries have come to be.
  const looks = () => { const last = s.asked.findLastIndex((a) => a.method === "POST" && a.url.endsWith("/mates/m1")); return s.asked.slice(last + 1).filter((a) => a.url.includes("view=history")).length; };
  await until(() => n > 3 && looks() > 2, "more tries, and more looks than tries");
  expect(await lines()).toEqual(["user sending: two"]);
  const [{ id }] = kept(), sub = `sub_ik_${createHash("sha256").update(`flue-submission-key\nMate\nm1\ndesktop:${id}`).digest("hex").slice(0, 32)}`;
  s.chat.user("m1", "two", "sub_ik_of-another-device"); // the same words, but not this message
  await quiet();
  expect(kept().length).toBe(1);
  s.chat.user("m1", "two", sub);
  await until(() => !kept().length, "the chat to say so");
  expect(await lines()).toEqual(["user: two", "user: two"]);
  expect((await cloud.chat("m1")).at(-1).id).toBe(id);
});

test("the app dies before the message leaves, while it is on its way, and after it was taken: it is there once each time", async () => {
  await signIn(); await cloud.chat("m1");
  // Before: it still waits for what must be copied first.
  cloud = await (async () => { await cloud.close(); const c = make({ beforeSend: () => new Promise(() => {}) }); c.start(); await until(() => c.state().link === "ready"); return c; })();
  await cloud.chat("m1");
  void cloud.send("m1", "one");
  await until(() => kept().length);
  await quiet(30);
  expect([sends(), kept()[0].open]).toEqual([[], undefined]);
  await dies();
  expect(await lines()).toEqual(["user sending: one"]); // at once, before there is a connection
  await until(() => sends().length === 1 && !kept().length, "the first");
  answers(); await until(() => cloud.state().mates[0].status === "idle");
  // During: the server never saw it.
  post = () => new Promise(() => {});
  void cloud.send("m1", "two");
  await until(() => kept()[0]?.open);
  await dies();
  await until(() => sends().length === 2 && !kept().length, "the second");
  answers(); await until(async () => (await lines()).at(-1) === "mate: Done" && cloud.state().mates[0].status === "idle");
  // After: the server has it, the app never heard, and did not read the chat either.
  let taken = false;
  post = async (go) => { await go(); taken = true; return new Promise(() => {}); };
  void cloud.send("m1", "three");
  await until(() => taken);
  const was = kept();
  await dies();
  fs.writeFileSync(path.join(dir, "outbox.json"), JSON.stringify(was)); cloud = (await cloud.close(), make()); cloud.start();
  await until(() => !kept().length, "the third");
  expect(sends()).toEqual(["one", "two", "three"]);
  await until(() => cloud.state().link === "ready");
  expect((await lines()).filter((l) => l.startsWith("user"))).toEqual(["user: one", "user: two", "user: three"]);
});

test("what waits its turn is on the disk too, and goes out in its order after the app died", async () => {
  await signIn(); await cloud.chat("m1");
  await cloud.send("m1", "one"); await cloud.send("m1", "two"); await cloud.send("m1", "three");
  expect(kept().map((e) => [e.text, e.queued])).toEqual([["two", true], ["three", true]]);
  await dies();
  expect(await lines()).toContain("user queued: three");
  await until(() => cloud.state().link === "ready");
  await quiet();
  expect(sends()).toEqual(["one"]); // it is still at work
  answers(); await until(() => sends().length === 2);
  answers(); await until(() => sends().length === 3);
  expect(sends()).toEqual(["one", "two", "three"]);
  await until(() => !kept().length);
});

test("one that waited its turn and is refused goes back in line, says so, and nothing goes by itself until something is sent", async () => {
  await signIn(); await cloud.chat("m1");
  await cloud.send("m1", "one"); await cloud.send("m1", "two");
  s.chat.of("m1").refuse = s.refusals.credits;
  answers();
  await until(async () => (await lines()).some((l) => l.startsWith("error: Out of credits")));
  expect((await lines()).slice(-2)).toEqual(["user queued: two", "error: Out of credits. Your message was not sent."]);
  s.chat.of("m1").refuse = null;
  await quiet();
  expect(sends()).toEqual(["one"]);
  await cloud.send("m1", "three"); // the person's own goes first, as before
  answers(); await until(() => sends().length === 3);
  expect(sends()).toEqual(["one", "three", "two"]);
});

test("another person's sign-in keeps the outbox of the first, and never sends it as the other", async () => {
  await signIn(); await cloud.chat("m1");
  post = LOST;
  await cloud.send("m1", "Ada's");
  await until(() => kept().length === 1);
  await cloud.signOut();
  expect((await lines()).at(-1)).toBe("user sending: Ada's");
  const people = [];
  post = (go, body) => { people.push([s.person.id, body.body]); return go(); };
  await signIn(cloud, "user_2"); // the same mate is in their list as well
  await cloud.chat("m1"); await quiet();
  expect(await lines()).toEqual([]);
  expect(cloud.open("m1")).toBeNull();
  await cloud.send("m1", "Bo's");
  expect(kept().map((e) => [e.text, e.by.person])).toEqual([["Ada's", "user_1"]]);
  answers(); await until(() => cloud.state().mates[0].status === "idle");
  await cloud.signOut(); await cloud.close(); cloud = make();
  expect(people).toEqual([["user_2", "Bo's"]]);
  await signIn(cloud, "user_1");
  await until(() => !kept().length, "Ada's own to go");
  expect(people).toEqual([["user_2", "Bo's"], ["user_1", "Ada's"]]);
});

test("nothing leaves before `beforeSend` has come through, every time", async () => {
  const did = []; let ok = true;
  cloud = make({ beforeSend: async (id) => { did.push(`copy ${id}`); await quiet(5); if (!ok) throw new Error("out of reach"); did.push("copied"); } });
  await signIn(); await cloud.chat("m1");
  let lose = 1;
  post = (go, b) => { did.push(b.body); return lose-- > 0 ? LOST() : go(); };
  await cloud.send("m1", "one");
  expect(did).toEqual(["copy m1", "copied", "one", "copy m1", "copied", "one"]);
  did.length = 0; await cloud.send("m1", "two"); answers();
  await until(() => sends().length === 2);
  expect(did).toEqual(["copy m1", "copied", "two"]);
  answers(); await until(() => cloud.state().mates[0].status === "idle");
  did.length = 0; ok = false;
  await cloud.send("m1", "three");
  await until(() => did.length > 3);
  expect([did.includes("three"), await lines().then((l) => l.at(-1))]).toEqual([false, "user sending: three"]);
  ok = true;
  await until(() => sends().length === 3 && !kept().length);
});

test("Stop takes back a message that has not left", async () => {
  cloud = make({ beforeSend: () => new Promise(() => {}) });
  await signIn(); await cloud.chat("m1");
  const sending = cloud.send("m1", "one").catch((e) => e.message);
  await until(() => kept().length);
  await cloud.stop("m1");
  expect(await sending).toBe("Stopped. Your message was not sent.");
  expect([kept(), await lines(), s.chat.of("m1").aborts]).toEqual([[], [], 0]);
});

test("an open job: at work when last seen, or a message without an answer, while it is out of reach, also after a restart", async () => {
  cloud = make({ lostAfter: 50 });
  await signIn(); await cloud.chat("m1");
  expect(cloud.open("m1")).toBeNull();
  await cloud.send("m1", "one");
  expect(cloud.open("m1")).toBeNull(); // in reach
  await until(() => cloud.state().mates[0].status === "working");
  s.reach(false);
  await until(() => cloud.state().link === "offline", "the lost line");
  expect([cloud.open("m1"), cloud.open("m2")]).toEqual(["job", null]);
  await dies({ lostAfter: 50, tokenAgain: 10 });
  await until(() => cloud.state().link === "offline");
  expect(cloud.open("m1")).toBe("job");
  s.reach(true); await until(() => cloud.state().link === "ready");
  answers();
  await until(() => !JSON.parse(fs.readFileSync(path.join(dir, "last.json"), "utf8")).jobs.m1, "the end of it");
  await cloud.signOut();
  expect(cloud.open("m1")).toBeNull();
});

test("words said here go up in batches, once, and those of other Macs come down without this one's own", async () => {
  s.keepsMac();
  await signIn();
  expect(cloud.keepsMac("m1")).toBe(true);
  s.saidOnMac("m1", "Laptop", "user", "from the laptop");
  await cloud.chat("m1");
  const items = Array.from({ length: 230 }, (_, i) => ({ id: `i${i}`, at: 1000 + i, kind: i % 2 ? "mate" : "user", text: `n${i}`, ...(i % 2 ? { agent: "claude" } : {}) }));
  expect(await cloud.copyUp("m1", items)).toEqual({ ok: true });
  await cloud.copyUp("m1", items.slice(-3));
  await cloud.copyUp("m1", [{ itemId: "n1", at: 1, role: "mate", text: "mine", kind: "notes" }, ...Array.from({ length: 6 }, (_, i) => ({ itemId: `big${i}`, at: 2, role: "user", text: "€".repeat(150_000) }))]);
  const calls = s.called("mates/macItems:add");
  expect(calls.map((c) => c.items.length)).toEqual([100, 100, 30, 3, 5, 2]);
  expect(calls[4].items[0]).toEqual({ itemId: "n1", at: 1, role: "mate", text: "mine", kind: "notes" });
  for (const c of calls) expect(Buffer.byteLength(JSON.stringify(c))).toBeLessThan(2_000_000);
  expect({ ...calls[0], items: calls[0].items.slice(0, 2) }).toMatchObject({ mateId: "m1", deviceName: "Desk", items: [{ itemId: "i0", at: 1000, role: "user", text: "n0" }, { itemId: "i1", role: "mate", agent: "claude" }] });
  expect(new Set(calls.map((c) => c.deviceId)).size).toBe(1);
  expect(s.macs.m1.length).toBe(238);
  await until(() => cloud.fromMacs("m1").length);
  expect(cloud.fromMacs("m1")).toMatchObject([{ id: "Laptop-1", kind: "user", text: "from the laptop", on: "Laptop" }]);
  s.saidOnMac("m1", "Laptop", "mate", "and its answer");
  await until(() => told.some(([id, i]) => id === "m1" && i.text === "and its answer" && i.on === "Laptop"));
  expect(told.some(([, i]) => i.id === "i0")).toBe(false);
  const { deviceId } = calls[0];
  await cloud.close(); cloud = make(); cloud.start();
  expect(cloud.fromMacs("m1").map((i) => i.text)).toEqual(["from the laptop", "and its answer"]); // as last seen
  await until(() => cloud.state().link === "ready");
  await cloud.copyUp("m1", [{ id: "x", at: 1, kind: "user", text: "x" }]);
  expect(s.called("mates/macItems:add").at(-1).deviceId).toBe(deviceId);
});

test("a copy to share is marked both ways, and only for a server that knows of it", async () => {
  s.keepsMac();
  await signIn();
  await cloud.chat("m1");
  const ready = (id) => [{ itemId: id, at: 1, role: "mate", text: "Ready.", share: true }];
  await cloud.copyUp("m1", ready("a"));
  expect(s.called("mates/macItems:add").at(-1).items[0]).toMatchObject({ itemId: "a", share: true });
  s.saidOnMac("m1", "Laptop", "mate", "Ready there.", { share: true });
  await until(() => cloud.fromMacs("m1").length);
  expect(cloud.fromMacs("m1")[0]).toMatchObject({ share: true });
  s.macShare = false; s.keepsMac(); await until(() => cloud.state().link === "ready"); await new Promise((r) => setTimeout(r, 50));
  await cloud.copyUp("m1", ready("b"));
  expect(s.called("mates/macItems:add").at(-1).items[0]).not.toHaveProperty("share");
});

test("copying rejects when the line is lost under it, and a server without the table is known by its list", async () => {
  cloud = make({ lostAfter: 50 });
  await signIn();
  expect(cloud.keepsMac("m1")).toBe(false);
  s.keepsMac(); await until(() => cloud.keepsMac("m1"));
  s.reach(false);
  await expect(cloud.copyUp("m1", [{ id: "a", at: 1, kind: "user", text: "a" }])).rejects.toThrow("no connection");
  await until(() => cloud.state().link === "offline");
  await expect(cloud.copyUp("m1", [{ id: "a", at: 1, kind: "user", text: "a" }])).rejects.toThrow("no connection");
});

test("a mate made twice with this Mac's id is one, and a server from before is not asked with it for good", async () => {
  await signIn();
  s.does = (name, args) => { if (name !== "mates/index:create") return null; setTimeout(() => s.set("mates/index:list", [...s.db["mates/index:list"], s.mate("m3", args)]), 5); return "m3"; };
  expect(await cloud.create({ name: "Nia", clientId: "c1" })).toBe("m3");
  expect(s.called("mates/index:create").map((c) => c.clientId)).toEqual([undefined]);
  s.set("mates/index:list", []); // no mate says what the server can
  await cloud.create({ name: "Nia", clientId: "c1" });
  expect(s.called("mates/index:create").slice(1).map((c) => c.clientId)).toEqual(["c1", undefined]);
  s.keepsMac();
  await until(() => cloud.keepsMac("m3"));
  expect([await cloud.create({ name: "Nia", clientId: "c2" }), await cloud.create({ name: "Nia", clientId: "c2" })]).toEqual(["m3", "m3"]);
});

test("a file that cannot be read is put aside, and one that cannot be written sends nothing", async () => {
  const file = path.join(dir, "outbox.json");
  fs.writeFileSync(file, "{half");
  expect(createOutbox(file).mates({ server: "s", person: "p" })).toEqual([]);
  expect(fs.readFileSync(`${file}.unreadable`, "utf8")).toBe("{half");
  await signIn(); await cloud.chat("m1");
  fs.mkdirSync(`${file}.tmp`);
  await expect(cloud.send("m1", "one")).rejects.toThrow("could not be kept on this Mac");
  expect([sends(), await lines()]).toEqual([[], []]);
});
