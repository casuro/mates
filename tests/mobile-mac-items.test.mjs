import { expect, test } from "bun:test";
import { olderPages, withPages } from "../apps/mobile/src/lib/mac-pages.ts";
import { sendOnce } from "../apps/mobile/src/lib/send-once.ts";
import { threadRows } from "../apps/mobile/src/lib/thread-rows.ts";
import { applyEdits, editTurn } from "../apps/web/src/lib/mate-chat/transcript.ts";
import { macOf, withMacItems } from "../apps/web/src/lib/mate-chat/mac-items.ts";
import { projectAgentTranscript } from "../apps/web/src/lib/mate-chat/project-transcript.ts";

// The phone's side of what was said to a mate on its owner's Mac
//: how far back it is read, how it is drawn,
// and that a message sent again is not answered twice.

const item = (itemId, at, role = "user", deviceName = "Studio Mac") => ({ itemId, deviceId: deviceName, deviceName, at, role, text: `said ${itemId}` });
const message = (id, at, role = "user", text = id) => ({
  id, role, purpose: role, display: "visible", timestamp: new Date(at).toISOString(), parts: [{ type: "text", text, state: "done" }],
});

/** A server holding `items`, read `size` at a time; only what `loaded` allows is in. */
const reader = (items, size, loaded = () => true) => (before) => {
  if (!loaded(before)) return undefined;
  const older = items.filter((i) => before === undefined || i.at < before);
  return { items: older.slice(-size), more: older.length > size };
};
const ten = Array.from({ length: 10 }, (_, i) => item(`i${i}`, i * 100));

test("Mac items are read back to the oldest message loaded, and no further", () => {
  expect(olderPages(reader(ten, 3), 350, 0)).toEqual({ befores: [700, 400], more: true, loading: false });
  expect(olderPages(reader(ten, 3), 800, 0)).toEqual({ befores: [], more: true, loading: false });
});

test("a mate with no conversation shows the newest page, and more as it is scrolled", () => {
  expect(olderPages(reader(ten, 4), null, 0).befores).toEqual([]);
  expect(olderPages(reader(ten, 4), null, 1).befores).toEqual([600]);
  expect(olderPages(reader(ten, 4), null, 9)).toEqual({ befores: [600, 200], more: false, loading: false });
});

test("a page on its way is waited for, and a server without the function has none", () => {
  expect(olderPages(reader(ten, 3, (before) => before === undefined), 0, 0)).toEqual({ befores: [700], more: false, loading: true });
  expect(olderPages(() => ({ items: [], more: false }), 0, 5)).toEqual({ befores: [], more: false, loading: false });
});

test("a server that does not move back ends the reading", () => {
  const stuck = () => ({ items: [item("a", 5)], more: true });
  expect(olderPages(stuck, 0, 0)).toEqual({ befores: [5], more: false, loading: false });
});

test("an item seen stays while its page is read again, once, by time", () => {
  const known = withPages([], [{ items: [item("b", 2), item("c", 3)], more: true }, undefined]);
  expect(withPages(known, [undefined])).toBe(known);
  const next = withPages(known, [{ items: [item("c", 3), item("d", 4)], more: true }, { items: [item("a", 1)], more: false }]);
  expect(next.map((i) => i.itemId)).toEqual(["a", "b", "c", "d"]);
});

/** The rows as the chat's screen makes them. */
function drawn(messages, items) {
  const here = withMacItems(applyEdits(messages), items, { loaded: messages, hasOlder: false });
  const { list } = projectAgentTranscript(here, { leadKey: "mate", includeToolCalls: true, runs: true, dataFor: (agent) => ({ agent }) });
  const macs = new Map(here.flatMap((m) => (macOf(m) === null ? [] : [[m.id, macOf(m)]])));
  return threadRows(list, undefined, macs).map((row) => (row.kind === "on" ? `on ${row.device} (${row.side})` : row.text));
}

test("a run said on one Mac is headed by its name once, on the side of its first message", () => {
  expect(drawn(
    [message("first", 1), message("last", 9)],
    [item("a", 2), item("b", 3, "mate"), item("c", 4, "mate", "Laptop"), item("d", 10, "mate")],
  )).toEqual([
    "first",
    "on Studio Mac (user)", "said a", "said b",
    "on Laptop (mate)", "said c",
    "last",
    "on Studio Mac (mate)", "said d",
  ]);
});

test("what was said on a Mac outlives an edit, and shows with no conversation at all", () => {
  const edited = [message("one", 1), message("two", 2, "assistant"), message("three", 5, "user", editTurn("one", "new words"))];
  expect(drawn(edited, [item("a", 3)])).toEqual(["on Studio Mac (user)", "said a", "new words"]);
  expect(drawn([], [item("a", 3)])).toEqual(["on Studio Mac (user)", "said a"]);
});

const options = (key = "k") => ({ message: { kind: "user", body: "hi" }, ...(key ? { idempotencyKey: key } : {}) });
const refusal = (status, type, meta) => Object.assign(new Error(type), { status, body: { error: { type, meta } } });
/** A sender that answers with each of `answers` in turn. */
function sender(...answers) {
  const keys = [];
  const send = sendOnce(async ({ idempotencyKey }) => {
    keys.push(idempotencyKey);
    const answer = answers.shift();
    if (answer instanceof Error) throw answer;
    return answer;
  }, "https://casuro.test/m", 1);
  return { send, keys };
}

test("a send with no answer is made again under the same key", async () => {
  const { send, keys } = sender(new TypeError("Network request failed"), { submissionId: "s1" });
  expect(await send(options())).toEqual({ submissionId: "s1" });
  expect(keys).toEqual(["k", "k"]);
});

test("a repeat Flue already has counts as sent", async () => {
  const { send } = sender(refusal(502, "bad_gateway"), refusal(409, "submission_conflict", { submissionId: "s1" }));
  expect((await send(options())).submissionId).toBe("s1");
});

test("a refusal is not tried again, nor is the other 409 taken for a yes, nor a message with no key", async () => {
  for (const error of [refusal(402, "credits"), refusal(409, "agent_instance_exists", { uid: "u" })]) {
    const { send, keys } = sender(error);
    await expect(send(options())).rejects.toBe(error);
    expect(keys.length).toBe(1);
  }
  const { send, keys } = sender(new TypeError("Network request failed"));
  await expect(send(options(null))).rejects.toThrow();
  expect(keys.length).toBe(1);
});
