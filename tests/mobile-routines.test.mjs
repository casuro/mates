import { expect, test } from "bun:test";
import { describeNext, describeSchedule, routineLine } from "../apps/mobile/src/lib/routine-words.ts";

// When a mate's routine runs, as the phone says it: the words of the web's
// Routines tab (apps/web/src/components/mates/mate-routines.tsx).

const now = new Date(2026, 9, 14, 13, 0);
const at = (d, h, min = 0) => new Date(2026, 9, d, h, min).getTime();
const every = (minutes) => ({ kind: "interval", minutes });
const daily = (hour, minute) => ({ kind: "daily", hour, minute, timezone: "Asia/Kolkata" });

test("an interval reads in hours when it is whole hours, in minutes otherwise", () => {
  expect(describeSchedule(every(60))).toBe("Every hour");
  expect(describeSchedule(every(180))).toBe("Every 3 hours");
  expect(describeSchedule(every(45))).toBe("Every 45 min");
  expect(describeSchedule(every(90))).toBe("Every 90 min");
});

test("a daily routine keeps the hour it was asked for, wherever the phone is", () => {
  expect(describeSchedule(daily(9, 0), "en-US")).toBe("Daily at 9:00 AM");
  expect(describeSchedule(daily(0, 5), "en-US")).toBe("Daily at 12:05 AM");
});

test("the next run is near, today, tomorrow, then a date", () => {
  expect(describeNext(now.getTime() - 5_000, now, "en-US")).toBe("any moment now");
  expect(describeNext(now.getTime() + 59_000, now, "en-US")).toBe("any moment now");
  expect(describeNext(at(14, 13, 12), now, "en-US")).toBe("in 12 min");
  expect(describeNext(at(14, 18), now, "en-US")).toBe("today at 6:00 PM");
  expect(describeNext(at(15, 23, 30), now, "en-US")).toBe("tomorrow at 11:30 PM");
  expect(describeNext(at(16, 9), now, "en-US")).toBe("Fri, Oct 16 at 9:00 AM");
});

test("tomorrow is the next calendar day, over the end of a month too", () => {
  const lateOnThe31st = new Date(2026, 9, 31, 23, 0);
  expect(describeNext(new Date(2026, 10, 1, 9, 0).getTime(), lateOnThe31st, "en-US")).toBe("tomorrow at 9:00 AM");
});

test("a paused routine has no next run", () => {
  const routine = { schedule: every(60), status: "active", nextRunAt: at(14, 13, 30) };
  expect(routineLine(routine, now, "en-US")).toBe("Every hour · next in 30 min");
  expect(routineLine({ ...routine, status: "paused" }, now, "en-US")).toBe("Paused");
});
