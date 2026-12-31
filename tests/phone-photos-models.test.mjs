// Photos from a phone to a mate on this Mac, and what that mate runs on: the two ends, their limits, and a phone or Mac of an older version.

import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { TOOLS } from "../apps/desktop/electron/files.cjs";
import { createTray, jpegSize, save } from "../apps/desktop/electron/phone-link/photos.cjs";
import { changeFor } from "../apps/desktop/electron/phone-link/runs.cjs";
import { arrived } from "../apps/mobile/src/mac/chats.ts";
import { macLink } from "../apps/mobile/src/mac/link.ts";
import { fromBase64Url, primitives } from "../apps/mobile/src/mac/primitives.ts";
import { macSession } from "../apps/mobile/src/mac/session.ts";
import { MAX_FRAME, MAX_PHOTO_BYTES, readInvite, readPhotos, withPhotos } from "../apps/web/src/lib/phone-link/protocol.ts";
import { paired, parts, sleep, startMac, until } from "./phone-link-mac.mjs";

setDefaultTimeout(20_000);
let mac = null;
afterEach(async () => { await mac?.stop(); mac = null; });

/** As large as is asked for, with the segments a JPEG begins with. */
function jpeg({ width = 640, height = 480, bytes = 400 } = {}) {
  const head = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xc0, 0, 11, 8, height >> 8, height & 255, width >> 8, width & 255, 1, 1, 0x11, 0, 0xff, 0xda]);
  return Buffer.concat([head, Buffer.alloc(bytes - head.length - 2, 7), Buffer.from([0xff, 0xd9])]);
}
const b64 = (b) => b.toString("base64");
const MODELS = {
  claude: { models: [{ id: "opus", name: "Opus", default: true, efforts: [{ id: "low", name: "Low" }, { id: "high", name: "High" }], effort: "high", fast: {} }, { id: "old", name: "Old", older: true, efforts: [] }, { id: "new", name: "New", efforts: [], needs: "9.9" }] },
  codex: { models: [{ id: "gpt", name: "GPT", efforts: [{ id: "low", name: "Low" }] }] },
};
const cloud = { link: "ready", account: { email: "me@example.com" }, models: [{ id: "casuro/auto", name: "Auto-mate", provider: "casuro" }] };
async function start({ folders = true, ...more } = {}) {
  let dir;
  const filesOf = (id) => { const f = path.join(dir, id); fs.mkdirSync(f, { recursive: true }); return f; };
  mac = await startMac({ ...(folders ? { filesOf } : {}), ...more });
  dir = mac.dir;
  mac.world.more = { agentModels: MODELS, cloud };
  mac.world.mates = mac.world.mates.map((m) => ({ ...m, can: { agents: true, models: m.sides.includes("cloud") } }));
  mac.world.mates[0].host = "mac";
  mac.tell();
  return mac;
}
const folder = (id = "mila") => { try { return fs.readdirSync(path.join(mac.dir, id, "Photos")); } catch { return []; } };

test("photos go into the mate's own folder under names made here, where its read_file opens them, and come back to the phone", async () => {
  await start();
  const p = await paired(mac), one = jpeg(), two = jpeg({ bytes: 900 });
  expect((await p.ask("state")).mates[0].photos).toBe(true);
  await p.ask("photo", "photo-aaaa", b64(one));
  await p.ask("photo", "photo-bbbb", b64(two));
  expect(folder()).toEqual([]); // not before the message
  expect(await p.ask("send", "mila", "Which is ours?", ["photo-aaaa", "photo-bbbb"])).toBe(null);
  const [, , text] = mac.did.find(([call]) => call === "send"), { words, names } = readPhotos(text);
  expect(words).toBe("Which is ours?");
  expect(names).toHaveLength(2);
  for (const name of names) expect(name).toMatch(/^iphone-\d{8}-[0-9a-f]{12}\.jpg$/);
  expect(TOOLS.read_file(path.join(mac.dir, "mila"), { name: `Photos/${names[1]}` })[0]).toEqual({ type: "image", mimeType: "image/jpeg", data: b64(two) });
  expect(await p.ask("photoOf", "mila", names[0])).toBe(b64(one));
  await p.until((x) => x.news.some((n) => n.kind === "state" && n.state.mates[0].last?.text === "Which is ours?"), "the last line"); // without the names
  await expect(p.ask("send", "mila", "again", ["photo-aaaa"])).rejects.toThrow("did not arrive"); // used
  await p.ask("photo", "photo-cccc", b64(one));
  await p.ask("send", "mila", "", ["photo-cccc"]); // without words
  await p.until((x) => x.news.some((n) => n.kind === "state" && n.state.mates[0].last?.text === "Photo"), "the last line");
});

test("what is no JPEG by its bytes, too large, too many or named by the phone is refused, and nothing is written", async () => {
  await start();
  const p = await paired(mac), good = b64(jpeg());
  const bad = [b64(Buffer.from("\x89PNG\r\n\x1a\n not a photo at all")), b64(Buffer.from("<svg onload=x></svg>".repeat(5))), "not base64!", "", 5, null, { data: good }, b64(jpeg({ width: 0 })), b64(jpeg({ width: 5000 })), b64(jpeg().subarray(0, 300)), b64(jpeg({ bytes: MAX_PHOTO_BYTES + 1 }))];
  for (const data of bad) await expect(p.ask("photo", "photo-aaaa", data)).rejects.toThrow("This photo cannot be sent.");
  for (const key of ["../../x.jpg", "short", 5, null, "x".repeat(65)]) await expect(p.ask("photo", key, good)).rejects.toThrow("does not understand");
  await p.ask("photo", "photo-aaaa", b64(jpeg({ bytes: MAX_PHOTO_BYTES }))); // as large as may be
  for (const keys of ["photo-aaaa", {}, null, [5], ["../../../etc"], ["photo-aaaa", "photo-aaaa"], Array.from({ length: 5 }, (_, i) => `photo-000${i}`)]) await expect(p.ask("send", "mila", "x", keys)).rejects.toThrow("does not understand");
  await expect(p.ask("send", "mila", "x".repeat(49_900), ["photo-aaaa"])).rejects.toThrow("too long");
  await expect(p.ask("send", "cara", "x", ["photo-aaaa"])).rejects.toThrow("not on your Mac");
  expect(folder()).toEqual([]);
  expect(mac.did).toEqual([]);
  fs.mkdirSync(path.join(mac.dir, "mila", "Photos"), { recursive: true });
  fs.writeFileSync(path.join(mac.dir, "mila", "secret.jpg"), jpeg());
  const link = "iphone-20260101-aaaaaaaaaaaa.jpg", other = "iphone-20260101-bbbbbbbbbbbb.jpg";
  fs.symlinkSync(path.join(mac.dir, "mila", "secret.jpg"), path.join(mac.dir, "mila", "Photos", link));
  fs.writeFileSync(path.join(mac.dir, "mila", "Photos", other), "words, not a photo");
  for (const name of ["../secret.jpg", "/etc/passwd", "secret.jpg", link, other, "", null, {}]) await expect(p.ask("photoOf", "mila", name)).rejects.toThrow("not on your Mac any more");
  await expect(p.ask("photoOf", "cara", other)).rejects.toThrow("not on your Mac");
});

test("one phone's photos: four at most, forgotten after a while or when it is gone; not kept when the message is refused", async () => {
  await start({ photosFor: 150 });
  const p = await paired(mac), good = b64(jpeg());
  for (const n of [1, 2, 3, 4, 5]) await p.ask("photo", `photo-000${n}`, good);
  await expect(p.ask("send", "mila", "x", ["photo-0001"])).rejects.toThrow("did not arrive"); // it made room
  mac.world.refuses = "Try again later.";
  await expect(p.ask("send", "mila", "x", ["photo-0002"])).rejects.toThrow("Try again later.");
  expect(folder()).toEqual([]);
  mac.world.refuses = null;
  await sleep(250);
  await expect(p.ask("send", "mila", "x", ["photo-0005"])).rejects.toThrow("did not arrive");
  const tray = createTray(4);
  for (let i = 0; i < 9; i++) tray.put(`k${i}`, jpeg());
  expect(tray.size()).toBe(4);
  tray.clear();
  expect(tray.size()).toBe(0);
  const root = path.join(mac.dir, "full"); fs.mkdirSync(root);
  expect(save(root, [jpeg()], Date.now(), 100)).toBe(null);
  expect(fs.readdirSync(root)).toEqual([]);
});

test("a mate that is answered in the cloud, held or broken gets no photos, also when that changed after the phone was told", async () => {
  await start();
  const p = await paired(mac);
  await p.ask("photo", "photo-aaaa", b64(jpeg()));
  for (const patch of [{ home: "cloud" }, { held: true }, { problem: "x" }]) {
    const was = mac.world.mates[1];
    mac.world.mates[1] = { ...was, ...patch };
    expect((await p.ask("state")).mates[1].photos).toBeUndefined();
    await expect(p.ask("send", "june", "x", ["photo-aaaa"])).rejects.toThrow("has to run on your Mac");
    mac.world.mates[1] = was;
  }
  expect(folder("june")).toEqual([]);
});

test("models: what the window offers for this mate, and a pick that is looked up again", async () => {
  await start();
  const p = await paired(mac), names = (groups) => groups.map((g) => [g.on, g.models.map((m) => m.id)]);
  expect((await p.ask("state")).mates[0].model).toEqual({ name: "Opus", provider: "anthropic" });
  const mila = await p.ask("models", "mila");
  expect(names(mila)).toEqual([["claude", ["opus", "old"]], ["codex", ["gpt"]]]); // only on this Mac, and none that needs a newer tool
  expect(mila[0].models[0]).toEqual({ id: "opus", name: "Opus", provider: "anthropic", chosen: true, efforts: MODELS.claude.models[0].efforts, effort: "high" });
  expect(names(await p.ask("models", "june"))).toEqual([["cloud", ["casuro/auto"]], ["claude", ["opus", "old"]], ["codex", ["gpt"]]]);
  await p.ask("setModel", "mila", { on: "codex", id: "gpt" });
  await p.ask("setModel", "mila", { on: "claude", id: "opus", effort: "low" });
  await p.ask("setModel", "mila", { on: "claude", id: "opus" }); // as it is
  await p.ask("setModel", "june", { on: "cloud", id: "casuro/auto", name: "x", approval: "full" });
  expect(mac.did).toEqual([["update", "mila", { agent: "codex", fast: false, model: "gpt", effort: "" }], ["update", "mila", { effort: "low" }], ["update", "june", { home: "cloud", model: "casuro/auto", effort: "" }]]);
  for (const pick of [{ on: "claude", id: "new" }, { on: "claude", id: "nothing" }, { on: "cloud", id: "casuro/auto" }, { on: "__proto__", id: "opus" }, { on: "codex", id: "gpt", effort: "high" }]) await expect(p.ask("setModel", "mila", pick)).rejects.toThrow("cannot be chosen now");
  for (const pick of [null, "opus", { on: "claude" }, { on: "claude", id: 5 }, { on: "claude", id: "opus", effort: 5 }]) await expect(p.ask("setModel", "mila", pick)).rejects.toThrow("does not understand");
  for (const [call, ...args] of [["models", "cara"], ["setModel", "cara", { on: "claude", id: "opus" }]]) await expect(p.ask(call, ...args)).rejects.toThrow("not on your Mac");
  expect(mac.did).toHaveLength(3);
});

test("a pick within one tool keeps the effort and Fast there are, where it has them", () => {
  const both = { ...MODELS.claude.models[0], id: "two", default: undefined }, state = { agentModels: { claude: { models: [MODELS.claude.models[0], both] }, codex: { models: [] } }, agents: null, cloud: {} };
  const mate = { home: "mac", host: "mac", agent: "claude", can: { agents: true }, effort: "low", fast: true };
  expect(changeFor(mate, state, { on: "claude", id: "two" })).toEqual({ agent: "claude", fast: true, model: "two", effort: "low" });
  expect(changeFor(mate, state, { on: "codex", id: "" })).toEqual({ agent: "codex", fast: false, effort: "" }); // its list is not read: the tool on its own default
});

test("an older phone: the calls it knows do as before, and a message with photos reads as text", async () => {
  await start();
  const p = await paired(mac);
  await p.ask("send", "mila", "Yes please");
  expect(mac.did).toEqual([["send", "mila", "Yes please"]]);
  mac.say("mila", { kind: "user", text: withPhotos("Look", ["Photos/iphone-20260101-aaaaaaaaaaaa.jpg"]) });
  await p.until((x) => x.news.some((n) => n.kind === "item" && n.item.text === "Look\n\nPhoto in your folder: Photos/iphone-20260101-aaaaaaaaaaaa.jpg"));
});

/** The app's own end. */
async function app() {
  const P = primitives((n) => new Uint8Array(randomBytes(n))), at = readInvite(await mac.invite()), kept = { state: () => null, chat: () => null, keepState() {}, keepChat() {} };
  const session = macSession({ keep: kept, consent: { given: () => true, give: async () => {} }, connect: (events) => macLink({ ...at, key: fromBase64Url(at.key), own: P.keyPair(), name: "phone", code: at.code, primitives: P, socket(url) { const s = new WebSocket(url); s.binaryType = "arraybuffer"; return s; }, ...events }) });
  await mac.allow();
  await until(() => session.get().state, "the state");
  return session;
}

test("the app against an older Mac: it is offered neither, and text goes as before", async () => {
  const old = ["state", "chat", "older", "send", "stop", "seen", "answer", "inView", "notify", "leave"];
  mac = await startMac({ parts: { ...parts, CALLS: old } });
  const session = await app();
  for (const mate of session.get().state.mates) { expect(mate.photos).toBeUndefined(); expect(mate.model).toBeUndefined(); }
  await session.send("mila", "hello");
  await expect(session.send("mila", "hello", [b64(jpeg())])).rejects.toThrow("does not understand"); // and nothing without its photos
  expect(mac.did.filter(([call]) => call === "send")).toEqual([["send", "mila", "hello"]]);
  session.close();
});

test("the app against this Mac: photos go ahead of their message, the largest too, and models are picked", async () => {
  await start();
  const session = await app(), big = b64(jpeg({ bytes: MAX_PHOTO_BYTES }));
  await session.send("mila", "", [big, b64(jpeg())]);
  const [, , text] = mac.did.find(([call]) => call === "send"), { names } = readPhotos(text);
  expect(await session.photoOf("mila", names[0])).toBe(big);
  expect(arrived([{ id: "z", at: 1, kind: "user", text }], "", new Set(), 2)).toBe(true);
  expect(arrived([{ id: "z", at: 1, kind: "user", text }], "", new Set(), 1)).toBe(false);
  expect(await session.models("mila")).toHaveLength(2);
  await session.setModel("mila", { on: "codex", id: "gpt" });
  expect(mac.did.at(-1)[0]).toBe("update");
  session.close();
});

test("the words around photos, and a photo in a frame", () => {
  expect(readPhotos("Photo in your folder: ../x.jpg")).toEqual({ words: "Photo in your folder: ../x.jpg", names: [] });
  expect(readPhotos(withPhotos("", ["Photos/a.jpg", "Photos/b.jpg"]))).toEqual({ words: "", names: ["a.jpg", "b.jpg"] });
  expect(jpegSize(jpeg())).toEqual({ width: 640, height: 480 });
  expect(Math.ceil(MAX_PHOTO_BYTES / 3) * 4).toBeLessThan(MAX_FRAME / 2);
});
