import { afterAll, afterEach, beforeAll, beforeEach, expect, spyOn, test } from "bun:test";
import sharp from "../apps/web/node_modules/sharp";
import { backend } from "./micro-apps-db.mjs";
import * as avatars from "../apps/web/convex/mates/avatars.ts";
import { fitFigure } from "../apps/web/convex/mates/avatarMaker.ts";
import { avatarOf, releaseAvatar, takeAvatar } from "../apps/web/convex/lib/mateAvatar.ts";
import { AVATAR_STYLE_PICTURES, draftPrompt, statePrompt } from "../apps/web/convex/lib/avatarStyle.ts";
import { WEB_URL } from "../apps/web/convex/lib/instance.ts";
import { AVATAR_MODEL, avatarHoldUsd } from "../apps/web/convex/lib/ai/avatarModel.ts";

// A mate's own avatar (mates/avatars.ts), with a stand-in for OpenRouter's
// Image API: no picture here is paid for.

/** This host's own portrait that shows a style or a pose: none where the maker could not fetch it. */
const style = (state) => (WEB_URL.startsWith("https://") ? [WEB_URL + AVATAR_STYLE_PICTURES[state]] : []);

const realFetch = globalThis.fetch;
const realKey = process.env.OPENROUTER_API_KEY;
let warn;
// The same pictures, packed in less time.
const { webp, png: asPng } = sharp.prototype;
beforeAll(() => {
  sharp.prototype.webp = function (o) { return webp.call(this, { ...o, effort: 0 }); };
  sharp.prototype.png = function (o) { return asPng.call(this, { ...o, compressionLevel: 1 }); };
});
afterAll(() => { Object.assign(sharp.prototype, { webp, png: asPng }); });
beforeEach(() => {
  process.env.OPENROUTER_API_KEY = "or-test";
  warn = spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  globalThis.fetch = realFetch;
  if (realKey === undefined) delete process.env.OPENROUTER_API_KEY;
  else process.env.OPENROUTER_API_KEY = realKey;
  warn.mockRestore();
});

/** A picture of a block on nothing, or on white. Each is drawn once. */
const drawn = new Map();
const picture = (alpha = 0) => {
  if (!drawn.has(alpha)) drawn.set(alpha, draw(alpha));
  return drawn.get(alpha);
};
const draw = (alpha) =>
  sharp({ create: { width: 400, height: 400, channels: 4, background: { r: 255, g: 255, b: 255, alpha } } })
    .composite([{ input: { create: { width: 100, height: 120, channels: 4, background: "#884422" } }, left: 40, top: 60 }])
    .png()
    .toBuffer();

/** The picture maker: `answer(n, body)` may stand in for the nth call. */
function maker(answer = () => undefined) {
  const asked = [];
  globalThis.fetch = async (url, init) => {
    expect(String(url)).toBe("https://openrouter.ai/api/v1/images");
    const body = JSON.parse(init.body);
    asked.push(body);
    return (
      (await answer(asked.length, body)) ??
      Response.json({ data: [{ b64_json: (await picture()).toString("base64"), media_type: "image/png" }], usage: { cost: 0.03 } })
    );
  };
  return asked;
}
const refuse = (status, message = "no") => Response.json({ error: { message } }, { status });

function world() {
  const w = backend();
  // As Convex does, a row read is a copy: a later write does not change it.
  const { get } = w.ctx.db;
  w.ctx.db.get = async (id) => structuredClone(await get(id));
  const files = new Map();
  let n = 0;
  const put = (blob) => {
    const row = w.add("_storage", { contentType: blob.type, size: blob.size });
    files.set(row._id, blob);
    n++;
    return row._id;
  };
  Object.assign(w.ctx.storage, {
    store: async (blob) => put(blob),
    get: async (id) => files.get(id) ?? null,
    getUrl: async (id) => (files.has(id) ? `https://files.test/${id}` : null),
    delete: async (id) => {
      if (!files.delete(id)) throw new Error(`No file ${id}`);
      await w.ctx.db.delete(id);
    },
  });
  const org = w.add("organizations", { name: "Acme", subscriptionPlan: "start" })._id;
  const person = (clerkId) => {
    const id = w.add("users", { clerkId, firstName: clerkId })._id;
    w.add("memberships", { orgId: org, userId: id, status: "active", role: "member" });
    return id;
  };
  const ada = person("ada");
  const bob = person("bob");
  const call = (name, args, as = "ada") => w.call(avatars[name], args, as);
  const pictures = () => w.drain(["mates/avatarMaker:make"]);
  const row = (id) => w.ctx.db.get(id);
  const ledger = () => w.tables.aiCostEvents ?? [];
  return { ...w, org, ada, bob, files, put, call, pictures, row, ledger, made: () => n };
}

const png = async () => new Blob([await picture()], { type: "image/png" });
const said = async (promise) => {
  try {
    await promise;
  } catch (error) {
    return error.data ?? String(error);
  }
  return null;
};

test("a figure is cut out and set on the bottom edge, in the middle, filling our share of the square", async () => {
  const fitted = await fitFigure(await picture());
  const { data, info } = await sharp(fitted).raw().toBuffer({ resolveWithObject: true });
  expect([info.width, info.height, info.channels, (await sharp(fitted).metadata()).format]).toEqual([512, 512, 4, "webp"]);
  const alpha = (x, y) => data[(y * 512 + x) * 4 + 3];
  let seen = 0;
  for (let i = 3; i < data.length; i += 4) if (data[i] > 128) seen++;
  expect(seen / (512 * 512)).toBeCloseTo(0.62, 1);
  expect(alpha(256, 511)).toBe(255);
  expect(alpha(256, 5)).toBe(0);
  expect(alpha(5, 511)).toBe(0);
  expect(alpha(506, 511)).toBe(0);
  // A picture with its ground filled in would show as a box.
  expect(await fitFigure(await picture(1))).toBeNull();
});

test("words become four drafts; the picked one is made again in full, and the other states from that", async () => {
  const w = world();
  const asked = maker();
  const ref = w.put(await png());
  const id = await w.call("start", { organizationId: w.org, words: " a sleepy fox ", references: [ref] });
  expect(await w.call("get", { avatarId: id })).toMatchObject({ status: "drafting", drafts: [null, null, null, null] });
  expect(w.ledger().map((r) => [r.status, r.siteKey, r.userId])).toEqual(Array(4).fill(["attempted", "mates.avatar", w.ada]));

  await w.pictures();
  expect(asked).toHaveLength(4);
  expect(asked[0]).toMatchObject({ model: AVATAR_MODEL, quality: "medium", background: "transparent", aspect_ratio: "1:1" });
  expect(asked[0].prompt).toContain("a sleepy fox");
  expect(asked[0].input_references.map((r) => r.image_url.url.slice(0, 22))).toEqual([...style("standing").map((url) => url.slice(0, 22)), "data:image/webp;base64"]);
  const drafted = await w.call("get", { avatarId: id });
  expect(drafted.status).toBe("drafted");
  expect(drafted.drafts.every((url) => url?.startsWith("https://files.test/"))).toBe(true);

  await w.call("choose", { avatarId: id, pick: 2 });
  expect(w.files.has(ref)).toBe(false);
  const chosen = await w.call("get", { avatarId: id });
  expect(chosen).toMatchObject({ status: "making", pick: 2, states: { standing: { status: "ready", url: drafted.drafts[2] }, laptop: { status: "making" }, phone: { status: "making" } } });
  // Pressed twice: nothing more is asked for.
  await w.call("choose", { avatarId: id, pick: 2 });
  await w.pictures();
  expect(asked.slice(4).map((b) => [b.quality, b.input_references.length])).toEqual([["high", 1], ["high", 1 + style("laptop").length], ["high", 1 + style("phone").length]]);
  expect(asked[5].input_references.slice(1).map((r) => r.image_url.url)).toEqual(style("laptop"));
  expect(asked[6].input_references.slice(1).map((r) => r.image_url.url)).toEqual(style("phone"));
  // Both from the master, not from each other.
  expect(asked[5].input_references[0]).toEqual(asked[6].input_references[0]);

  const ready = await w.call("get", { avatarId: id });
  expect(ready.status).toBe("ready");
  expect(new Set([drafted.drafts[2], ...Object.values(ready.states).map((s) => s.url)]).size).toBe(4);
  expect(w.ledger().map((r) => [r.status, r.costStatus, r.costMicros])).toEqual(Array(7).fill(["completed", "provider_reported", 30_000]));
  expect(w.files.size).toBe(7);
});

test("a mate takes the avatar, others in the organization then see it, and it goes with every file when let go", async () => {
  const w = world();
  maker();
  const id = await w.call("start", { organizationId: w.org, words: "a fox" });
  await w.pictures();
  expect(await said(takeAvatar(w.ctx, id, w.org, w.ada))).toBe("This avatar is not made yet");
  await w.call("choose", { avatarId: id, pick: 0 });
  expect(await w.call("get", { avatarId: id }, "bob")).toBeNull();
  expect(await said(takeAvatar(w.ctx, id, w.org, w.bob))).toBe("This avatar is gone");
  // Taken while its states are still being made: they still arrive.
  await takeAvatar(w.ctx, id, w.org, w.ada);
  expect(w.files.size).toBe(1);
  const mate = w.add("mates", { organizationId: w.org, ownerId: w.ada, name: "June", avatarId: id });
  const early = await avatarOf(w.ctx, mate);
  expect(early.laptop).toBe(early.standing);
  await w.pictures();
  const worn = await avatarOf(w.ctx, mate);
  expect(new Set([worn.standing, worn.laptop, worn.phone]).size).toBe(3);
  expect(w.files.size).toBe(3);
  expect(await w.call("get", { avatarId: id }, "bob")).toMatchObject({ status: "ready", drafts: [] });
  expect(await said(w.call("drop", { avatarId: id }))).toBe("A mate has this avatar");
  expect(await said(w.call("redraft", { avatarId: id, words: "a cat" }))).toBe("A mate has this avatar. Start a new one.");

  await releaseAvatar(w.ctx, id);
  expect(await w.row(id)).toBeTruthy();
  await w.ctx.db.patch(mate._id, { avatarId: undefined });
  await releaseAvatar(w.ctx, id);
  expect(await w.row(id)).toBeNull();
  expect(w.files.size).toBe(0);
  expect(await avatarOf(w.ctx, { avatarId: id })).toBeNull();
});

test("one state again keeps the picture it has until the new one, and keeps it when that fails", async () => {
  const w = world();
  const asked = maker((n) => (n === 9 ? refuse(500) : undefined));
  const id = await w.call("start", { organizationId: w.org, words: "a fox" });
  await w.pictures();
  await w.call("choose", { avatarId: id, pick: 0 });
  expect(await said(w.call("again", { avatarId: id, state: "standing" }))).toBe("This one is still being made");
  await w.pictures();
  const before = (await w.call("get", { avatarId: id })).states.laptop.url;
  await w.call("again", { avatarId: id, state: "laptop" });
  expect((await w.call("get", { avatarId: id })).states.laptop).toEqual({ status: "making", url: before });
  await w.pictures();
  const after = (await w.call("get", { avatarId: id })).states.laptop;
  expect(after.status).toBe("ready");
  expect(after.url).not.toBe(before);
  expect(w.files.size).toBe(7);
  await w.call("again", { avatarId: id, state: "laptop" });
  await w.pictures();
  expect(asked).toHaveLength(9);
  expect((await w.call("get", { avatarId: id })).states.laptop).toEqual({ status: "failed", url: after.url, error: "The picture could not be made. Try again." });
  expect(w.ledger().at(-1)).toMatchObject({ status: "failed", costStatus: "unknown" });
});

test("a draft that fails is left out; when all fail the set says why, and costs nothing", async () => {
  const w = world();
  maker((n) => (n <= 5 ? refuse(400, "safety") : undefined));
  const id = await w.call("start", { organizationId: w.org, words: "a fox" });
  await w.pictures();
  expect(await w.call("get", { avatarId: id })).toMatchObject({ status: "failed", error: "The picture maker would not make this. Try other words or pictures." });
  expect(w.ledger().every((r) => r.status === "failed" && r.costMicros === undefined)).toBe(true);
  await w.call("redraft", { avatarId: id, words: "a cat" });
  await w.pictures();
  const got = await w.call("get", { avatarId: id });
  expect([got.status, got.error, got.drafts.filter(Boolean).length]).toEqual(["drafted", undefined, 3]);
  expect(await said(w.call("choose", { avatarId: id, pick: 0 }))).toBe("This draft is gone");
});

test("without a full picture the draft goes on standing in, and the states can be asked for", async () => {
  const w = world();
  maker((n) => (n === 5 ? refuse(502) : undefined));
  const id = await w.call("start", { organizationId: w.org, words: "a fox" });
  await w.pictures();
  await w.call("choose", { avatarId: id, pick: 1 });
  await w.pictures();
  const got = await w.call("get", { avatarId: id });
  expect(got).toMatchObject({ status: "ready", states: { standing: { status: "ready", url: got.drafts[1] }, laptop: { status: "failed" }, phone: { status: "failed" } } });
  await w.call("again", { avatarId: id, state: "phone" });
  await w.pictures();
  expect((await w.call("get", { avatarId: id })).states.phone.status).toBe("ready");
});

test("Back and another pick replaces the states; an answer to a call since replaced is thrown away but paid for", async () => {
  const w = world();
  maker();
  const id = await w.call("start", { organizationId: w.org, words: "a fox" });
  await w.pictures();
  await w.call("choose", { avatarId: id, pick: 0 });
  const [late] = w.scheduled.filter((job) => job.name === "mates/avatarMaker:make");
  const work = await w.ctx.runQuery("mates/avatars:work", late.args);
  expect(work.quality).toBe("high");
  await new Promise((r) => setTimeout(r, 2));
  await w.call("choose", { avatarId: id, pick: 3 });
  expect(await w.ctx.runQuery("mates/avatars:work", late.args)).toBeNull();
  const stray = w.put(await png());
  await w.ctx.runMutation("mates/avatars:made", { ...late.args, storageId: stray, cost: { usd: 0.1, stated: true } });
  expect(w.files.has(stray)).toBe(false);
  expect(w.ledger()[4]).toMatchObject({ status: "completed", costMicros: 100_000 });
  await w.pictures();
  const got = await w.call("get", { avatarId: id });
  expect([got.status, got.pick]).toEqual(["ready", 3]);
  expect(w.files.size).toBe(7);
  // New words: every picture of the old set goes.
  await w.call("redraft", { avatarId: id, words: "a cat" });
  expect(w.files.size).toBe(0);
  // Dropped while being made: nothing of it stays.
  const jobs = w.scheduled.filter((job) => job.name === "mates/avatarMaker:make").length;
  expect(jobs).toBe(4);
  await w.call("drop", { avatarId: id });
  await w.pictures();
  expect([w.files.size, await w.row(id), await w.call("get", { avatarId: id })]).toEqual([0, null, null]);
  expect(await said(w.call("drop", { avatarId: id }))).toBeNull();
});

test("a call that never answers is given up on", async () => {
  const w = world();
  maker();
  const id = await w.call("start", { organizationId: w.org, words: "a fox" });
  w.scheduled.splice(0, w.scheduled.length, ...w.scheduled.filter((job) => job.name !== "mates/avatarMaker:make"));
  await w.drain(["mates/avatars:giveUp"]);
  expect((await w.call("get", { avatarId: id })).status).toBe("failed");
});

test("a picture that cannot be kept is charged, at its hold when no cost is stated", async () => {
  const w = world();
  maker(async () => Response.json({ data: [{ b64_json: (await picture(1)).toString("base64") }] }));
  const id = await w.call("start", { organizationId: w.org, words: "a fox" });
  await w.pictures();
  expect((await w.call("get", { avatarId: id })).status).toBe("failed");
  expect(w.ledger()[0]).toMatchObject({ status: "completed", costStatus: "estimated", costMicros: Math.round(avatarHoldUsd("medium", style("standing").length) * 1e6) });
  expect(w.made()).toBe(0);
});

test("one running set per person, the limits, and who may do what", async () => {
  const w = world();
  const asked = maker();
  const start = (extra, as) => w.call("start", { organizationId: w.org, words: "a fox", ...extra }, as);
  expect(await said(start({ words: "  " }))).toBe("Say what it should look like");
  expect(await said(start({ words: "x".repeat(1001) }))).toBe("Keep it under 1,000 characters");
  const refs = await Promise.all([1, 2, 3, 4].map(async () => w.put(await png())));
  expect(await said(start({ references: refs }))).toBe("Add up to 3 pictures");
  const text = w.put(new Blob(["hello"], { type: "text/plain" }));
  expect(await said(start({ references: [text] }))).toBe("Use a PNG, JPEG or WebP picture");
  const big = w.add("_storage", { contentType: "image/png", size: 11 * 1024 * 1024 })._id;
  expect(await said(start({ references: [big] }))).toBe("Keep each picture under 10 MB");
  expect(await said(start({}, null))).toBe("You are not in this organization");
  expect(await said(w.call("uploadUrl", { organizationId: w.org }, null))).toBe("You are not in this organization");
  expect(w.tables.mateAvatars ?? []).toHaveLength(0);

  const id = await start({ words: "", references: refs.slice(0, 1) });
  expect(await said(start({}))).toBe("Another avatar is still being made. Wait for it to finish.");
  expect(await said(w.call("redraft", { avatarId: id, words: "a cat" }))).toBe("These are still being made");
  for (const [name, args] of [["redraft", { words: "x" }], ["choose", { pick: 0 }], ["again", { state: "phone" }], ["drop", {}]]) {
    expect(await said(w.call(name, { avatarId: id, ...args }, "bob"))).toBe("This avatar is gone");
  }
  await start({}, "bob");
  await w.pictures();
  expect(asked).toHaveLength(8);
  expect(await start({})).not.toBe(id);
});

test("nothing is asked for from someone suspended, or when no maker is set up", async () => {
  const w = world();
  const asked = maker();
  const ask = () => said(w.call("start", { organizationId: w.org, words: "a fox" }));
  await w.ctx.db.patch(w.ada, { suspendedAt: 1 });
  expect(await ask()).toContain("suspended");
  await w.ctx.db.patch(w.ada, { suspendedAt: undefined });
  w.tables.mateAvatars.length = 0;
  delete process.env.OPENROUTER_API_KEY;
  expect(await ask()).toBe("Avatars can't be made right now");
  await w.pictures();
  expect([asked.length, w.ledger().length]).toEqual([0, 0]);
});

test("an avatar made on a Mac is kept as sent, and a state can follow; it costs no credits", async () => {
  const w = world();
  const asked = maker();
  const [standing, laptop, phone, other] = await Promise.all([1, 2, 3, 4].map(async () => w.put(await png())));
  const id = await w.call("adopt", { organizationId: w.org, words: "a fox", standing, laptop });
  expect(await w.call("get", { avatarId: id })).toMatchObject({ status: "making", states: { standing: { status: "ready" }, laptop: { status: "ready" }, phone: { status: "making" } } });
  await w.drain(["mates/avatars:giveUp"]);
  expect(await w.call("get", { avatarId: id })).toMatchObject({ status: "ready", states: { phone: { status: "failed" } } });
  await w.call("fill", { avatarId: id, state: "phone", storageId: phone });
  await w.call("fill", { avatarId: id, state: "laptop", storageId: other });
  expect(w.files.has(laptop)).toBe(false);
  expect(await w.call("get", { avatarId: id })).toMatchObject({ status: "ready", states: { phone: { status: "ready", url: `https://files.test/${phone}` } } });
  expect(await said(w.call("fill", { avatarId: id, state: "phone", storageId: phone }, "bob"))).toBe("This avatar is gone");
  expect([asked.length, w.ledger().length]).toEqual([0, 0]);
});

test("one picture of the person's own is every state, costs nothing, and goes with its avatar", async () => {
  const w = world(), asked = maker(), picture = w.put(await png());
  const id = await w.call("adopt", { organizationId: w.org, words: "", standing: picture, laptop: picture, phone: picture });
  const url = `https://files.test/${picture}`;
  expect(await w.call("get", { avatarId: id })).toMatchObject({ status: "ready", states: { standing: { url }, laptop: { url }, phone: { url } } });
  await w.call("drop", { avatarId: id });
  expect(w.files.has(picture)).toBe(false);
  expect([asked.length, w.ledger().length]).toEqual([0, 0]);
});

test("the words name our own portrait only when it goes along", () => {
  expect(draftPrompt("a fox", 1)).toContain("The first picture shows only the style");
  expect(draftPrompt("a fox", 1, false)).not.toContain("only the style");
  expect(draftPrompt("a fox", 1, false)).toContain("The picture shows the character to make");
  expect(statePrompt("laptop")).toContain("The second picture shows only the pose");
  expect(statePrompt("laptop", false)).not.toContain("second picture");
});
