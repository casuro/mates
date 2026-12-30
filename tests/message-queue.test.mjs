import { afterEach, beforeEach, expect, jest, test } from "bun:test";
import { messageQueue, onItsWay } from "../apps/web/src/lib/mate-chat/message-queue.ts";

// What the owner types while a mate works waits, and goes out one message a
// turn once the mate has finished.

const SETTLE = 15;
beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());
/** The time passes a millisecond at a time, and what each began comes to rest. */
async function wait(ms = SETTLE * 3) {
  for (; ms > 0; ms--) { jest.advanceTimersByTime(1); await new Promise((r) => setImmediate(r)); }
}
const WORKING = { open: true, busy: true, held: false };
const IDLE = { open: true, busy: false, held: false };

function setUp(saved = [], answer = async () => undefined) {
  const sent = [];
  let drawn = saved;
  const queue = messageQueue({
    saved,
    settle: SETTLE,
    changed: (items) => { drawn = items; },
    send: async (item, pushed) => { sent.push([item.text, pushed]); return answer(item); },
  });
  return { queue, sent, texts: () => drawn.map((item) => item.text), id: (text) => drawn.find((item) => item.text === text).id };
}

test("at rest with nothing waiting a message goes straight out", () => {
  const { queue } = setUp();
  queue.turn(IDLE);
  expect(queue.take("hello", [])).toBe(false);
});

test("while the mate works messages wait, then go one a turn, in order", async () => {
  const { queue, sent, texts } = setUp();
  queue.turn(WORKING);
  expect(queue.take("one", [])).toBe(true);
  expect(queue.take("two", [])).toBe(true);
  await wait();
  expect(sent).toEqual([]);
  queue.turn(IDLE);
  await wait(SETTLE + 5);
  queue.turn(WORKING);
  await wait();
  expect(sent).toEqual([["one", false]]);
  expect(texts()).toEqual(["two"]);
  queue.turn(IDLE);
  await wait();
  expect(sent).toEqual([["one", false], ["two", false]]);
  expect(texts()).toEqual([]);
});

test("a moment of looking idle sends nothing", async () => {
  const { queue, sent } = setUp();
  queue.turn(WORKING);
  queue.take("one", []);
  queue.turn(IDLE);
  await wait(SETTLE / 3);
  queue.turn(WORKING);
  await wait();
  expect(sent).toEqual([]);
});

test("a message typed as the mate finishes keeps its place behind the waiting ones", () => {
  const { queue, texts } = setUp();
  queue.turn(WORKING);
  queue.take("one", []);
  queue.turn(IDLE);
  expect(queue.take("two", [])).toBe(true);
  expect(texts()).toEqual(["one", "two"]);
});

test("Send now puts one into the running turn and leaves the rest", async () => {
  const { queue, sent, texts, id } = setUp();
  queue.turn(WORKING);
  queue.take("one", []);
  queue.take("two", []);
  const two = id("two");
  // A double tap sends it once.
  await Promise.all([queue.push(two), queue.push(two)]);
  expect(sent).toEqual([["two", true]]);
  expect(texts()).toEqual(["one"]);
});

test("a removed message is not sent", async () => {
  const { queue, sent, id } = setUp();
  queue.turn(WORKING);
  queue.take("one", []);
  queue.remove(id("one"));
  queue.turn(IDLE);
  await wait();
  expect(sent).toEqual([]);
});

test("after a stopped turn the queue waits, and a new message goes straight out", async () => {
  const { queue, sent, texts } = setUp();
  queue.turn(WORKING);
  queue.take("one", []);
  queue.turn({ ...IDLE, held: true });
  await wait();
  expect(sent).toEqual([]);
  expect(queue.take("something else", [])).toBe(false);
  expect(texts()).toEqual(["one"]);
});

test("a message that did not go takes its place again and is not tried over and over", async () => {
  let up = false;
  const { queue, sent, texts, id } = setUp([], async () => { if (!up) throw new Error("offline"); });
  queue.turn(WORKING);
  queue.take("one", []);
  queue.take("two", []);
  queue.turn(IDLE);
  await wait(SETTLE * 5);
  expect(sent).toEqual([["one", false]]);
  expect(texts()).toEqual(["one", "two"]);
  up = true;
  await queue.push(id("one"));
  expect(texts()).toEqual(["two"]);
  await wait();
  expect(texts()).toEqual([]);
});

test("what was waiting when the app closed goes out once the conversation is read", async () => {
  const { queue, sent } = setUp([{ id: "a", text: "kept", images: [] }]);
  queue.turn({ open: false, busy: false, held: false });
  await wait();
  expect(sent).toEqual([]);
  queue.turn(IDLE);
  await wait();
  expect(sent).toEqual([["kept", false]]);
});

test("once the screen is closed nothing goes out", async () => {
  const { queue, sent } = setUp([{ id: "a", text: "kept", images: [] }]);
  queue.turn(IDLE);
  queue.close();
  await wait();
  expect(sent).toEqual([]);
});

test("a message on its way counts as work, whatever Flue's status says", () => {
  const sent = { id: "local:1", role: "user" };
  expect(onItsWay([sent], [])).toBe(true);
  // It arrived, and its turn says the rest.
  expect(onItsWay([{ ...sent, submissionId: "s1" }], [])).toBe(false);
  // It never got there.
  expect(onItsWay([sent], [{ id: "local:1" }])).toBe(false);
  // The server's own messages need not name a submission.
  expect(onItsWay([{ id: "m1", role: "user" }], [])).toBe(false);
});
