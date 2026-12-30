import { expect, test } from "bun:test";
import {
  GREETING_MIN_INTERVAL_MS,
  dayPart,
  fallbackGreeting,
  greetingIsFresh,
  greetingMessages,
  greetingSlot,
  plainDashes,
  readGreeting,
} from "../apps/web/convex/lib/homeGreeting.ts";

// The greeting above the Home prompt: what the model is told, what counts
// as a greeting, and when a kept one is used instead of writing another.

test("the day splits into four parts by the person's own hour", () => {
  expect(dayPart(5)).toBe("morning");
  expect(dayPart(11)).toBe("morning");
  expect(dayPart(12)).toBe("afternoon");
  expect(dayPart(17)).toBe("evening");
  expect(dayPart(22)).toBe("night");
  expect(dayPart(3)).toBe("night");
});

test("a kept greeting serves its part of the day, and a clock that jumps cannot rerun the model at once", () => {
  const slot = greetingSlot("2026-11-17", 19);
  const now = 1_000_000_000;
  expect(greetingIsFresh(null, slot, now)).toBe(false);
  expect(greetingIsFresh({ slot, generatedAt: now - 3 * 60 * 60_000 }, slot, now)).toBe(true);
  // A greeting stands for two hours at the least.
  expect(GREETING_MIN_INTERVAL_MS).toBe(2 * 60 * 60_000);
  // A new part of the day, long enough after the last: write another.
  const morning = greetingSlot("2026-11-18", 8);
  expect(greetingIsFresh({ slot, generatedAt: now - 3 * 60 * 60_000 }, morning, now)).toBe(false);
  // A new slot claimed straight after the last was written: keep the last.
  expect(greetingIsFresh({ slot, generatedAt: now - GREETING_MIN_INTERVAL_MS + 1 }, morning, now)).toBe(true);
  expect(greetingIsFresh({ slot, generatedAt: now - GREETING_MIN_INTERVAL_MS - 1 }, morning, now)).toBe(false);
});

test("the plain greeting names the part of the day, with or without a name", () => {
  expect(fallbackGreeting("Noor", 9)).toBe("Good morning, Noor");
  expect(fallbackGreeting(undefined, 14)).toBe("Good afternoon");
  expect(fallbackGreeting("Noor", 23)).toBe("Still up, Noor");
});

test("the model is given the facts, and only the facts", () => {
  const [system, user] = greetingMessages({
    firstName: "Noor",
    date: "2026-11-17",
    weekday: "Tuesday",
    hour: 19,
    mates: [{ name: "Chief of Staff", usedToday: true }, { name: "E2E Browser", usedToday: false }],
    pendingApprovals: 2,
    routinesToday: ["Morning brief"],
  });
  expect(system.role).toBe("system");
  expect(user.content).toContain("First name: Noor");
  expect(user.content).toContain("Tuesday 2026-11-17, 19:00 (evening)");
  expect(user.content).toContain("Chief of Staff (used today), E2E Browser");
  expect(user.content).toContain("Approvals waiting on them: 2");
  expect(user.content).toContain("Routines still to run today: Morning brief");
});

test("a reply is a greeting only when it is one short line", () => {
  expect(readGreeting('"Evening, Noor. Two approvals are waiting."')).toBe("Evening, Noor. Two approvals are waiting");
  expect(readGreeting("  Good evening, Noor  ")).toBe("Good evening, Noor");
  // A long dash becomes a plain one.
  expect(readGreeting("Tuesday noon, Noor \u2014 your mates are with you")).toBe("Tuesday noon, Noor - your mates are with you");
  expect(plainDashes("Noor\u2014hello")).toBe("Noor - hello");
  expect(readGreeting("")).toBeNull();
  expect(readGreeting("Good evening, Noor\nHere is your day")).toBeNull();
  expect(readGreeting("x".repeat(200))).toBeNull();
});
