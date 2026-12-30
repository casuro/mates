import { afterEach, beforeEach, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openStore } from "../apps/desktop/electron/store.cjs";
import { runName } from "../apps/desktop/electron/app-name.cjs";

const NAME = JSON.parse(fs.readFileSync(path.join(import.meta.dir, "../apps/desktop/package.json"), "utf8")).productName;
let root, store;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), "mates-store-")); store = openStore(root); });
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

const ada = () => store.createMate({ name: " Ada ", job: "Chase quotes", face: "koala", agent: "claude" });

test("a mate is kept between openings, with its chat, notes and routines", () => {
  const { id } = ada();
  store.saveNotes(id, "- Likes mornings\n");
  store.saveChat(id, [{ id: "a", text: "hi" }]);
  store.saveRoutines(id, [{ id: "r" }]);
  const again = openStore(root);
  expect(again.mates().map((m) => [m.id, m.name, m.agent])).toEqual([[id, "Ada", "claude"]]);
  expect(again.notes(id)).toBe("- Likes mornings\n");
  expect(again.chat(id)).toEqual([{ id: "a", text: "hi" }]);
  expect(again.routines(id)).toEqual([{ id: "r" }]);
});

test("a removed mate is moved aside, not erased", () => {
  const { id } = ada();
  fs.writeFileSync(path.join(store.files(id), "list.csv"), "a,b");
  store.removeMate(id);
  expect(store.mates()).toEqual([]);
  const [kept] = fs.readdirSync(path.join(root, "removed"));
  expect(fs.readFileSync(path.join(root, "removed", kept, "files", "list.csv"), "utf8")).toBe("a,b");
});

test("a mate of the cloud alone has a folder that is not one of a mate here", () => {
  const { id } = ada();
  store.guests.save("k57a1b2c3d4e5f6", { org: "org1" });
  expect([store.guests.list(), store.mates().map((m) => m.id)]).toEqual([[{ id: "k57a1b2c3d4e5f6", org: "org1" }], [id]]);
  for (const bad of ["../x", "", id]) expect(() => store.guests.files(bad)).toThrow("no such mate");
  expect(["../x", "", id, "made-1"].map((x) => store.guests.has(x))).toEqual([false, false, false, false]); // asked for every mate of the list
});

test("what a mate of the cloud had here moves whole, or stays where it was", () => {
  const mate = "k57a1b2c3d4e5f6", { id } = ada();
  store.guests.save(mate, { known: [{ site: "shop.test" }] });
  fs.writeFileSync(path.join(store.guests.files(mate), "a.md"), "x");
  fs.writeFileSync(path.join(store.files(id), "in the way.md"), "y");
  expect(() => store.guests.moveIn(mate, id)).toThrow();
  expect(fs.readdirSync(store.guests.files(mate))).toEqual(["a.md"]);
  fs.rmSync(path.join(store.files(id), "in the way.md"));
  store.guests.moveIn(mate, id);
  expect([fs.readdirSync(store.files(id)), store.mate(id).known, store.guests.list()]).toEqual([["a.md"], [{ site: "shop.test" }], []]);
});

test("an id that is a path reaches nothing", () => {
  for (const id of ["../../etc", "..", "", "ABCDEF123456", null]) expect(() => store.mate(id)).toThrow("no such mate");
});

test("a mate or a chat that cannot be opened is shown as such, and its file is left alone", () => {
  const { id } = ada(), dir = path.join(root, "mates", id), chat = path.join(dir, "chat.json"), who = path.join(dir, "mate.json");
  for (const bad of ["[{ half", "", "{}"]) {
    fs.writeFileSync(chat, bad);
    expect(() => store.chat(id)).toThrow("This chat could not be opened");
    expect(store.problem(id)).toContain(chat);
    expect(fs.readFileSync(chat, "utf8")).toBe(bad);
  }
  store.setChatAside(id);
  expect(store.chat(id)).toEqual([]);
  expect(store.problem(id)).toBeNull();
  expect(fs.readFileSync(path.join(dir, fs.readdirSync(dir).find((f) => f.startsWith("chat.json.unreadable"))), "utf8")).toBe("{}");
  store.saveChat(id, []);
  for (const bad of ["", "null", "{}"]) { // what a power cut leaves
    fs.writeFileSync(who, bad);
    expect(store.mates()).toMatchObject([{ id, name: "Could not be opened" }]);
    expect(() => store.updateMate(id, { name: "x" })).toThrow("could not be opened");
    expect(fs.readFileSync(who, "utf8")).toBe(bad);
  }
  fs.rmSync(who);
  expect(store.mates().length).toBe(1);
  store.removeMate(id);
  expect(store.mates()).toEqual([]);
});

test("the last ten of the notes are kept", () => {
  const { id } = ada();
  for (let i = 0; i < 13; i++) { store.saveNotes(id, `v${i}`); store.keepNotes(id); }
  const old = path.join(root, "mates", id, "old-notes");
  expect(fs.readdirSync(old).length).toBe(10);
  expect(fs.readdirSync(old).map((f) => fs.readFileSync(path.join(old, f), "utf8"))).toContain("v12");
});

test("a file that cannot be read is an error, never an empty one", () => {
  const { id } = ada(), file = path.join(root, "mates", id, "chat.json");
  fs.mkdirSync(file); // reading it fails, and not because it is missing
  expect(() => store.chat(id)).toThrow();
});

test("a run from source or a test never opens the installed app's folder", () => {
  expect(runName({ packaged: true, env: { MATES_USER_DATA: "/x" }, appData: "/a" })).toEqual({ name: NAME, userData: null });
  expect(runName({ packaged: false, env: {}, appData: "/a" })).toEqual({ name: `${NAME} Dev`, userData: `/a/${NAME} Dev` });
  expect(runName({ packaged: false, env: { MATES_USER_DATA: "/x" }, appData: "/a" })).toEqual({ name: `${NAME} e2e`, userData: "/x" });
});
