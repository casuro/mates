import { afterEach, beforeEach, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createBackends } from "../apps/desktop/electron/backends.cjs";
import { createCloud } from "../apps/desktop/electron/cloud/index.cjs";
import { toItems } from "../apps/desktop/electron/cloud/transcript.cjs";
import * as rules from "../apps/desktop/scripts/cloud-clients.mjs";
import { systemPrompt } from "../apps/desktop/electron/prompt.cjs";
import { createLessonTools } from "../apps/desktop/electron/lesson-tools.cjs";
import { createShareTools } from "../apps/desktop/electron/share-tools.cjs";
import { createTools } from "../apps/desktop/electron/tools.cjs";
import { SERVER, standIn, until } from "./desktop-cloud-server.mjs";

// A mate shared by link from the Mac app: by its owner, and made ready by the mate itself.

let dir, s, cloud, b, turn, steps, tools, there;
const mac = { has: (id) => id === "here", state: () => ({ mates: [{ id: "here", name: "Nova" }], needs: [], can: {} }) };
const ask = (name, ...args) => b.handlers[`mateShare.${name}`](...args);
const signIn = async () => { const done = cloud.signIn(); await until(() => s.opened.length); cloud.openUrl(s.back()); await done; await until(() => cloud.state().mates.length); };
beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "mates-share-"));
  s = standIn(); s.mateLinks = new Map();
  cloud = createCloud({ dir, secrets: { encrypt: (t) => t, decrypt: (t) => t }, server: SERVER, clients: s.clients, fetch: s.fetch, settle: 10, openLink: (url) => s.opened.push(url) });
  b = createBackends({ mac, cloud, preview: { closeAll() {}, close() {} }, send() {}, changed() {} });
  cloud.start();
  turn = true; steps = []; there = null;
  const engine = { ownerTurn: () => turn, step: (_id, x) => steps.push(x) };
  tools = createTools({ engine, store: {}, browser: { tools: [] }, share: createShareTools({ engine, share: () => cloud.mateShare, cloudOf: () => there, signedIn: () => cloud.signedIn() }) });
});
afterEach(async () => { await cloud.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test("its owner shares exactly the text they see, keeps the link while it changes, and stops it", async () => {
  await expect(ask("get", "here")).rejects.toThrow("Sign in to share this mate.");
  await signIn();
  const { id } = cloud.state().mates[0], now = s.mateFile(id);
  await expect(ask("get", "here")).rejects.toThrow("only on this Mac");
  await expect(ask("get", "nobody")).rejects.toThrow("There is no such mate.");
  expect(await ask("get", id)).toEqual({ text: now, start: now, shared: false });
  expect(s.mateLinks.get(id).shared).toBeUndefined(); // looked at, and nothing is out
  const link = await ask("copy", id, `${now}\nMore`);
  expect(link).toMatch(/^https:\/\/app\.test\/mate\/[\w-]{43}$/);
  expect(await ask("get", id)).toEqual({ text: now, start: `${now}\nMore`, shared: true });
  expect(await ask("copy", id, now)).toBe(link);
  await expect(ask("copy", id, "no file")).rejects.toThrow("The file has no name at its top.");
  await ask("stop", id);
  expect((await ask("get", id)).shared).toBe(false);
});

test("a server that cannot share mates says so", async () => {
  s.mateLinks = null; await signIn();
  const { id } = cloud.state().mates[0];
  for (const [name, ...args] of [["get"], ["copy", "---"], ["stop"]]) await expect(ask(name, id, ...args)).rejects.toThrow("Mates Cloud cannot share mates yet.");
});

test("a mate makes its copy ready in its owner's own turn, and shares nothing", async () => {
  const names = () => tools.list("here").map((t) => t.name);
  expect(names()).not.toContain("share_copy_write");
  await signIn();
  expect(names()).not.toContain("share_copy_write"); // only on this Mac
  there = cloud.state().mates[0].id;
  expect(names()).toContain("share_copy_write");
  const use = async (name, args) => (await tools.call("here", name, args))[0].text, now = s.mateFile(there);
  expect(await use("share_copy_read")).toBe(now);
  expect(await use("share_copy_write", { text: `${now}\nOffice hours: ana@example.com` })).toContain("private was taken out");
  expect(steps.at(-1)).toMatchObject({ text: "Prepared a copy to share", share: true });
  expect(s.mateLinks.get(there).shared).toBeUndefined();
  expect(await ask("get", there)).toEqual({ text: now, start: `${now}\nOffice hours: [email]`, shared: false });
  expect(await use("share_copy_write", { text: now })).toStartWith("The copy is ready");
  await expect(use("share_copy_write", { text: " " })).rejects.toThrow("empty");
  turn = false; steps = [];
  for (const name of ["share_copy_read", "share_copy_write"]) await expect(use(name, { text: "---\nname: X" })).rejects.toThrow("your owner's own message");
  expect([steps, s.mateLinks.get(there).prepared]).toEqual([[], now]);
});

test("it is told to put a lesson in with all that lesson_read gives of it", () => {
  // A real one gave only the steps and left their notes out, without which Wingmate cannot teach them.
  const { about, steps } = createLessonTools({ engine: {}, here: () => true }).tools.lesson_write.inputSchema.properties;
  const said = createShareTools({ engine: {} }).tools.share_copy_write.description.split("\n").find((l) => l.startsWith('- "## Lessons"'));
  for (const part of ["lesson_read", ...Object.keys({ about, ...steps.items.properties })]) expect(said).toMatch(new RegExp(`\\b${part}\\b`));
});

test("it is told of its copy only where it has one", () => {
  const told = (share) => systemPrompt({ mate: { name: "Nova", job: "Help" }, notes: "", routines: [], share, now: 0 });
  expect([told(true).includes("share_copy_write"), told(false).includes("share_copy_write")]).toEqual([true, false]);
});

test("a mate of the cloud that did it has the same row, with its button only when it worked", () => {
  const row = (more, showWork = true) => toItems(rules, [{ id: "a", role: "assistant", submissionId: "s", timestamp: new Date(0).toISOString(), purpose: "agent", display: "visible", parts: [{ type: "dynamic-tool", toolName: "share_copy_write", toolCallId: "c", input: { text: "---" }, ...more }, { type: "text", text: "Here.", state: "done" }] }], [], { showWork }).filter((i) => i.kind === "step").map(({ text, share }) => [text, share]);
  expect(row({ state: "output-available", output: { output: JSON.stringify({ prepared: true }) } })).toEqual([["Prepared a copy to share", true]]);
  expect(row({ state: "output-available", output: { output: JSON.stringify({ prepared: true }) } }, false)).toEqual([["Prepared a copy to share", true]]); // its steps are not shown, the button is
  expect(row({ state: "output-available", output: "Not done: ask your owner." })).toEqual([["Prepared a copy to share (failed)", undefined]]);
  expect(row({ state: "input-available" })).toEqual([["Preparing a copy to share", undefined]]);
});
