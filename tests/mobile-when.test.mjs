import { expect, test } from "bun:test";
import { listWhen, threadWhen } from "../apps/mobile/src/lib/when.ts";

// When something happened, as the phone says it: the time today,
// "Yesterday", then the date, with the year once it is not this one.

const now = new Date(2026, 10, 16, 20, 30);
const at = (y, m, d, h = 9, min = 5) => new Date(y, m, d, h, min).getTime();

test("a list row shows the time today, Yesterday, then the date", () => {
  expect(listWhen(at(2026, 10, 16, 16, 50), now, "en-US")).toBe("4:50 PM");
  expect(listWhen(at(2026, 10, 15, 23, 59), now, "en-US")).toBe("Yesterday");
  expect(listWhen(at(2026, 9, 12), now, "en-US")).toBe("Oct 12");
  expect(listWhen(at(2025, 9, 12), now, "en-US")).toBe("Oct 12, 2025");
});

test("yesterday is the calendar day before, not the last 24 hours", () => {
  const justAfterMidnight = new Date(2026, 10, 16, 0, 10);
  expect(listWhen(at(2026, 10, 15, 23, 50), justAfterMidnight, "en-US")).toBe("Yesterday");
  expect(listWhen(at(2026, 10, 16, 0, 5), justAfterMidnight, "en-US")).toBe("12:05 AM");
});

test("a thread divider always carries the time", () => {
  expect(threadWhen(at(2026, 10, 16, 16, 50), now, "en-US")).toBe("Today 4:50 PM");
  expect(threadWhen(at(2026, 10, 15, 8, 0), now, "en-US")).toBe("Yesterday 8:00 AM");
  expect(threadWhen(at(2026, 9, 3, 12, 15), now, "en-US")).toBe("Oct 3, 12:15 PM");
});
