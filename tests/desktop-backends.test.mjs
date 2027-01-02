import { expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openStore } from "../apps/desktop/electron/store.cjs";
import { createBackends } from "../apps/desktop/electron/backends.cjs";

const account = (workspaceId) => ({ workspaceId });
const settle = () => new Promise((r) => setTimeout(r, 5));
/** Two homes: "m1" lives on this Mac, "c1" in the cloud. */
function make(avatars) {
  const heard = [], did = [];
  const mac = {
    has: (id) => id === "m1", state: () => ({ mates: [{ id: "m1" }], needs: [{ id: "n2", at: 2 }], can: { files: true } }),
    chat: (id) => [`mac ${id}`], create: () => "m2", answer: (...a) => did.push(["mac", ...a]),
    browser: { show: (...a) => did.push(["show", ...a]), page: () => ({ url: "x" }) },
    usage: { get: async () => [{ id: "claude" }], refresh: async () => [{ id: "claude", at: 1 }] }, activity: { get: () => ({ rows: [{ id: "a", at: 5 }], cursor: null }) },
  };
  const now = { mates: [{ id: "c1" }], needs: [{ id: "n1", at: 1 }], can: { phone: true }, account: account("w1"), link: "offline", models: [1], apps: [{ id: "app1" }] };
  const cloud = {
    state: () => now, chat: async (id) => [`cloud ${id}`], create: async (m) => `made ${m.model}`, answer: (...a) => did.push(["cloud", ...a]),
    phone: { number: "1", async get() { return this.number; } }, send() { throw new Error("Out of credits."); }, signIn: async () => "in", apps: { chat: async (id) => [`app ${id}`], remove: async () => {} },
    usage: { get: async () => [{ id: "cloud" }], refresh: async () => [{ id: "cloud", at: 1 }] }, activity: { get: async () => ({ rows: [{ id: "b", at: 6 }], cursor: null }) },
  };
  const preview = Object.fromEntries(["show", "reload", "go", "close", "closeAll"].map((n) => [n, async (...a) => { did.push([n, ...a]); }]));
  return { mac, cloud, now, heard, did, b: createBackends({ mac, cloud, avatars, preview, send: (...a) => heard.push(a) }) };
}

test("the mates and needs of both homes are one list, and each mate says what it has", () => {
  const s = make().b.state();
  expect(s.mates).toEqual([{ id: "m1", home: "mac", host: "dynamic", sides: ["mac"], removes: ["mac"], can: { files: true, approvals: [] } }, { id: "c1", home: "cloud", host: "dynamic", sides: ["cloud"], removes: ["cloud"], can: { phone: true, approvals: [] } }]);
  expect(s.needs.map((n) => n.id)).toEqual(["n1", "n2"]);
  expect(s).toMatchObject({ cloud: { link: "offline", account: { workspaceId: "w1" }, models: [1] }, apps: [{ id: "app1" }] });
});

test("a call goes to the home that has the mate, and an unknown one is refused", async () => {
  const { b, did } = make(), { handlers: h } = b;
  expect(await h.chat("m1")).toEqual(["mac m1"]);
  expect(await h.chat("c1")).toEqual(["cloud c1"]);
  expect(await h["phone.get"]("c1")).toBe("1");
  await expect(h.send("c1", "x")).rejects.toThrow("Out of credits.");
  for (const id of ["who", undefined, null, { toString: () => "m1" }]) await expect(h.chat(id)).rejects.toThrow("no such mate");
  expect(await h.create({ home: "mac" })).toBe("m2");
  expect(await h.create({ home: "cloud", model: "x" })).toBe("made x");
  for (const home of [undefined, "constructor"]) await expect(h.create({ home })).rejects.toThrow("Choose what it runs on");
  await h.answer("n1", { answer: "yes" }); await h.answer("n2", { answer: "no" }); await h.answer("gone", { answer: "yes" });
  expect(did.filter(([w]) => w === "mac" || w === "cloud")).toEqual([["cloud", "n1", { answer: "yes" }], ["mac", "n2", { answer: "no" }]]);
  expect(await h.signIn()).toBe("in");
  expect(await h["apps.chat"]("app1")).toEqual(["app app1"]);
});

test("what a mate does not have is refused in words, but hiding a page never is", async () => {
  const { h, did } = (({ b, did }) => ({ h: b.handlers, did }))(make());
  await expect(h["phone.get"]("m1")).rejects.toThrow("not available here");
  await expect(h.openFiles("c1")).rejects.toThrow("not available here");
  for (const id of ["c1", "gone"]) await h["browser.show"](id, null);
  expect(did.filter(([w]) => w === "show")).toEqual([]);
  await expect(h["browser.show"]("c1", { x: 0 })).rejects.toThrow("not available");
  expect((await h["browser.page"]("c1")).url).toBe("");
  await h["browser.show"]("m1", null);
  expect(did).toContainEqual(["show", "m1", null]);
});

test("a cloud in trouble does not take this Mac's mates away", async () => {
  const { b, cloud } = make(), log = console.error; console.error = () => {};
  cloud.state = () => { throw new Error("broken"); };
  try {
    expect(b.state()).toMatchObject({ mates: [{ id: "m1" }], cloud: { link: "offline", account: null }, apps: null });
    expect(await b.handlers.chat("m1")).toEqual(["mac m1"]);
    expect(await b.handlers["usage.get"]()).toEqual([{ id: "claude" }]);
  } finally { console.error = log; }
});

test("Grok is one row: its own number, or without its program what it was sent", async () => {
  const { b, cloud, mac } = make(), h = b.handlers, setup = { id: "grok", name: "Grok", windows: [], setup: "install" };
  mac.usage.get = async () => [setup]; cloud.usage.get = async () => [{ id: "cloud" }, { id: "grok", tasks: 3 }, { id: "muse", tasks: 1 }];
  expect(await h["usage.get"]()).toEqual([{ ...setup, tasks: 3 }, { id: "cloud" }, { id: "muse", tasks: 1 }]);
  mac.usage.get = async () => [{ id: "grok", windows: [1] }];
  expect(await h["usage.get"]()).toEqual([{ id: "grok", windows: [1] }, { id: "cloud" }, { id: "muse", tasks: 1 }]);
  mac.usage.get = async () => [setup]; cloud.usage.get = async () => [{ id: "cloud" }];
  expect(await h["usage.get"]()).toEqual([setup, { id: "cloud" }]);
});

test("usage is every plan, whoever tells of it, and a slow cloud comes as news", async () => {
  const { b, cloud, now, heard } = make(), { handlers: h } = b;
  expect(await h["usage.get"]()).toEqual([{ id: "claude" }, { id: "cloud" }]);
  expect(await h["usage.refresh"]()).toEqual([{ id: "claude", at: 1 }, { id: "cloud", at: 1 }]);
  b.tell("mac", "on:usage", [{ id: "codex" }]);
  expect(heard.at(-1)).toEqual(["on:usage", [{ id: "codex" }, { id: "cloud", at: 1 }]]);
  cloud.usage.get = () => new Promise(() => {});
  expect(await h["usage.get"]()).toEqual([{ id: "claude" }, { id: "cloud", at: 1 }]);
  now.account = null;
  expect(await h["usage.get"]()).toEqual([{ id: "claude" }]);
});

test("another person's numbers, rows and open apps do not stay", async () => {
  const { b, now, heard, did } = make();
  b.state(); await b.handlers["usage.get"](); await settle();
  heard.length = did.length = 0;
  b.state(); await settle();
  expect([heard, did]).toEqual([[], []]);
  now.account = account("w2");
  b.state(); await settle();
  expect(heard).toEqual([["on:usage", [{ id: "claude" }]], ["on:activity"]]);
  expect(did).toEqual([["closeAll"]]);
  await b.handlers["apps.remove"]("app1");
  expect(did.slice(-2)).toEqual([["close", "app1"], ["close", "app1:live"]]);
});

test("both homes are heard at once, and what was done in both is one list", async () => {
  const { b, heard } = make();
  b.tell("cloud", "on:item", "c1", 1); b.tell("mac", "on:item", "m1", 2);
  expect(heard).toEqual([["on:item", "c1", 1], ["on:item", "m1", 2]]);
  expect(await b.handlers["activity.get"]()).toEqual({ rows: [{ id: "b", at: 6 }, { id: "a", at: 5 }], cursor: null });
});

test("web apps once kept as servers are not read from an older settings file", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mates-settings-"));
  try {
    fs.writeFileSync(path.join(root, "settings.json"), JSON.stringify({ places: [{ id: "a", name: "A", url: "https://a.example" }], place: "a", other: 1 }));
    expect(openStore(root).settings()).toEqual({ other: 1 });
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("the preload, which cannot load the list of calls, asks for exactly those", async () => {
  const asked = [], apis = {};
  const electron = { contextBridge: { exposeInMainWorld: (name, api) => { apis[name] = api; } }, ipcRenderer: { invoke: async (channel) => { asked.push(channel); }, on() {}, removeListener() {} } };
  new Function("require", fs.readFileSync(new URL("../apps/desktop/electron/preload.cjs", import.meta.url), "utf8"))(() => electron);
  const groups = (o) => [o, ...Object.values(o).filter((v) => typeof v === "object").flatMap(groups)];
  for (const group of groups(apis.api)) for (const [name, fn] of Object.entries(group)) if (typeof fn === "function" && !/^on[A-Z]/.test(name)) await fn();
  const apps = ["state", "inView", "setNotifications", "openNotificationSettings", "checkAgents", "templates", "installUpdate", "openLink", "trouble.ready", "trouble.tell", "trouble.get", "trouble.open", "trouble.save", "textSize.get", "textSize.set", "loginStart.get", "loginStart.set", "wallpaper", "speech.start", "speech.stop", "speech.remove", "logins.list", "logins.remove", "logins.answer", "mac.state", "mac.toggle", "mac.stop", "mac.choose", "mac.setAutopilot", "mac.setText", "mac.lessons.list", "mac.lessons.save", "mac.lessons.remove", "mac.lessons.file", "mac.lessons.read", "mac.lessons.start", "mac.lessons.shared", "mac.lessons.share", "mac.lessons.stopSharing", "mac.lessons.look", "mac.lessons.add"]; // answered by main.cjs itself
  expect(asked.sort()).toEqual([...Object.keys(make({ of: () => null }).b.handlers), ...apps].sort());
  expect(asked.filter((c) => c.startsWith("settings.")).length).toBe(38);
  const heard = [...fs.readFileSync(new URL("../apps/desktop/electron/preload.cjs", import.meta.url), "utf8").matchAll(/listen\("([^"]+)"\)/g)].map((m) => m[1]);
  expect(heard).toEqual([...new Set(heard)]); // two that share a channel would hear each other's news
});
