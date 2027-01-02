import { afterEach, beforeEach, expect, test } from "bun:test";
import { add, forAgent, list, readForAgent, sweep } from "../apps/web/convex/mates/macItems.ts";
import { create, list as listMates, remove, update, voiceCaller } from "../apps/web/convex/mates/index.ts";
import { deleteByClerkId } from "../apps/web/convex/core/users/deletion.ts";
import { editTurn, parseEdit } from "../apps/web/src/lib/mate-chat/transcript.ts";
import { backend } from "./micro-apps-db.mjs";

// What is said to a Dynamic mate on its owner's Mac, kept in Casuro
// (convex/mates/macItems.ts): stored once however often it is sent, given
// to the mate in the order it arrived, shown by the time it was said, and
// gone with the mate.

const realSecret = process.env.FLUE_AGENT_SECRET;
beforeEach(() => (process.env.FLUE_AGENT_SECRET = "glue"));
afterEach(() => {
  if (realSecret === undefined) delete process.env.FLUE_AGENT_SECRET;
  else process.env.FLUE_AGENT_SECRET = realSecret;
});

function world() {
  const w = backend();
  // As Convex does: an index orders by all its fields, named in the range
  // or not, and is read a row at a time with for await.
  const { query } = w.ctx.db;
  const last = { by_mate_at: "at", by_mate_seq: "seq" };
  w.ctx.db.query = (table) => {
    const api = query(table);
    const { withIndex } = api;
    api.withIndex = (name, build) => withIndex(name, (q) => (build(q), last[name] ? q.gt(last[name], -1) : q));
    api[Symbol.asyncIterator] = async function* () {
      yield* await api.collect();
    };
    return api;
  };
  const org = w.add("organizations", { name: "Acme" });
  const people = ["owner", "other"].map((clerkId) => {
    const user = w.add("users", { clerkId, email: `${clerkId}@acme.test` });
    w.add("memberships", { orgId: org._id, userId: user._id, status: "active" });
    return user;
  });
  const mate = w.add("mates", { organizationId: org._id, ownerId: people[0]._id, name: "Jack", instructions: "" });
  w.signIn("owner");
  return { ...w, org, owner: people[0], mate, mateId: mate._id };
}

const T0 = Date.now() - 60 * 60 * 1000;
const item = (n, more = {}) => ({ itemId: `i${n}`, at: T0 + n * 1000, role: n % 2 ? "user" : "mate", text: `words ${n}`, ...more });
const send = (w, items, more = {}) => w.call(add, { mateId: w.mateId, deviceId: "mac1", deviceName: "Noor's Mac", now: Date.now(), items, ...more });
const given = (w, after, more = {}) => w.call(forAgent, { mateId: w.mateId, secret: "glue", after, ...more });
const texts = (page) => page.items.map((i) => i.text);

test("the same items sent again are stored once, and the order of arrival goes on", async () => {
  const w = world();
  expect(await send(w, [item(1), item(2)])).toEqual({ ok: true });
  expect(await send(w, [item(1, { text: "changed" }), item(2), item(3), item(3)])).toEqual({ ok: true });
  expect(w.rows("mateMacItems").map((r) => [r.itemId, r.seq, r.text])).toEqual([["i1", 1, "words 1"], ["i2", 2, "words 2"], ["i3", 3, "words 3"]]);
});

test("a reply that came with a copy to share is known by it, and the list says so", async () => {
  const w = world();
  await send(w, [item(1), item(2, { share: true })]);
  expect((await w.call(list, { mateId: w.mateId })).items.map((i) => i.share)).toEqual([undefined, true]);
  expect((await w.call(listMates, { organizationId: w.org._id }))[0]).toMatchObject({ keepsMacShare: true });
});

test("only the owner copies up and reads; a removed mate answers gone", async () => {
  const w = world();
  await send(w, [item(1)]);
  for (const who of ["other", null]) {
    await expect(w.call(add, { mateId: w.mateId, deviceId: "d", deviceName: "D", now: Date.now(), items: [item(9)] }, who)).rejects.toThrow("Not authorized");
    expect(await w.call(list, { mateId: w.mateId }, who)).toEqual({ items: [], more: false });
  }
  await expect(given(w, 0, { secret: "wrong" })).rejects.toThrow();
  await expect(w.call(readForAgent, { mateId: w.mateId, secret: "wrong" })).rejects.toThrow();
  await w.call(remove, { mateId: w.mateId });
  expect(await send(w, [item(2)])).toEqual({ gone: true });
  await w.drain(["mates/macItems:sweep"]);
  expect(w.rows("mateMacItems")).toEqual([]);
});

test("a call holds at most 100 items, and a very long text is cut with a note", async () => {
  const w = world();
  await expect(send(w, Array.from({ length: 101 }, (_, i) => item(i)))).rejects.toThrow("At most 100");
  expect(w.rows("mateMacItems")).toEqual([]);
  await send(w, [item(1, { text: "a".repeat(100_000) }), item(2, { text: "b".repeat(100_001) })]);
  const [whole, long] = w.rows("mateMacItems");
  expect(whole.text).toBe("a".repeat(100_000));
  expect(long.text).toHaveLength(100_000);
  expect(long.text).toEndWith("the rest is on the Mac]");
});

test("a Mac's clock is corrected when it is off by more than 30 seconds", async () => {
  const w = world();
  await send(w, [item(1)], { now: Date.now() - 20_000 });
  await send(w, [item(2)], { now: Date.now() + 3_600_000 });
  const [near, far] = w.rows("mateMacItems");
  expect(near.at).toBe(T0 + 1000);
  expect(Math.abs(far.at - (T0 + 2000 - 3_600_000))).toBeLessThan(1000);
});

test("the chat reads pages by the time it was said, oldest first, and no moment is split", async () => {
  const w = world();
  // Arrives late, said early, from another Mac.
  await send(w, [item(4), item(5), item(6)]);
  await send(w, [item(1), item(2, { at: T0 + 3000 }), item(3, { agent: "codex" })], { deviceId: "mac2", deviceName: "Studio" });
  const first = await w.call(list, { mateId: w.mateId, limit: 4 });
  expect(texts(first)).toEqual(["words 2", "words 3", "words 4", "words 5", "words 6"]);
  expect(first.more).toBe(true);
  expect(first.items[1]).toEqual({ itemId: "i3", deviceId: "mac2", deviceName: "Studio", at: T0 + 3000, role: "user", text: "words 3", agent: "codex" });
  const rest = await w.call(list, { mateId: w.mateId, before: first.items[0].at, limit: 4 });
  expect([texts(rest), rest.more]).toEqual([["words 1"], false]);
});

test("the mate gets what arrived after its cursor, late words included, and never what it was told before", async () => {
  const w = world();
  await send(w, [item(5, { known: true }), item(6), item(7)]);
  const first = await given(w, 0);
  expect(first).toMatchObject({ left: 0, upTo: 2 });
  expect(texts(first)).toEqual(["words 6", "words 7"]);
  expect(await given(w, 2)).toEqual({ items: [], left: 0, upTo: 2 });
  // Said before all of those, arrives after.
  await send(w, [item(1), item(2, { known: true })]);
  expect(await given(w, 2)).toMatchObject({ items: [{ seq: 3, text: "words 1", deviceName: "Noor's Mac", role: "user" }], left: 0, upTo: 3 });
  // Shown all the same.
  expect((await w.call(list, { mateId: w.mateId })).items).toHaveLength(5);
});

test("a turn is given the newest that fit, whole, with a count of the rest", async () => {
  const w = world();
  await send(w, [1, 2, 3, 4, 5].map((n) => item(n, { text: `${n}`.repeat(10_000) })));
  const page = await given(w, 1);
  expect(page).toMatchObject({ left: 1, upTo: 5 });
  expect(page.items.map((i) => [i.seq, i.text.length])).toEqual([[3, 10_000], [4, 10_000], [5, 10_000]]);
  // One that fits by itself in no turn is given cut, not dropped.
  await send(w, [item(6, { text: "6".repeat(50_000) })]);
  const long = await given(w, 5);
  expect(long).toMatchObject({ left: 0, upTo: 6 });
  expect(long.items[0].text).toHaveLength(32_000);
});

test("notes and events are for the mate only: the newest notes of each Mac, an event in its place", async () => {
  const w = world();
  const notes = (n, text) => item(n, { role: "mate", kind: "notes", text });
  await send(w, [notes(1, "old notes"), item(2), item(3, { kind: "event", text: "You said yes: send it" }), item(4), notes(5, "new notes")]);
  await send(w, [notes(6, "studio notes")], { deviceId: "mac2", deviceName: "Studio" });
  expect(texts(await w.call(list, { mateId: w.mateId }))).toEqual(["words 2", "words 4"]);
  const page = await given(w, 0);
  expect(page).toMatchObject({ left: 0, upTo: 6 });
  expect(page.items.map((i) => [i.kind, i.deviceName, i.text])).toEqual([
    ["notes", "Studio", "studio notes"], ["notes", "Noor's Mac", "new notes"],
    [undefined, "Noor's Mac", "words 2"], ["event", "Noor's Mac", "You said yes: send it"], [undefined, "Noor's Mac", "words 4"],
  ]);
  expect(await given(w, 6)).toEqual({ items: [], left: 0, upTo: 6 });
  expect(texts(await w.call(readForAgent, { mateId: w.mateId, secret: "glue" }))).toEqual(["words 2", "You said yes: send it", "words 4"]);
  // Notes copied up before more than fits are still given, and are not counted as left out.
  await send(w, [notes(7, "n".repeat(12_000)), ...[8, 9, 10, 11].map((n) => item(n, { text: "x".repeat(10_000) }))]);
  const full = await given(w, 6);
  expect(full.items.map((i) => [i.seq, i.text.length])).toEqual([[7, 10_666], [10, 10_000], [11, 10_000]]);
  expect(full).toMatchObject({ left: 2, upTo: 11 });
  // Notes alone.
  await send(w, [notes(12, "only")]);
  expect(await given(w, 11)).toMatchObject({ items: [{ text: "only", kind: "notes" }], left: 0, upTo: 12 });
});

test("older words can be looked up, by a word and further back", async () => {
  const w = world();
  await send(w, Array.from({ length: 60 }, (_, i) => item(i + 1, i === 3 ? { text: "The Rome trip" } : {})));
  const page = await w.call(readForAgent, { mateId: w.mateId, secret: "glue" });
  expect([page.items.length, page.items[0].text, page.before]).toEqual([40, "words 21", T0 + 21_000]);
  const older = await w.call(readForAgent, { mateId: w.mateId, secret: "glue", before: page.before });
  expect([older.items.length, older.before]).toEqual([20, null]);
  const found = await w.call(readForAgent, { mateId: w.mateId, secret: "glue", query: " rome " });
  expect(texts(found)).toEqual(["The Rome trip"]);
});

test("the sweep of a removed mate goes a batch at a time and leaves other mates' rows", async () => {
  const w = world();
  for (const from of [0, 100, 200]) await send(w, Array.from({ length: 50 }, (_, i) => item(from + i)));
  const other = w.add("mates", { organizationId: w.org._id, ownerId: w.owner._id, name: "Ivy", instructions: "" });
  await send(w, [item(1)], { mateId: other._id });
  await w.call(sweep, { mateId: w.mateId });
  expect(w.rows("mateMacItems")).toHaveLength(51);
  expect(await w.drain(["mates/macItems:sweep"])).toBe(1);
  expect(w.rows("mateMacItems").map((r) => r.mateId)).toEqual([other._id]);
});

test("the list says it keeps the Mac's chat; the same clientId is the same mate, and a removed one stays removed", async () => {
  const w = world();
  expect((await w.call(listMates, { organizationId: w.org._id }))[0]).toMatchObject({ keepsMacChat: true });
  const args = { organizationId: w.org._id, name: "Ann", instructions: "", clientId: "mac-ann" };
  const id = await w.call(create, args);
  expect(await w.call(create, { ...args, name: "Ann again", model: "not/allowed" })).toBe(id);
  expect((await w.call(listMates, { organizationId: w.org._id })).find((m) => m._id === id)).toMatchObject({ clientId: "mac-ann", name: "Ann" });
  // Another person's Mac may hold the same id; theirs is another mate.
  expect(await w.call(create, args, "other")).not.toBe(id);
  await w.call(remove, { mateId: id });
  await expect(w.call(create, args)).rejects.toThrow("This mate was removed");
  await expect(w.call(create, { ...args, clientId: "" })).rejects.toThrow("Not a mate's id");
  expect(await w.call(create, { ...args, clientId: undefined })).toBeString();
});

test("a mate's voice is kept on its row and told to a call; one that is not known is refused", async () => {
  const w = world();
  const args = { organizationId: w.org._id, name: "Ann", instructions: "", clientId: "mac-ann" };
  await expect(w.call(create, { ...args, voice: "robot" })).rejects.toThrow("Unknown voice: robot");
  const mateId = await w.call(create, { ...args, voice: "willow" });
  const row = async () => (await w.call(listMates, { organizationId: w.org._id })).find((m) => m._id === mateId);
  expect((await row()).voice).toBe("willow");
  await expect(w.call(update, { mateId, voice: "robot" })).rejects.toThrow("Unknown voice: robot");
  await w.call(update, { mateId, name: "Anna" });
  expect((await row()).voice).toBe("willow");
  await w.call(update, { mateId, voice: "vesper" });
  expect(await w.call(voiceCaller, { mateId })).toMatchObject({ voice: "vesper" });
  await w.call(update, { mateId, voice: "" });
  expect((await row()).voice).toBe("marin");
  expect(await w.call(voiceCaller, { mateId })).not.toHaveProperty("voice");
});

test("a deleted account takes its Mac's words and the ids of its removed mates along", async () => {
  const w = world();
  await send(w, [item(1)]);
  await w.call(remove, { mateId: await w.call(create, { organizationId: w.org._id, name: "Ann", instructions: "", clientId: "mac-ann" }) });
  // The other person owns the team, so the owner only leaves it.
  w.rows("memberships")[1].role = "owner";
  await w.call(deleteByClerkId, { clerkId: "owner" });
  await w.drain(["mates/macItems:sweep", "core/users/deletion:purgeStep"]);
  expect(w.rows("mateMacItems")).toEqual([]);
  expect(w.rows("removedMateClients")).toEqual([]);
});

test("an edit leaves what was said on the Mac standing, and still reads back", () => {
  const turn = editTurn("m1", "Tuesday");
  expect(turn).toContain("except what was said on my Mac");
  expect(parseEdit(turn)).toEqual({ sourceId: "m1", text: "Tuesday" });
});
