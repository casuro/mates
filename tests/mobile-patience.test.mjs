import { expect, test } from "bun:test";
import { NO_WAIT, outOfReach, PATIENCE, secondLater } from "../apps/mobile/src/lib/patience.ts";

// How long the iPhone app shows a spinner before it says that a place cannot be reached.

/** The wait after so many seconds more, with Convex heard from or not. */
const after = (seconds, heard, wait = NO_WAIT) => {
  for (let i = 0; i < seconds; i++) wait = secondLater(wait, heard);
  return wait;
};

test("a place that never answers is out of reach after the wait, not before, and stays so", () => {
  expect(outOfReach(NO_WAIT)).toBe(false);
  expect(outOfReach(after(PATIENCE - 1, false))).toBe(false);
  expect(outOfReach(after(PATIENCE, false))).toBe(true);
  expect(outOfReach(after(PATIENCE * 10, false))).toBe(true);
});

test("a slow network that got through has the whole wait again for the account", () => {
  const through = secondLater(after(PATIENCE - 1, false), true);
  expect(outOfReach(through)).toBe(false);
  expect(outOfReach(after(PATIENCE - 1, true, through))).toBe(false);
});

test("a place that answers late is waited for again", () => {
  expect(outOfReach(secondLater(after(PATIENCE + 30, false), true))).toBe(false);
});

test("the count starts over once: a place that answers and then says nothing more is out of reach too", () => {
  const through = secondLater(NO_WAIT, true);
  expect(outOfReach(after(PATIENCE, true, through))).toBe(true);
  expect(outOfReach(after(PATIENCE, false, through))).toBe(true);
});
