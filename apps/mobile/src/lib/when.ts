// When something happened, said the way a messaging app says it: the time
// today, "Yesterday", then the date. Pure, so tests/mobile-when.test.mjs
// can check it; `now` and the locale are passed in for that.

const DAY_MS = 24 * 60 * 60 * 1000;

function startOfDay(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

/** Whole days between two moments' calendar days: 0 today, 1 yesterday. */
function daysAgo(at: Date, now: Date): number {
  return Math.round((startOfDay(now) - startOfDay(at)) / DAY_MS);
}

function time(at: Date, locale?: string): string {
  return at.toLocaleTimeString(locale, { hour: "numeric", minute: "2-digit" });
}

function day(at: Date, now: Date, locale?: string): string {
  return at.toLocaleDateString(locale, {
    month: "short",
    day: "numeric",
    ...(at.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
  });
}

/** For a row in a list: "4:50 PM", "Yesterday", "Oct 12", "Oct 12, 2025". */
export function listWhen(ms: number, now = new Date(), locale?: string): string {
  const at = new Date(ms);
  const ago = daysAgo(at, now);
  if (ago <= 0) return time(at, locale);
  if (ago === 1) return "Yesterday";
  return day(at, now, locale);
}

/** For a divider in a thread: "Today 4:50 PM", "Yesterday 4:50 PM", "Oct 12, 4:50 PM". */
export function threadWhen(ms: number, now = new Date(), locale?: string): string {
  const at = new Date(ms);
  const ago = daysAgo(at, now);
  if (ago <= 0) return `Today ${time(at, locale)}`;
  if (ago === 1) return `Yesterday ${time(at, locale)}`;
  return `${day(at, now, locale)}, ${time(at, locale)}`;
}
