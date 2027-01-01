import type { Doc } from "./convex";

// When a mate's routine runs, in the words of the web's Routines tab
// (apps/web/src/components/mates/mate-routines.tsx). Pure, so
// tests/mobile-routines.test.mjs can check it; `now` and the locale are
// passed in for that.

type Routine = Pick<Doc<"mateRoutines">, "schedule" | "status" | "nextRunAt">;

const MINUTE = 60_000;
const CLOCK = { hour: "numeric", minute: "2-digit" } as const;

/** "Every hour", "Every 3 hours", "Every 45 min", "Daily at 9:00 AM". */
export function describeSchedule(schedule: Routine["schedule"], locale?: string): string {
  if (schedule.kind === "interval") {
    if (schedule.minutes % 60 !== 0) return `Every ${schedule.minutes} min`;
    const hours = schedule.minutes / 60;
    return hours === 1 ? "Every hour" : `Every ${hours} hours`;
  }
  const at = new Date(Date.UTC(2000, 0, 1, schedule.hour, schedule.minute));
  return `Daily at ${at.toLocaleTimeString(locale, { ...CLOCK, timeZone: "UTC" })}`;
}

/** "any moment now", "in 12 min", "today at 6:00 PM", "tomorrow at 9:00 AM", "Fri, Oct 16 at 9:00 AM". */
export function describeNext(ms: number, now = new Date(), locale?: string): string {
  const wait = ms - now.getTime();
  if (wait < MINUTE) return "any moment now";
  if (wait < 60 * MINUTE) return `in ${Math.round(wait / MINUTE)} min`;
  const at = new Date(ms);
  const time = at.toLocaleTimeString(locale, CLOCK);
  if (at.toDateString() === now.toDateString()) return `today at ${time}`;
  const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  if (at.toDateString() === tomorrow.toDateString()) return `tomorrow at ${time}`;
  return `${at.toLocaleDateString(locale, { weekday: "short", month: "short", day: "numeric" })} at ${time}`;
}

/** The line under a routine's title. */
export function routineLine(routine: Routine, now = new Date(), locale?: string): string {
  if (routine.status === "paused") return "Paused";
  return `${describeSchedule(routine.schedule, locale)} · next ${describeNext(routine.nextRunAt, now, locale)}`;
}
