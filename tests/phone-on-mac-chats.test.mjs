// What the iPhone app holds and draws of a Mac's chats (apps/mobile/src/mac/chats.ts, session.ts).

import { afterEach, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { arrived, elapsed, inOrder, NO_CHAT, openNeeds, readAgain, restState, rowsOf, toKeep, withItem } from "../apps/mobile/src/mac/chats.ts";
import { macLink } from "../apps/mobile/src/mac/link.ts";
import { fromBase64Url, primitives } from "../apps/mobile/src/mac/primitives.ts";
import { macSession } from "../apps/mobile/src/mac/session.ts";
import { readInvite } from "../apps/web/src/lib/phone-link/protocol.ts";
import { startMac, until } from "./phone-link-mac.mjs";

const item = (id, at, more = {}) => ({ id, at, kind: "mate", text: id, ...more }), ids = (list) => list.map((i) => i.id);

test("an item goes to its place in time, replaces itself, and moves when its turn comes", () => {
  const list = [item("a", 1), item("b", 3), item("q", 4, { queued: true })];
  expect(ids(withItem(list, item("c", 2)))).toEqual(["a", "c", "b", "q"]);
  expect(ids(withItem(list, item("c", 3)))).toEqual(["a", "b", "c", "q"]);
  expect(withItem(list, item("b", 3, { text: "more" }))[1].text).toBe("more");
  expect(ids(withItem([...list, item("d", 5)], item("q", 6)))).toEqual(["a", "b", "d", "q"]);
  expect(ids(list)).toEqual(["a", "b", "q"]);
});

test("read again, what was further up stays where the two meet, and what came meanwhile is on top", () => {
  const before = { items: [item("a", 1), item("b", 2), item("c", 3)], hasOlder: false, fresh: false };
  const again = readAgain(before, [item("b", 2), item("c", 3), item("d", 4)], []);
  expect([ids(again.items), again.hasOlder, again.fresh]).toEqual([["a", "b", "c", "d"], false, true]);
  expect(ids(readAgain(before, [item("x", 9)], []).items)).toEqual(["x"]);
  expect(readAgain(NO_CHAT, [item("x", 9, { text: "old" })], [item("x", 9, { text: "new" })]).items[0].text).toBe("new");
  expect(readAgain(before, [], [])).toEqual({ items: [], hasOlder: false, fresh: true });
});

test("rows: a time over an exchange, steps in one line, queued ones last", () => {
  const rows = rowsOf([item("u1", 0, { kind: "user" }), item("s1", 1, { kind: "step" }), item("s2", 2, { kind: "step" }), item("m1", 3), item("u2", 4, { kind: "user", queued: true }), item("s3", 5, { kind: "step" }), item("e", 6, { text: " " }), item("u3", 3_600_000, { kind: "user", text: "", routine: "Morning round" })]);
  expect(ids(rows)).toEqual(["time-u1", "u1", "steps-s1", "m1", "steps-s3", "time-u3", "u3", "u2"]);
  expect(ids(rows[2].steps)).toEqual(["s1", "s2"]);
});

test("a message whose sending was cut off is known again, and one said before is not taken for it", () => {
  const list = [item("a", 1, { kind: "user", text: "yes" })];
  expect(arrived(list, "yes", new Set(["a"]))).toBe(false);
  expect(arrived([...list, item("b", 2, { kind: "user", text: "yes\n" })], "yes", new Set(["a"]))).toBe(true);
  expect(arrived([item("m", 2, { text: "yes" })], "yes", new Set())).toBe(false);
});

test("what is kept: the last hundred, nobody at work, and nothing to answer", () => {
  expect(toKeep(Array.from({ length: 250 }, (_, i) => item(`${i}`, i)))[0].id).toBe("150");
  const state = { mac: "M", mates: [{ id: "a", status: "working", doing: "x", since: 1, problem: "p" }], needs: [{ id: "n2", mateId: "a", at: 2 }, { id: "n1", mateId: "a", at: 1 }, { id: "n0", mateId: "gone", at: 0 }] };
  expect(openNeeds(state).map(({ need }) => need.id)).toEqual(["n1", "n2"]);
  expect(restState(state)).toEqual({ mac: "M", mates: [{ id: "a", status: "idle", doing: null, since: null, problem: null }], needs: [] });
});

test("the list and what waits are put in order on the phone's engine, which has no toSorted", () => {
  const { toSorted } = Array.prototype;
  delete Array.prototype.toSorted;
  try {
    const mates = [{ id: "never" }, { id: "old", last: { at: 1 } }, { id: "new", last: { at: 2 } }], needs = [{ id: "n2", mateId: "old", at: 2 }, { id: "n1", mateId: "new", at: 1 }];
    expect(ids(inOrder(mates))).toEqual(["new", "old", "never"]);
    expect(openNeeds({ mac: "M", mates, needs }).map(({ need }) => need.id)).toEqual(["n1", "n2"]);
    expect([ids(mates), ids(needs)]).toEqual([["never", "old", "new"], ["n2", "n1"]]); // what was handed in stays as it was
  } finally {
    Object.defineProperty(Array.prototype, "toSorted", { value: toSorted, configurable: true, writable: true });
  }
});

test("how long, also when the Mac's clock is ahead", () => {
  expect([elapsed(null, 5), elapsed(9_000, 5_000), elapsed(0, 59_000), elapsed(0, 61_000), elapsed(0, 3_720_000)]).toEqual(["", "0s", "59s", "1m 1s", "1h 2m"]);
});

// ---- the session, with the Mac's real server ----

const open = [];
afterEach(async () => { for (const end of open.splice(0).reverse()) await end(); });

function keepIn(kept = { state: null, chats: {} }) {
  return { kept, state: () => kept.state, chat: (id) => kept.chats[id] ?? null, keepState: (s) => { kept.state = s; }, keepChat: (id, items) => { if (items) kept.chats[id] = [...items]; else delete kept.chats[id]; } };
}
const consentIn = (yes) => ({ yes, given() { return this.yes; }, async give() { this.yes = true; } });
async function connected(consent = consentIn(true)) {
  const mac = await startMac(); open.push(() => mac.stop());
  const P = primitives((n) => new Uint8Array(randomBytes(n))), at = readInvite(await mac.invite()), own = P.keyPair(), keep = keepIn();
  const start = (code) => {
    const session = macSession({ keep, consent, connect: (events) => macLink({ ...at, key: fromBase64Url(at.key), own, name: "phone", code, primitives: P, socket(url) { const s = new WebSocket(url); s.binaryType = "arraybuffer"; return s; }, ...events }) });
    open.push(() => session.close());
    return session;
  };
  const session = start(at.code);
  await mac.allow();
  await until(() => session.get().state, "the state");
  return { mac, session, keep, start };
}

test("a session: the chat that is open is read, news arrive in it, and the Mac knows it is in view", async () => {
  const { mac, session } = await connected(), chat = (id) => session.get().chats[id];
  expect(session.get().here).toBe(true);
  session.inView("mila"); session.open("mila");
  await until(() => chat("mila")?.fresh);
  expect(ids(chat("mila").items)).toEqual(["i1", "i2", "i4"]);
  await until(() => mac.link.inView("mila"));
  mac.say("mila", { id: "r", at: 100, text: "one" }); mac.say("mila", { id: "r", at: 100, text: "one two" });
  await until(() => chat("mila").items.at(-1).text === "one two");
  expect(chat("mila").items).toHaveLength(4);
  await session.send("mila", "Thanks");
  await until(() => chat("mila").items.at(-1).text === "Thanks");
  expect(await session.older("mila")).toBe(false);
  expect(chat("mila").hasOlder).toBe(false);
  mac.clear("mila");
  await until(() => !chat("mila").items.length);
});

test("a session: what is new in the open chat is read once", async () => {
  const { mac, session } = await connected();
  session.inView("mila");
  mac.world.mates = mac.world.mates.map((m) => (m.id === "mila" ? { ...m, unread: true } : m)); mac.tell();
  await until(() => mac.did.some(([call]) => call === "seen"));
  await until(() => !session.get().state.mates[0].unread);
  expect(mac.did.filter(([call]) => call === "seen")).toEqual([["seen", "mila"]]);
});

test("a session: answers a need, and it is gone", async () => {
  const { mac, session } = await connected();
  await session.answer("n2", { answer: "always" });
  expect(mac.did).toContainEqual(["answer", "n2", { answer: "always" }]);
  await until(() => !session.get().state.needs.some((n) => n.id === "n2"));
});

test("a session: put away it hangs up; back, what was said meanwhile is there, and nothing on the screen jumped", async () => {
  const { mac, session } = await connected();
  session.open("mila");
  await until(() => session.get().chats.mila?.fresh);
  session.rest();
  await until(() => !mac.link.get().phones[0].connected, "hanging up");
  mac.say("mila", { id: "away", at: 200, text: "Done." });
  const here = [];
  session.subscribe(() => here.push(session.get().here));
  session.inView("mila"); session.wake();
  session.open("mila");
  await until(() => session.get().chats.mila.items.some((i) => i.id === "away"));
  await until(() => mac.link.inView("mila"));
  expect(new Set(here)).toEqual(new Set([true]));
});

test("a session: offline, the list and the chats are there from what was kept, and nothing is sent", async () => {
  const { mac, session, keep, start } = await connected();
  // Every chat that something was said in is read ahead.
  await until(() => session.get().chats.june?.fresh && session.get().chats.mila?.fresh, "reading ahead");
  session.close();
  expect(ids(keep.kept.chats.mila)).toEqual(["i1", "i2", "i4"]);
  await mac.link.close();
  const later = start();
  expect(later.get()).toMatchObject({ here: false, state: { mac: "Test Mac", mates: [{ id: "mila" }, { id: "june" }], needs: [] } });
  later.open("june");
  expect(later.get().chats.june).toMatchObject({ fresh: false, items: [{ id: "j1" }] });
  await until(() => later.get().link.at === "offline");
  await expect(later.send("june", "hi")).rejects.toThrow("Your Mac is offline.");
  expect(mac.did.some(([call]) => call === "send")).toBe(false);
});

test("a session: a mate that was deleted on the Mac leaves nothing on the phone", async () => {
  const { mac, session, keep } = await connected();
  await until(() => session.get().chats.june?.fresh);
  session.rest();
  expect(keep.kept.chats.june).toBeDefined();
  session.wake();
  await until(() => session.get().link.at === "ready");
  mac.world.mates = mac.world.mates.filter((m) => m.id !== "june"); mac.tell();
  await until(() => session.get().state.mates.length === 1);
  session.close();
  expect(keep.kept.chats.june).toBeUndefined();
});

test("a session: before the person agreed nothing goes to a mate and no token to the Mac, whatever is asked for", async () => {
  const consent = consentIn(false), { mac, session, start } = await connected(consent), did = (call) => mac.did.some(([c]) => c === call);
  const token = "ExponentPushToken[abc]";
  expect(session.get().agreed).toBe(false);
  session.notify({ token, words: false });
  await expect(session.send("mila", "hi")).rejects.toThrow("Agree first");
  await expect(session.answer("n2", { answer: "yes" })).rejects.toThrow("Agree first");
  // Found again, it is still so.
  session.rest(); await until(() => !mac.link.get().phones[0].connected);
  session.wake(); await until(() => session.get().link.at === "ready");
  await expect(session.send("mila", "hi")).rejects.toThrow("Agree first");
  await session.older("mila");
  expect([did("send"), did("answer")]).toEqual([false, false]);
  await mac.link.notice({ mateId: "mila", kind: "needs", body: "x" });
  // One that could not be kept is no yes.
  const give = consent.give;
  consent.give = async () => { throw new Error("locked"); };
  await expect(session.agree()).rejects.toThrow("locked");
  expect(session.get().agreed).toBe(false);
  consent.give = give;
  await session.agree();
  await session.send("mila", "hi");
  expect(did("send")).toBe(true);
  // What was asked for before goes now: the Mac has the token once the phone is away.
  session.close(); await until(() => !mac.link.get().phones[0].connected);
  expect(mac.pushes).toHaveLength(0);
  await mac.link.notice({ mateId: "mila", kind: "needs", body: "x" });
  expect(mac.pushes[0].said[0].to).toBe(token);
  // The yes outlives the app.
  expect(start().get().agreed).toBe(true);
});
