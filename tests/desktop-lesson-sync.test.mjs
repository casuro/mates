import { afterEach, beforeEach, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createLessons } from "../apps/desktop/electron/lessons.cjs";
import { createCloudLessons } from "../apps/desktop/electron/cloud/lessons.cjs";
import { createLessonLinks } from "../apps/desktop/electron/cloud/lesson-links.cjs";
import { createCloud } from "../apps/desktop/electron/cloud/index.cjs";
import { SERVER, standIn, until } from "./desktop-cloud-server.mjs";

// The person's lessons, on this Mac and in their account. The files are real, the server is the stand-in's.

const APP = "https://app.test", FAR = "There is no connection.", SAMPLE = "make-a-checklist-in-notes";
const one = { title: "Write a mail", description: "A first one", body: "1. Open Mail\n2. Press New Message" }, other = { title: "Close the till", description: "", body: "1. Open Numbers" };
let root, s, lessons, cloud, who, online, told, before;

/** The server's own functions, as the app's `ask` gives them. `before(name)`: something happens just before one is answered. */
async function ask(kind, name, args) {
  if (!online) throw Object.assign(new Error(FAR), { far: true });
  await before?.(name);
  const client = { query: "query", mutation: "mutation" }[kind], [where, fn] = name.split(".");
  try { return await new s.clients.ConvexClient("")[client](s.clients.anyApi.lessons[where][fn], args); } catch (e) { throw e.data?.code ? Object.assign(new Error(e.data.message), { code: e.data.code }) : e; }
}
function start() {
  lessons = createLessons({ dir: path.join(root, "wingmate", "lessons"), saved: (id) => { cloud?.saved(id).catch((e) => told.push(e.message)); } });
  cloud = createCloudLessons({ file: path.join(root, "cloud", "lessons.json"), lessons: () => lessons, links: createLessonLinks({ appUrl: () => APP }), whose: () => who, signedIn: () => Boolean(who) && !who.over, appUrl: () => APP, ask, far: FAR, changed: () => told.push("changed"), tell: (words) => told.push(words), wait: 200, look: 150, again: 20 });
}
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "lesson-sync-")); told = []; before = null; online = true; who = { server: "cloud", person: "ana" };
  s = standIn(); s.lessons = new Map(); cloud = null;
  start();
});
afterEach(async () => { await idle(); fs.rmSync(root, { recursive: true, force: true }); });

/** Everything asked for so far is done. */
const idle = async () => { await cloud.stop("nothing of the kind"); await Bun.sleep(1); await cloud.stop("nothing of the kind"); };
const meet = async () => { cloud.look(); await idle(); };
const here = () => lessons.list().filter((l) => l.id !== SAMPLE).map((l) => [l.id, l.body]).sort(), there = () => [...s.lessons.values()].map((l) => [l.title, l.body]).sort();
const keyOf = (title) => [...s.lessons.values()].find((l) => l.title === title).key;
const write = async (lesson) => { const id = lessons.put(lesson); await idle(); return id; };
const fileOf = (id) => path.join(root, "wingmate", "lessons", `${id}.md`);
const aside = () => { try { return fs.readdirSync(path.join(root, "wingmate", "removed-lessons")); } catch { return []; } };
const saves = () => s.calls.filter((c) => c.name === "lessons/lessons:save").length;
const body = (text) => ({ ...one, body: text });

test("a lesson written here goes to the account, one written there comes here, and then nothing is sent any more", async () => {
  await write(one);
  expect(there()).toEqual([[one.title, one.body]]);
  s.saveLesson({ key: "from-the-web", ...other });
  await meet();
  expect(here()).toEqual([["close-the-till", other.body], ["write-a-mail", one.body]]);
  expect(told).toEqual(["changed"]);
  const { length } = s.calls;
  await meet(); start(); await meet();
  expect(s.calls).toHaveLength(length);
});

test("the sample is not sent before somebody wrote in it", async () => {
  await meet();
  expect(there()).toEqual([]);
  const sample = lessons.list()[0];
  await write({ ...sample, body: "1. Open Notes" });
  expect(there()).toEqual([[sample.title, "1. Open Notes"]]);
});

test("a change goes over from the side it was made on, by hand too", async () => {
  const id = await write(one);
  await write({ id, ...body("1. Here") });
  expect(there()).toEqual([[one.title, "1. Here"]]);
  fs.writeFileSync(fileOf(id), fs.readFileSync(fileOf(id), "utf8").replace("1. Here", "1. By hand"));
  await meet();
  expect(there()).toEqual([[one.title, "1. By hand"]]);
  s.saveLesson({ key: keyOf(one.title), ...body("1. There") });
  await meet();
  expect(here()).toEqual([[id, "1. There"]]);
  expect(there()).toEqual([[one.title, "1. There"]]);
});

test("changed on both sides, both stay: the server's under the lesson, this one beside it", async () => {
  const id = await write(one);
  online = false; await write({ id, ...body("1. Here") }); online = true;
  s.saveLesson({ key: keyOf(one.title), ...body("1. There") });
  await meet();
  expect(here()).toEqual([[id, "1. There"], [`${id}-2`, "1. Here"]]);
  expect(there()).toEqual([[one.title, "1. Here"], [one.title, "1. There"]]);
  await meet();
  expect(here()).toHaveLength(2);
});

test("the same change on both sides makes no second one", async () => {
  const id = await write(one);
  online = false; await write({ id, ...body("1. Same") }); online = true;
  s.saveLesson({ key: keyOf(one.title), ...body("1. Same") });
  await meet();
  expect([here().length, there().length]).toEqual([1, 1]);
});

test("written in while the server's text was on its way: nothing of it is lost", async () => {
  const id = await write(one);
  s.saveLesson({ key: keyOf(one.title), ...body("1. There") });
  before = (name) => { if (name === "lessons.get") { before = null; lessons.put({ id, ...body("1. Just now") }); } };
  await meet();
  expect(here().map((l) => l[1]).sort()).toEqual(["1. Just now", "1. There"]);
});

test("deleted here it goes there, and its name is free at once", async () => {
  const id = await write(one);
  online = false; lessons.remove(id); cloud.removed(id); await write({ ...one, body: "1. Another" }); online = true;
  await meet();
  expect(there()).toEqual([[one.title, "1. Another"]]);
});

test("a file that is merely gone takes neither the lesson nor its link from the account: it comes back under its name", async () => {
  const id = await write(one); await write(other); await cloud.share(id); await idle();
  fs.renameSync(fileOf(id), fileOf("My own name")); await meet(); // in the Finder
  const { key, token } = [...s.lessons.values()].find((l) => l.title === one.title);
  expect([here(), cloud.shared(), s.lessons.size]).toEqual([[["My own name", one.body], ["close-the-till", other.body]], ["My own name"], 2]);
  fs.rmSync(fileOf("My own name")); fs.rmSync(fileOf("close-the-till")); await meet();
  expect([here(), s.lessons.size, s.lessons.get(key).token, cloud.shared()]).toEqual([[["My own name", one.body], ["close-the-till", other.body]], 2, token, ["My own name"]]);
  lessons.remove("My own name"); cloud.removed("My own name"); await idle(); // in the app
  expect([s.lessons.has(key), here().length]).toEqual([false, 1]);
});

test("renamed by hand and deleted in the account, it goes here too", async () => {
  const id = await write(one); await write(other);
  fs.renameSync(fileOf(id), fileOf("elsewhere")); s.removeLesson(keyOf(one.title)); await meet();
  expect([here().length, there().length, aside().length]).toEqual([1, 1, 1]);
});

test("written somewhere else between the look and the sending, by a save or by Share, both stay", async () => {
  const id = await write(one), just = (fn, text) => (before = (name) => { if (name === fn) { before = null; s.saveLesson({ key: keyOf(one.title), ...body(text) }); } });
  online = false; await write({ id, ...body("1. Here") }); online = true;
  just("lessons.save", "1. Web"); await meet();
  const two = [[id, "1. Web"], [`${id}-2`, "1. Here"]];
  expect([here(), there().map((l) => l[1])]).toEqual([two, ["1. Here", "1. Web"]]);
  s.lessons.forEach((l) => { if (l.body === "1. Here") l.title = "Other"; }); // so that keyOf finds the first
  online = false; await write({ id, ...body("1. Here too") }); online = true;
  just("shared.share", "1. Web too");
  await expect(cloud.share(id)).rejects.toThrow("so both are in your Library now");
  await idle();
  expect([here().map((l) => l[1]).sort(), [...s.lessons.values()].some((l) => l.token)]).toEqual([["1. Here", "1. Here too", "1. Web too"], false]);
});

test("deleted somewhere else between the look and the sending, what was written here stays", async () => {
  const id = await write(one), key = keyOf(one.title);
  online = false; await write({ id, ...body("1. Here") }); online = true;
  before = (name) => { if (name === "lessons.save") { before = null; s.removeLesson(key); } };
  await meet();
  expect([here(), there()]).toEqual([[[id, "1. Here"]], [[one.title, "1. Here"]]]);
});

test("what was shared is what the next change is made from: nothing is asked for again", async () => {
  const id = await write(one); await cloud.share(id); await idle();
  const { length } = s.calls; await write({ id, ...body("1. Newer") }); await meet();
  expect([s.calls.slice(length).map((c) => c.name), there()]).toEqual([["lessons/lessons:save"], [[one.title, "1. Newer"]]]);
});

test("shared and written in at once, it is still one lesson", async () => {
  const id = await write(one);
  online = false; await write({ id, ...body("1. a") }); online = true;
  await cloud.share(id); lessons.put({ id, ...body("1. b") }); await idle(); await meet();
  expect([here(), there()]).toEqual([[[id, "1. b"]], [[one.title, "1. b"]]]);
});

test("names the disk takes for the same one are two lessons, also from the account", async () => {
  for (const [a, b] of [["Caf\u00e9", "Cafe\u0301"], ["Straße", "Strasse"]]) {
    await write({ title: a, description: "", body: "1. Mine" }); s.saveLesson({ key: `from-the-web-${a.length}`, title: b, body: "1. Web" });
    await meet(); await meet();
  }
  expect([here().map((l) => l[1]).sort(), there().length]).toEqual([["1. Mine", "1. Mine", "1. Web", "1. Web"], 4]);
});

test("deleted there it goes here too, and is put aside, not erased", async () => {
  await write(one); await write(other);
  s.removeLesson(keyOf(one.title));
  await meet();
  expect(here()).toEqual([["close-the-till", other.body]]);
  expect(aside()).toHaveLength(1);
  expect(told).toEqual(["changed"]);
});

test("deleted on one side and changed on the other, it stays", async () => {
  const a = await write(one), b = await write(other);
  online = false; await write({ id: a, ...body("1. Here") }); lessons.remove(b); cloud.removed(b); await idle(); online = true;
  s.removeLesson(keyOf(one.title)); s.saveLesson({ key: keyOf(other.title), ...other, body: "1. There" });
  await meet();
  expect(here()).toEqual([["close-the-till", "1. There"], ["write-a-mail", "1. Here"]]);
  expect(there()).toEqual([[other.title, "1. There"], [one.title, "1. Here"]]);
});

test("no list, an empty one, or none of a list takes nothing away", async () => {
  await write(one); await write(other);
  const all = s.lessons, real = ask;
  s.lessons = new Map(); await meet();
  expect(here()).toHaveLength(2);
  s.lessons = null; await meet(); // a server without them
  online = false; await meet(); online = true;
  s.lessons = { values: () => null }; await meet();
  expect([here().length, aside(), real === ask]).toEqual([2, [], true]);
  s.lessons = all; await meet();
  expect([here().length, there().length]).toEqual([2, 2]);
});

test("a folder that is gone is no wish to delete: everything comes back", async () => {
  await write(one); await write(other);
  fs.rmSync(path.join(root, "wingmate"), { recursive: true });
  await meet();
  expect(here()).toHaveLength(2);
  expect(there()).toHaveLength(2);
});

test("somebody else who signs in gets none of them, and takes none away", async () => {
  await write(one);
  const ana = s.lessons;
  who = { server: "cloud", person: "ben" }; s.lessons = new Map([["ben-has-one", { key: "ben-has-one", ...other, token: null, updatedAt: 5 }]]);
  await meet(); await write({ title: "Of Ben", description: "", body: "1. Ben" });
  expect(there()).toEqual([[other.title, other.body], ["Of Ben", "1. Ben"]]);
  expect(here()).toHaveLength(3);
  who = { server: "own https://x", person: "ana" }; s.lessons = new Map(); // the same id on another server
  await meet();
  expect(there()).toEqual([]);
  who = { server: "cloud", person: "ana" }; s.lessons = ana;
  await meet();
  expect(there()).toEqual([[one.title, one.body]]);
});

test("an answer that comes after somebody else signed in is not used", async () => {
  await write(one); await write(other);
  const ana = s.lessons;
  before = (name) => { if (name === "lessons.list") { before = null; who = { server: "cloud", person: "ben" }; s.lessons = new Map([["ben-has-one", { key: "ben-has-one", title: "Of Ben", description: "", body: "1. Ben", token: null, updatedAt: 5 }]]); } };
  cloud.look(); await idle();
  expect(here()).toHaveLength(2);
  expect(ana.size).toBe(2);
  expect(s.lessons.size).toBe(1);
});

test("signed out everything works, and goes to the account once there is one", async () => {
  who = null;
  const id = await write(one); await write({ id, ...body("1. Here") });
  expect([saves(), told]).toEqual([0, []]);
  who = { server: "cloud", person: "ana" };
  await meet();
  expect(there()).toEqual([[one.title, "1. Here"]]);
});

test("what cannot be taught is left alone on both sides", async () => {
  const id = await write(one);
  fs.writeFileSync(fileOf("broken"), "---\nno name\n---\n"); fs.writeFileSync(fileOf("long"), `# Long\n\n1. ${"x".repeat(21_000)}`);
  s.saveLesson({ key: "too-many-steps", title: "Many", body: Array.from({ length: 31 }, (_, i) => `${i + 1}. Step`).join("\n") });
  fs.writeFileSync(fileOf(id), "");
  s.saveLesson({ key: keyOf(one.title), ...body("1. There") });
  await meet();
  expect(fs.readFileSync(fileOf(id), "utf8")).toBe("");
  expect(here().map(([i]) => i)).toEqual(["broken", "long", id]);
  expect(s.lessons.size).toBe(2);
  const why = told.filter((t) => t !== "changed");
  expect(why).toEqual(['The lesson "Many" in your account cannot be used on this Mac. A lesson has at most 30 steps. This one has 31.']);
  await expect(cloud.find("too-many-steps")).rejects.toThrow("at most 30 steps");
  const { length } = s.calls; await meet();
  expect([s.calls.slice(length), told.filter((t) => t !== "changed")]).toEqual([[], why]);
});

test("an answer that got lost makes no second lesson", async () => {
  before = (name) => { if (name === "lessons.save") { before = null; s.saveLesson({ key: JSON.parse(fs.readFileSync(path.join(root, "cloud", "lessons.json"), "utf8")).lessons[0].key, ...one }); throw Object.assign(new Error(FAR), { far: true }); } };
  await write(one);
  await meet();
  expect([here().length, s.lessons.size]).toEqual([1, 1]);
});

test("what the server refuses is said once, for a lesson that is not shared too", async () => {
  const no = () => { before = (name) => { if (name === "lessons.save") throw new Error("You already have 200 lessons."); }; };
  no(); const id = await write(one); await write(other); await meet();
  expect(told).toEqual(["Saved on this Mac. You already have 200 lessons."]);
  before = null; await meet(); await cloud.share(id); await idle(); no(); told = [];
  await write({ id, ...body("1. Newer") });
  expect(told).toEqual([]);
  expect(here()).toContainEqual([id, "1. Newer"]);
});

test("one that the server refuses does not keep the others back", async () => {
  who = null; await write(one); await write(other); who = { server: "cloud", person: "ana" };
  before = (name) => { if (name === "lessons.save") { before = null; throw new Error("You already have 200 lessons."); } };
  await meet();
  expect(s.lessons.size).toBe(1);
  await meet();
  expect(s.lessons.size).toBe(2);
});

test("without the file of what is known, or with one that cannot be read, nothing is there twice", async () => {
  await write(one); await write(other);
  const file = path.join(root, "cloud", "lessons.json");
  for (const text of ["{ half", '{"lessons":[null,{"of":1},{"of":"cloud ana","id":"x","key":"../.."}],"added":7}']) {
    await idle(); fs.writeFileSync(file, text); start(); await meet();
    expect([here().length, there().length]).toEqual([2, 2]);
  }
  expect(fs.readdirSync(path.dirname(file)).some((n) => n.startsWith("lessons.json.unreadable-"))).toBe(true);
  expect(fs.readFileSync(file, "utf8")).not.toContain("../..");
});

// ---- links ----

test("shared, it keeps its link while it is changed, and gets another one after it was stopped", async () => {
  const id = await write(one), link = await cloud.share(id), key = keyOf(one.title);
  expect(link).toMatch(/^https:\/\/app\.test\/lesson\/[\w-]{43}$/);
  await write({ id, ...body("1. Newer") });
  expect([await cloud.share(id), keyOf(one.title), there()]).toEqual([link, key, [[one.title, "1. Newer"]]]);
  expect(cloud.shared()).toEqual([id]);
  expect(fs.readFileSync(fileOf(id), "utf8")).not.toContain(key);
  await cloud.stop(id); await meet();
  expect([cloud.shared(), s.lessons.size]).toEqual([[], 1]);
  const again = await cloud.share(id);
  expect(again).not.toBe(link);
  s.lessons.get(key).token = null; await meet(); // stopped in the web app
  expect(cloud.shared()).toEqual([]);
});

test("a shared lesson that could not follow says so, and follows later", async () => {
  const id = await write(one); await cloud.share(id); await idle();
  online = false; await write({ id, ...body("1. Newer") });
  expect(told).toEqual(["Saved on this Mac. The shared lesson is updated once there is a connection."]);
  who.over = true; await write({ id, ...body("1. Newest") });
  expect(told.at(-1)).toBe("Saved on this Mac. The shared lesson is updated once you sign in.");
  who.over = false; online = true; await meet();
  expect(there()).toEqual([[one.title, "1. Newest"]]);
});

test("sharing says why it cannot be done", async () => {
  const id = await write(one);
  online = false; await expect(cloud.share(id)).rejects.toThrow(FAR); online = true;
  who.over = true; await expect(cloud.share(id)).rejects.toThrow("Sign in to Mates Cloud first."); who.over = false;
  await expect(cloud.share("../../etc")).rejects.toThrow("There is no such lesson.");
  before = () => new Promise(() => {}); await expect(cloud.share(id)).rejects.toThrow(FAR); before = null; // never answered
});

test("the same link again brings the newest text, and a second one only beside what the person wrote", () => {
  const link = `${APP}/lesson/${"t".repeat(43)}`, found = (text) => cloud.add(link, { title: "Of Mia", description: "", body: text });
  const id = found("1. First");
  expect([found("1. Second"), lessons.draft(id).body]).toEqual([id, "1. Second"]);
  lessons.put({ id, title: "Of Mia", description: "", body: "1. Mine" });
  const two = found("1. Third");
  expect([two, lessons.draft(id).body, lessons.draft(two).body]).toEqual([`${id}-2`, "1. Mine", "1. Third"]);
  expect(found("1. Fourth")).toBe(two);
  lessons.remove(two); cloud.removed(two);
  expect(found("1. Fifth")).toBe(two);
  expect(() => cloud.add("https://evil.test/lesson/" + "t".repeat(43), one)).toThrow("not connected to");
});

test("one's own link leads to the lesson it was made from", async () => {
  const id = await write(one), link = await cloud.share(id);
  expect([cloud.add(link, body("1. Older")), here()]).toEqual([id, [[id, one.body]]]);
});

test("a lesson of the web app is found by its key, also while it is on its way", async () => {
  s.saveLesson({ key: "from-the-web", ...one });
  expect(await cloud.find("from-the-web")).toBe("write-a-mail");
  setTimeout(() => s.saveLesson({ key: "a-bit-later", ...other }), 50);
  expect(await cloud.find("a-bit-later")).toBe("close-the-till");
  await expect(cloud.find("never-there")).rejects.toThrow("This lesson is not in your account.");
  online = false; await expect(cloud.find("never-there")).rejects.toThrow(FAR);
  who = null; await expect(cloud.find("never-there")).rejects.toThrow("Sign in to open this lesson.");
});

// ---- in the whole of the cloud ----

test("signed in, lessons follow the account live, also out of reach and back, and a deleted account takes none along", async () => {
  await idle();
  const kept = { encrypt: (t) => t, decrypt: (t) => t }, news = [];
  const whole = createCloud({ dir: path.join(root, "cloud"), secrets: kept, server: SERVER, clients: s.clients, settle: 10, openLink: (url) => s.opened.push(url), lessons: () => lessons, on: { lessons: () => news.push(1) },
    fetch: async (input, init) => (String(input).endsWith("/api/account/delete") ? (s.lessons.clear(), s.tell("lessons/lessons:list"), await Bun.sleep(30), Response.json({ ok: true })) : s.fetch(input, init)) });
  cloud = whole.lessons; who = null;
  lessons.put(one);
  whole.start(); const done = whole.signIn(); await until(() => s.opened.length); whole.openUrl(s.back()); await done;
  await until(() => s.lessons.size === 1);
  s.saveLesson({ key: "from-the-web", ...other });
  await until(() => here().length === 2 && news.length);
  const link = await whole.lessons.share("write-a-mail");
  expect(await whole.lessons.open(link)).toEqual({ ...one, steps: ["Open Mail", "Press New Message"] });
  s.reach(false); await Bun.sleep(20); lessons.put({ id: "write-a-mail", ...body("1. Out there") }); s.reach(true);
  await until(() => there().some(([, b]) => b === "1. Out there"));
  await whole.deleteAccount();
  expect(here()).toHaveLength(2);
  expect(aside()).toEqual([]);
  await whole.close();
});

test("a server without lessons is never heard of", async () => {
  s.lessons = null;
  await write(one); await meet();
  expect(told).toEqual([]);
  expect(here()).toHaveLength(1);
});
