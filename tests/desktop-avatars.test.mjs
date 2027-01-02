import { afterEach, beforeEach, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import * as theirs from "../apps/web/convex/lib/avatarStyle.ts";
import { rules, SERVER, standIn, until } from "./desktop-cloud-server.mjs";

const require = createRequire(import.meta.url), electron = path.resolve(import.meta.dir, "../apps/desktop/electron");
const style = require(path.join(electron, "avatar-style.cjs"));
const { figure, kindOf, place } = require(path.join(electron, "avatar-pictures.cjs"));
const { createAvatars } = require(path.join(electron, "avatars.cjs"));
const { createCloud } = require(path.join(electron, "cloud/index.cjs"));
const { openStore } = require(path.join(electron, "store.cjs"));
const { createEngine } = require(path.join(electron, "engine.cjs"));
const PNG = Buffer.concat([Buffer.from("\x89PNG\r\n\x1a\n", "latin1"), Buffer.alloc(20)]), png = (n) => Buffer.concat([PNG, Buffer.from(String(n))]);
const WEBP = Buffer.from("RIFF....WEBPVP8 ", "latin1");

let root;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), "mates-avatars-")); });
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

/** Avatars whose pictures are made by hand: `asked` has every one that was wanted, each with `give()` and `fail(why)`. */
function setUp(more = {}) {
  const asked = [], told = [], has = new Set(), clock = { now: 1_000_000 }, plan = { draws: true };
  const codex = {
    draws: async () => plan.draws,
    picture: (o, signal) => new Promise((yes, no) => {
      const one = { ...o, signal, there: fs.readdirSync(o.cwd), give: (n = asked.length) => yes(png(n)), fail: (why) => no(new Error(why)) };
      asked.push(one);
      signal.addEventListener("abort", () => no(signal.reason));
    }),
  };
  const make = () => createAvatars({ dir: path.join(root, "avatars"), portraits: "/ours", codex, ready: () => true, normalize: (b) => b, used: () => has, now: () => clock.now, tries: [0], on: { making: (a) => told.push(a) }, ...more });
  return { avatars: make(), again: make, asked, told, has, clock, plan, last: () => told.at(-1), folder: (id) => fs.readdirSync(path.join(root, "avatars", id)).sort() };
}
const ask = { words: "A fox with round glasses", references: [], by: "chatgpt" };
async function chosen(s, more = {}) {
  const id = await s.avatars.start({ ...ask, ...more });
  await until(() => s.asked.length === 4);
  s.asked.forEach((p, i) => p.give(i));
  await until(() => s.last()?.status === "drafted");
  await s.avatars.choose(id, 1);
  await until(() => s.asked.length === 6);
  return id;
}

test("the words the Mac asks with are the server's", () => {
  for (const k of ["AVATAR_SIZE", "AVATAR_DRAFTS", "AVATAR_WORDS_MAX", "AVATAR_REFERENCES_MAX", "AVATAR_REFERENCE_BYTES"]) expect(style[k]).toBe(theirs[k]);
  for (const words of ["", "  A fox  "]) for (const n of [0, 1, 3]) expect(style.draftPrompt(words, n)).toBe(theirs.draftPrompt(words, n));
  expect(style.masterPrompt()).toBe(theirs.masterPrompt());
  for (const s of ["standing", "laptop", "phone"]) expect(style.statePrompt(s)).toBe(theirs.statePrompt(s));
});

test("a figure is found, put on the bottom edge and made to cover 62% of the square; one without a cut-out is refused", () => {
  const square = (w, h, solid) => { const p = Buffer.alloc(w * h * 4); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) p[(y * w + x) * 4 + 3] = solid(x, y) ? 255 : 0; return p; };
  const found = figure(square(100, 100, (x, y) => (x >= 20 && x < 60 && y >= 10 && y < 70) || (x === 99 && y === 0)), 100, 100); // and a speck, which is no part of it
  expect(found).toEqual({ x: 20, y: 10, width: 40, height: 60, solid: 2401 });
  const to = place(found);
  expect(to.y + to.height).toBe(512);
  expect(to.height).toBe(494); // what makes it cover that much
  expect(place({ width: 200, height: 20, solid: 4000 })).toEqual({ width: 512, height: 51, x: 0, y: 461 }); // and never wider than the square
  const wide = place({ width: 50, height: 50, solid: 2500 });
  expect((wide.width * wide.height) / 512 ** 2).toBeCloseTo(0.62, 1);
  expect(() => figure(square(50, 50, () => true), 50, 50)).toThrow("background");
  expect(() => figure(square(50, 50, () => false), 50, 50)).toThrow("empty");
  expect([kindOf(PNG), kindOf(WEBP), kindOf(Buffer.from("<svg>")), kindOf(Buffer.alloc(0))]).toEqual(["png", "webp", null, null]);
});

test("four drafts, then the laptop and the phone from the picked one", async () => {
  const s = setUp(), id = await s.avatars.start({ ...ask, references: [{ type: "image/webp", bytes: new Uint8Array(WEBP) }] });
  await until(() => s.asked.length === 4);
  expect(s.asked.every((p) => p.there.length === 0 && p.images.length === 2 && p.images[0] === "/ours/red-panda.png" && p.prompt === style.draftPrompt(ask.words, 1))).toBe(true);
  s.asked[2].give(2);
  await until(() => s.last()?.drafts[2]);
  expect(s.last()).toMatchObject({ avatarId: id, status: "drafting", drafts: [null, null, expect.stringMatching(/^mates-avatar:\/\/pictures\/mac-/), null] });
  expect(s.avatars.of(id)).toBeNull(); // nothing is chosen yet
  await s.avatars.choose(id, 2);
  expect(s.asked.slice(0, 4).map((p) => p.signal.aborted)).toEqual([true, true, false, true].map((x, i) => (i === 2 ? s.asked[2].signal.aborted : x)));
  await until(() => s.asked.length === 6);
  const { standing } = s.last().states;
  expect(standing.status).toBe("ready");
  for (const [i, state] of ["laptop", "phone"].entries()) {
    expect(s.asked[4 + i].prompt).toBe(style.statePrompt(state));
    expect(s.asked[4 + i].images).toEqual([path.join(root, "avatars", id, standing.url.split("/").pop()), `/ours/red-panda-${state}.webp`]);
  }
  expect(s.avatars.of(id)).toEqual({ id, standing: standing.url, laptop: standing.url, phone: standing.url });
  s.asked[4].give(); s.asked[5].fail("Your ChatGPT plan has reached its limit. Try again later.");
  await until(() => s.last().status === "ready");
  expect(s.last().states.phone).toEqual({ status: "failed", error: "Your ChatGPT plan has reached its limit. Try again later." });
  const { laptop } = s.avatars.of(id);
  expect(laptop).not.toBe(standing.url);
  await s.avatars.again(id, "laptop"); // the one it had stays until the new one is there
  expect(s.last().states.laptop).toEqual({ status: "making", url: laptop });
  await until(() => s.asked.length === 7);
  s.asked[6].give("new");
  await until(() => s.last().status === "ready");
  expect(s.avatars.of(id).laptop).not.toBe(laptop);
  expect(s.folder(id).length).toBe(4); // avatar.json, the reference, the draft and the laptop
}, 20_000);

test("dropping it stops what is made and leaves nothing; all four failing says why once", async () => {
  const s = setUp(), id = await s.avatars.start(ask);
  await until(() => s.asked.length === 4);
  await s.avatars.drop(id);
  expect(s.asked.every((p) => p.signal.aborted)).toBe(true);
  await until(() => fs.readdirSync(path.join(root, "avatars")).length === 0);
  const other = await s.avatars.start(ask);
  await until(() => s.asked.length === 8);
  s.asked.slice(4).forEach((p) => p.fail("Codex is not signed in."));
  await until(() => s.last()?.status === "failed");
  expect(s.last()).toMatchObject({ avatarId: other, error: "Codex is not signed in." });
});

test("closing the app in the middle leaves states that failed and can be made again", async () => {
  const s = setUp(), id = await chosen(s);
  await s.avatars.close();
  expect(s.asked.slice(4).every((p) => p.signal.aborted)).toBe(true);
  fs.mkdirSync(path.join(root, "avatars", ".work-left"));
  fs.mkdirSync(path.join(root, "avatars", "mac-broken"));
  const next = s.again();
  expect(fs.readdirSync(path.join(root, "avatars"))).toEqual([id]);
  expect(next.of(id).laptop).toBe(next.of(id).standing);
  await next.again(id, "laptop");
  expect(s.last()).toMatchObject({ status: "making", states: { standing: { status: "ready" }, laptop: { status: "making" }, phone: { status: "failed", error: "It was not finished. Try again." } } });
  await next.close();
});

test("only its own pictures are given, whatever the address", async () => {
  const s = setUp(), id = await chosen(s), { standing } = s.avatars.of(id), get = async (a) => (await s.avatars.serve(a)).status;
  const res = await s.avatars.serve(standing);
  expect([res.status, res.headers.get("content-type"), Buffer.from(await res.arrayBuffer()).subarray(0, 4).toString("latin1")]).toEqual([200, "image/png", "\x89PNG"]);
  fs.writeFileSync(path.join(root, "secret.png"), "x");
  fs.symlinkSync(path.join(root, "secret.png"), path.join(root, "avatars", id, "link.png"));
  for (const a of [`mates-avatar://pictures/${id}/avatar.json`, `mates-avatar://pictures/${id}/link.png`, `mates-avatar://pictures/${id}/..%2f..%2fsecret.png`, "mates-avatar://pictures/../secret.png", `mates-avatar://other/${id}/x.png`, "file:///etc/hosts", "no"]) expect([a, await get(a)]).toEqual([a, 404]);
  await s.avatars.close();
});

test("what cannot be used is refused before anything is asked", async () => {
  const s = setUp(), start = (more) => s.avatars.start({ ...ask, ...more });
  await expect(start({ words: " " })).rejects.toThrow("Say what it looks like");
  await expect(start({ words: "a".repeat(1001) })).rejects.toThrow("1000");
  await expect(start({ references: [{ type: "image/png", bytes: new Uint8Array([1, 2]) }] })).rejects.toThrow("PNG, JPEG or WebP");
  await expect(start({ references: Array(4).fill({ bytes: new Uint8Array(PNG) }) })).rejects.toThrow("at most 3");
  await expect(start({ by: "cloud" })).rejects.toThrow("Sign in to Mates Cloud first.");
  expect(await s.avatars.makers()).toEqual(["chatgpt"]);
  s.plan.draws = false; s.clock.now += 11 * 60_000; // ChatGPT's free plan
  expect(await s.avatars.makers()).toEqual([]);
  await expect(start()).rejects.toThrow("cannot make pictures");
  expect(s.asked).toEqual([]);
});

test("what no mate has goes after a while, and what one has or is being chosen stays", async () => {
  const s = setUp(), id = await chosen(s);
  s.asked[4].give(); s.asked[5].give();
  await until(() => s.last().status === "ready");
  const later = (min) => { s.clock.now += min * 60_000; s.avatars.sweep(); };
  later(1); later(40);
  expect(s.avatars.of(id)).not.toBeNull(); // still open in the window
  s.has.add(id); later(1);
  expect(s.folder(id).length).toBe(4); // the other drafts are gone
  s.has.clear(); later(1);
  expect(s.avatars.of(id)).not.toBeNull();
  later(6);
  expect(s.avatars.of(id)).toBeNull();
  expect(fs.readdirSync(path.join(root, "avatars"))).toEqual([]);
});

// ---- with Mates Cloud ----

async function withCloud() {
  const server = standIn(), files = {}, rows = {}, sent = [];
  let n = 0;
  for (const m of server.db["mates/index:list"]) m.avatar = null;
  const wear = (mateId, avatarId) => server.set("mates/index:list", server.db["mates/index:list"].map((m) => (m._id === mateId ? { ...m, avatar: avatarId ? { avatarId, ...Object.fromEntries(["standing", "laptop", "phone"].map((k) => [k, `https://files.test/${rows[avatarId][k] ?? rows[avatarId].standing}`])) } : null } : m)));
  server.db["mates/avatars:get"] = ({ avatarId }) => (rows[avatarId] ? { avatarId, status: "ready", drafts: [], states: Object.fromEntries(["standing", "laptop", "phone"].map((k) => [k, rows[avatarId][k] ? { status: "ready", url: `https://files.test/${rows[avatarId][k]}` } : { status: "making" }])), ...rows[avatarId].says } : null);
  server.does = (name, a) => {
    if (name === "mates/avatars:uploadUrl") return "https://files.test/upload";
    if (name === "mates/avatars:adopt") { const id = `av${++n}`; rows[id] = a; return id; }
    if (name === "mates/avatars:start") { const id = `av${++n}`; rows[id] = { says: { status: "drafting", drafts: [] } }; return id; }
    if (name === "mates/avatars:fill") { rows[a.avatarId][a.state] = a.storageId; return null; }
    if (name === "mates/index:update") { if ("avatarId" in a) wear(a.mateId, a.avatarId); return null; }
    return null;
  };
  const web = async (input, init = {}) => {
    const url = new URL(input);
    if (url.host !== "files.test") return server.fetch(input, init);
    if (init.method === "POST") { const id = `file${sent.push(init.body)}`; files[id] = init.body; return Response.json({ storageId: id }); }
    const at = url.pathname.slice(1); sent.gets = [...(sent.gets ?? []), at];
    return files[at] ? new Response(files[at]) : new Response(null, { status: 404 });
  };
  let cloud;
  const s = setUp({ cloud: () => cloud?.avatars, fetch: web });
  cloud = createCloud({ dir: path.join(root, "cloud"), secrets: { encrypt: (t) => t, decrypt: (t) => t }, server: SERVER, clients: server.clients, fetch: web, openLink: (u) => server.opened.push(u), log: () => {}, avatars: () => s.avatars, copyAfter: 1e9, pace: { steady: 50, around: 50, checks: [400, 400], tick: 20 } });
  cloud.start();
  const signedIn = cloud.signIn();
  await until(() => server.opened.length);
  cloud.openUrl(server.back());
  await signedIn;
  await until(() => cloud.state().link === "ready");
  return { ...s, server, cloud, files, rows, sent, wear, row: (id) => cloud.state().mates.find((m) => m.id === id), close: async () => { await s.avatars.close(); await cloud.close(); } };
}

test("an avatar made here goes to the server for a mate of the cloud, once, and later states follow", async () => {
  const s = await withCloud(), id = await chosen(s);
  await s.cloud.update("m1", { avatar: id });
  const [adopted] = s.server.called("mates/avatars:adopt");
  expect(adopted).toEqual({ organizationId: "org1", words: ask.words, standing: "file1" });
  await until(() => s.row("m1").avatar === id); // by the id it has here
  s.asked[4].give("laptop");
  await until(() => s.server.called("mates/avatars:fill").length === 1);
  expect(s.server.called("mates/avatars:fill")[0]).toEqual({ avatarId: "av1", state: "laptop", storageId: "file2" });
  s.server.reach(false); // the other is made while there is no connection
  s.asked[5].give("phone");
  await until(() => s.last().status === "ready");
  s.server.reach(true);
  await until(() => s.cloud.state().link === "ready");
  await until(() => { s.clock.now += 61_000; s.avatars.sweep(); return s.server.called("mates/avatars:fill").length === 2; });
  await s.cloud.update("m2", { avatar: id });
  expect(s.server.called("mates/avatars:adopt").length).toBe(1);
  await s.cloud.update("m1", { avatar: null });
  expect(s.server.called("mates/index:update").at(-1)).toEqual({ mateId: "m1", avatarId: null });
  await until(() => s.row("m1").avatar === null);
  delete s.rows.av1; // the server deletes one nobody wears
  await s.cloud.update("m1", { avatar: id });
  expect(s.server.called("mates/avatars:adopt").length).toBe(2);
  await s.close();
}, 20_000);

test("an avatar of the server's is copied here, and drawn from the copy", async () => {
  const s = await withCloud();
  Object.assign(s.files, { a: png("a"), b: WEBP, c: png("c") });
  s.rows.server1 = { standing: "a", laptop: "b" };
  s.wear("m1", "server1");
  await until(() => s.avatars.of(s.row("m1").avatar));
  await until(() => s.avatars.of("server1").laptop.endsWith(".webp"));
  const had = s.avatars.of("server1");
  expect(had.phone).toBe(had.standing);
  s.rows.server1.phone = "c";
  s.wear("m1", "server1");
  await until(() => { s.row("m1"); return s.avatars.of("server1").phone !== had.standing; });
  expect(s.avatars.of("server1").standing).toBe(had.standing);
  expect(s.sent.gets).toEqual(["a", "b", "c"]); // each once
  await s.close();
  expect(s.again().of("server1").phone).toBeTruthy(); // there without a connection
}, 20_000);

test("one Mates makes is heard of as it is made, with pictures the window can draw", async () => {
  const s = await withCloud();
  expect(await s.avatars.makers()).toEqual(["chatgpt", "cloud"]);
  const id = await s.avatars.start({ ...ask, by: "cloud", references: [{ type: "image/png", bytes: new Uint8Array(PNG) }] });
  expect(s.server.called("mates/avatars:start")).toEqual([{ organizationId: "org1", words: ask.words, references: ["file1"] }]);
  await until(() => s.last()?.avatarId === id);
  s.files.d = png("d");
  s.rows[id].says = { status: "drafted", drafts: [null, "https://files.test/d", null, null] };
  s.server.tell("mates/avatars:get");
  await until(() => s.last().drafts[1]?.startsWith("mates-avatar://"));
  expect(s.last().status).toBe("drafted");
  expect(s.told.some((a) => a.status === "drafted" && !a.drafts.some(Boolean))).toBe(false); // never drafted with nothing to show
  s.rows[id].says = { status: "drafted", drafts: ["https://files.test/lost", "https://files.test/gone"] };
  s.server.tell("mates/avatars:get");
  await until(() => s.last().status === "failed");
  expect(s.last().error).toBe("The picture could not be loaded.");
  const { length } = s.sent.gets;
  await new Promise((r) => setTimeout(r, 30));
  expect(s.sent.gets.length).toBe(length); // and not asked for on and on
  expect(s.asked).toEqual([]);
  await s.close();
}, 20_000);

test("a mate of this Mac keeps the id of its avatar, and another animal takes it off", () => {
  const store = openStore(root), engine = createEngine({ store, agents: {}, door: {}, browser: {} });
  const id = engine.create({ name: "Ada", job: "", face: "koala", avatar: "mac-1", agent: "claude" }), avatar = () => engine.mates()[0].avatar;
  expect(avatar()).toBe("mac-1");
  engine.update(id, { name: "Bo", face: "koala" });
  expect(avatar()).toBe("mac-1");
  engine.update(id, { face: "penguin" });
  expect(avatar()).toBeNull();
  engine.update(id, { avatar: "../x" });
  expect(avatar()).toBeNull();
});

// ---- Codex: the stand-in of the e2e tests, in a process of its own, where the real one can never be found ----

async function codex(plans, code) {
  const at = fs.mkdtempSync(path.join(root, "codex-"));
  fs.writeFileSync(path.join(at, "plans.json"), JSON.stringify(plans));
  const bin = path.join(electron, "../e2e/stand-in/codex"), work = path.join(at, "work"), home = path.join(at, "home");
  fs.mkdirSync(work, { recursive: true }); fs.mkdirSync(home, { recursive: true });
  const p = Bun.spawn([process.execPath, "-e", `require(${JSON.stringify(path.join(electron, "agents/find.cjs"))}).find = async () => ${JSON.stringify(bin)};
    const c = require(${JSON.stringify(path.join(electron, "agents/codex.cjs"))}), work = ${JSON.stringify(work)}, faces = ${JSON.stringify(path.join(electron, "../public/faces"))};
    (async () => { ${code} })().then((v) => console.log(JSON.stringify(v ?? null)), (e) => console.log(JSON.stringify({ error: e.message })));`], { env: { ...process.env, HOME: at, CODEX_HOME: home, E2E_DIR: at }, stdout: "pipe", stderr: "inherit" });
  const said = JSON.parse((await new Response(p.stdout).text()).trim().split("\n").at(-1));
  let calls = []; try { calls = fs.readFileSync(path.join(at, "calls.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l)); } catch { /* none */ }
  return { said, calls, left: fs.existsSync(path.join(home, "generated_images")) ? fs.readdirSync(path.join(home, "generated_images")) : [] };
}
const PICTURE = "const b = await c.picture({ cwd: work, prompt: 'A fox', images: [faces + '/koala.png', faces + '/penguin.png'] }); return b.subarray(1, 4).toString();";

test("Codex makes one picture in a conversation of its own, with nothing else to act with, and keeps no copy", async () => {
  const { said, calls: [call], left } = await codex({}, PICTURE);
  expect(said).toBe("PNG");
  expect(left).toEqual([]);
  expect(call).toMatchObject({ prompt: "A fox", there: true, environments: [], files: [] });
  expect(call.system).toContain('"num_last_images_to_include" to 2');
  expect(call.argv).toContain("features.image_generation=true");
  for (const off of ["features.shell_tool=false", "features.unified_exec=false", "features.view_image=false", 'web_search="disabled"', "agents.enabled=false"]) expect(call.argv).toContain(off);
  expect(call.argv.join(" ")).not.toContain("mcp_servers.mates");
});
test("an ordinary turn still has no pictures", () => {
  const { config, wrong } = require(path.join(electron, "agents/codex.cjs"));
  for (const c of [config({ url: "x", token: "t" }), config()]) expect(c).toContain("features.image_generation=false");
  expect(wrong({ type: "imageGeneration" })).toContain("may not do");
  expect(wrong({ type: "commandExecution" }, true, true)).toContain("may not do");
});
test("a refusal is a short sentence, and a plan without pictures is known beforehand", async () => {
  const [limit, refused, able, free] = await Promise.all([codex({ pictures: "limit" }, PICTURE), codex({ pictures: "refuse" }, PICTURE), codex({}, "return await c.draws();"), codex({ codexPlan: "free" }, "return await c.draws();")]);
  expect(limit.said.error).toMatch(/^Your ChatGPT plan has reached its limit\. Try again after [\d: APMapm\u202f]+\.$/);
  expect(refused.said.error).toBe("ChatGPT could not make this picture. Try again, or use other words.");
  expect(able.said).toBe(true);
  expect(free.said).toBe(false);
});
test("stopping it ends Codex at once", async () => {
  const { said, calls } = await codex({ pictures: 60_000 }, `const stop = new AbortController(), t = Date.now(), calls = require("node:path").join(process.env.E2E_DIR, "calls.jsonl"), { existsSync, readFileSync } = require("node:fs");
    const drawing = setInterval(() => { if (existsSync(calls) && readFileSync(calls, "utf8").endsWith("\\n")) { clearInterval(drawing); stop.abort(new Error("Stopped.")); } }, 5);
    try { await c.picture({ cwd: work, prompt: "A fox" }, stop.signal); } catch (e) { return { why: e.message, quick: Date.now() - t < 5000 }; }`);
  expect(said).toEqual({ why: "Stopped.", quick: true });
  expect(() => process.kill(calls[0].draws, 0)).toThrow();
});

test("a picture of the person's own is every state at once, goes to the cloud as one file, and is there after a restart", async () => {
  const sent = [], adopted = [], cloud = { ready: () => true, reached: () => true, org: () => "o1", has: async () => true, upload: async (bytes) => { sent.push(bytes); return `f${sent.length}`; }, adopt: async (made) => { adopted.push(made); return "cloud1"; } };
  const s = setUp({ cloud: () => cloud }), made = s.avatars.own({ laptop: new Uint8Array(PNG) });
  expect(made.standing).toMatch(/^mates-avatar:\/\/pictures\/mac-/);
  expect([made.laptop, made.phone]).toEqual([made.standing, made.standing]);
  expect(s.avatars.of(made.id)).toEqual(made);
  expect(s.asked.length).toBe(0);
  expect(await s.avatars.toCloud(made.id)).toBe("cloud1");
  expect([sent.length, adopted]).toEqual([1, [{ words: "", standing: "f1", laptop: "f1", phone: "f1" }]]);
  expect(s.again().of(made.id)).toEqual(made);
  for (const bad of [new Uint8Array(WEBP), new Uint8Array(4 * 1024 * 1024), "png", null]) expect(() => s.avatars.own({ standing: bad })).toThrow("could not be read");
  expect(() => s.avatars.own({})).toThrow("Choose a picture");
  await s.avatars.drop(made.id);
  expect(s.avatars.of(made.id)).toBeNull();
  const three = s.avatars.own({ standing: png(1), laptop: png(2), phone: png(3) });
  expect(new Set([three.standing, three.laptop, three.phone]).size).toBe(3);
  await s.avatars.toCloud(three.id);
  expect(adopted[1]).toEqual({ words: "", standing: "f2", laptop: "f3", phone: "f4" });
});

test("a picture fills the square from its middle, and a cut out one goes in whole", async () => {
  const { squared } = await import("../apps/web/src/lib/square-picture.ts");
  expect(squared(1000, 500, false, 100)).toEqual({ x: -50, y: 0, width: 200, height: 100 });
  expect(squared(1000, 500, true, 100)).toEqual({ x: 0, y: 25, width: 100, height: 50 });
});
