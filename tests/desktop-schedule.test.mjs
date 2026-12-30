import { expect, test } from "bun:test";
import { cleanSchedule, nextAfter, say, takeDue } from "../apps/desktop/electron/schedule.cjs";

const at = (...a) => new Date(...a).getTime(); // the computer's own zone, as the app uses it
const THU = at(2026, 11, 24, 10, 0); // Thursday

test("the next time is the first one after now", () => {
  expect(nextAfter({ every: "day", at: "09:00" }, THU)).toBe(at(2026, 11, 25, 9));
  expect(nextAfter({ every: "day", at: "11:00" }, THU)).toBe(at(2026, 11, 24, 11));
  expect(nextAfter({ every: "day", at: "10:00" }, THU)).toBe(at(2026, 11, 25, 10));
  expect(nextAfter({ every: "weekday", at: "09:00" }, at(2026, 11, 25, 12))).toBe(at(2026, 11, 28, 9));
  expect(nextAfter({ every: "thursday", at: "09:00" }, THU)).toBe(at(2026, 11, 31, 9));
  expect(nextAfter({ every: "minutes", minutes: 30 }, THU)).toBe(THU + 1_800_000);
});

test("9:00 stays 9:00 when the clocks change", () => {
  for (const [y, m, d] of [[2026, 2, 7], [2026, 2, 28], [2026, 9, 24], [2026, 9, 31]]) {
    const next = new Date(nextAfter({ every: "day", at: "09:00" }, at(y, m, d, 12)));
    expect([next.getHours(), next.getMinutes()]).toEqual([9, 0]);
  }
});

test("a schedule is checked and put in one form", () => {
  expect(cleanSchedule({ every: "Monday", at: "9:05" })).toEqual({ every: "monday", at: "09:05" });
  expect(cleanSchedule({ every: "minutes", minutes: "60", at: "x" })).toEqual({ every: "minutes", minutes: 60 });
  for (const bad of [{ every: "minutes", minutes: 5 }, { every: "minutes" }, { every: "day", at: "25:00" }, { every: "day" }, { every: "month", at: "09:00" }, null]) expect(() => cleanSchedule(bad)).toThrow();
});

test("says it as a person would", () => {
  expect(say({ every: "weekday", at: "09:00" })).toBe("Weekdays at 09:00");
  expect(say({ every: "friday", at: "15:00" })).toBe("Every Friday at 15:00");
  expect(say({ every: "friday", at: "15:00" }, "en-US").replace(/\s/g, " ")).toBe("Every Friday at 3:00 PM");
  expect(say({ every: "day", at: "15:00" }, "en-GB")).toBe("Every day at 15:00");
  expect(say({ every: "minutes", minutes: 60 })).toBe("Every hour");
  expect(say({ every: "minutes", minutes: 90 })).toBe("Every 90 minutes");
});

test("one missed for days runs once, a paused one not at all", () => {
  const daily = { id: "a", schedule: { every: "day", at: "09:00" }, nextAt: at(2026, 11, 20, 9) };
  const { due, next } = takeDue([daily, { ...daily, id: "b", paused: true }], THU);
  expect(due.map((r) => r.id)).toEqual(["a"]);
  expect(next[0]).toMatchObject({ lastAt: THU, nextAt: at(2026, 11, 25, 9) });
  expect(takeDue(next, THU).due).toEqual([]);
});

test("in another time zone the time is that of the place", () => {
  const r = { id: "a", schedule: { every: "day", at: "09:00" }, nextAt: at(2026, 11, 25, 15) }; // 9:00 somewhere else
  expect(takeDue([r], THU).next[0].nextAt).toBe(at(2026, 11, 25, 9));
  const kept = { ...r, nextAt: at(2026, 11, 25, 9) };
  expect(takeDue([kept], THU).next[0]).toBe(kept);
});
