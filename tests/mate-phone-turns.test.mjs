// When the voice on a call takes its turn (apps/agents/phone/src/turns.ts).
import { afterEach, beforeEach, expect, jest, test } from "bun:test";
import { CallerTurn, hasWords, pauseAfter, saysGoodbye } from "../apps/agents/phone/src/turns.ts";

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

function line() {
  let replies = 0;
  const turn = new CallerTurn(() => replies++);
  /** The caller says something; its transcript lands 300 ms after they stop. */
  const say = (text) => {
    turn.speaking(true);
    jest.advanceTimersByTime(1_000);
    turn.speaking(false);
    jest.advanceTimersByTime(300);
    turn.heard(text);
  };
  return { turn, say, replies: () => replies };
}

test("a request said in pieces gets one reply", () => {
  const { say, replies } = line();
  say("Like...");
  jest.advanceTimersByTime(1_500);
  say("How far away is");
  jest.advanceTimersByTime(1_500);
  say("The location.");
  expect(replies()).toBe(0);
  jest.advanceTimersByTime(800);
  expect(replies()).toBe(1);
  jest.advanceTimersByTime(10_000);
  expect(replies()).toBe(1);
});

test("a finished question is answered soon, a hanging one waited for", () => {
  expect(pauseAfter("Can you see my calendar?")).toBeLessThan(1_000);
  expect(pauseAfter("Torrent from")).toBeGreaterThan(1_500);
  expect(pauseAfter("Yeah, how far away is...")).toBeGreaterThan(1_500);
  expect(pauseAfter("How far away is.")).toBeGreaterThan(1_500);
  expect(pauseAfter("Can you tell me what is?")).toBeGreaterThan(1_500);
});

test("a noise is never answered, and does not lose the words before it", () => {
  const { turn, say, replies } = line();
  say("");
  say(" . ");
  jest.advanceTimersByTime(5_000);
  expect(replies()).toBe(0);
  say("What is on today?");
  turn.speaking(true);
  jest.advanceTimersByTime(5_000);
  expect(replies()).toBe(0);
  turn.speaking(false);
  jest.advanceTimersByTime(1_000);
  expect(replies()).toBe(1);
  expect(hasWords("...")).toBe(false);
});

test("nothing is answered once the call is over", () => {
  const { turn, say, replies } = line();
  say("Goodbye.");
  turn.end();
  say("Bye.");
  jest.advanceTimersByTime(5_000);
  expect(replies()).toBe(0);
});

test("only a clear goodbye ends a call", () => {
  for (const said of ["Goodbye.", "Okay, bye", "Great, thank you. That is all.", "No, that's it.", "No.", "Thanks!", "I’m good", "Talk to you later", "I have to go"]) expect([said, saysGoodbye(said)]).toEqual([said, true]);
  for (const said of ["I'm going to see you.", "Yes, the rest", "Thank you for that, now check my calendar", "What do I have at six?", ""]) expect([said, saysGoodbye(said)]).toEqual([said, false]);
});
