// What calendar.day hands back at each level,
// worked out from Google Calendar's responses. Pure, with no server
// imports and no network: mates/channelData.ts fetches, this shapes, and
// the tests run it on canned responses.
//
// Nothing here passes a description, a link, a conference or an
// attachment on, at any level: v1 shares times, titles, and at `full` the
// attendees and the location, and no more.

import type { Audience } from "./mateChannels";

/** The levels that return data. `none` and `ask_owner` never reach a shaper. */
export type DataLevel = "free_busy" | "summary" | "full";

export type BusyInterval = { start: string; end: string };

export type CalendarEvent = {
  /** RFC 3339 with the day's offset, or a bare date for an all-day event. */
  start: string;
  end: string;
  title: string;
  /** `full` only. */
  attendees?: string[];
  /** `full` only. */
  location?: string;
};

// --- Google's responses, as much of them as is read ---

export type GoogleFreeBusy = {
  calendars?: Record<string, { busy?: { start?: string; end?: string }[]; errors?: { reason?: string }[] }>;
};

type GoogleTime = { dateTime?: string; date?: string };

export type GoogleEvent = {
  status?: string;
  summary?: string;
  start?: GoogleTime;
  end?: GoogleTime;
  location?: string;
  visibility?: string;
  attendees?: { email?: string; displayName?: string; self?: boolean; responseStatus?: string }[];
};

export type GoogleEvents = { items?: GoogleEvent[]; nextPageToken?: string };

// --- Days and zones ---

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Whether a string is a real calendar date, YYYY-MM-DD. */
export function isDay(date: string): boolean {
  const match = DAY.exec(date);
  if (!match) return false;
  const [y, m, d] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const at = new Date(Date.UTC(y, m - 1, d));
  return at.getUTCFullYear() === y && at.getUTCMonth() === m - 1 && at.getUTCDate() === d;
}

/** Whether a string is an IANA time zone this runtime knows. */
export function isTimeZone(timeZone: string): boolean {
  if (!timeZone) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone });
    return true;
  } catch {
    return false;
  }
}

/** The wall-clock parts of an instant in a zone. */
function wallClock(ms: number, timeZone: string): { y: number; m: number; d: number; h: number; min: number; s: number } {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(new Date(ms));
  const part = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  return { y: part("year"), m: part("month"), d: part("day"), h: part("hour"), min: part("minute"), s: part("second") };
}

/** How far a zone's wall clock is ahead of UTC at an instant, in ms. */
export function zoneOffsetMs(ms: number, timeZone: string): number {
  const w = wallClock(ms, timeZone);
  const asUtc = Date.UTC(w.y, w.m - 1, w.d, w.h, w.min, w.s);
  return asUtc - Math.floor(ms / 1000) * 1000;
}

/** The instant a zone's clock reads midnight at the start of a date. */
function midnight(y: number, m: number, d: number, timeZone: string): number {
  const guess = Date.UTC(y, m - 1, d);
  // Twice: the offset at the guess can differ from the offset at the answer
  // when a clock change falls between them.
  const first = guess - zoneOffsetMs(guess, timeZone);
  return guess - zoneOffsetMs(first, timeZone);
}

/**
 * A date's bounds in a zone: from its midnight to the next one, so a day
 * with a clock change is 23 or 25 hours. `date` must pass isDay.
 */
export function dayBounds(date: string, timeZone: string): { startMs: number; endMs: number } {
  const [y, m, d] = date.split("-").map(Number);
  const next = new Date(Date.UTC(y, m - 1, d + 1));
  return {
    startMs: midnight(y, m, d, timeZone),
    endMs: midnight(next.getUTCFullYear(), next.getUTCMonth() + 1, next.getUTCDate(), timeZone),
  };
}

const pad = (n: number, width = 2) => String(Math.abs(n)).padStart(width, "0");

/** An instant as RFC 3339 on the zone's clock: `2026-10-28T09:00:00-06:00`. */
export function formatInZone(ms: number, timeZone: string): string {
  const w = wallClock(ms, timeZone);
  const offsetMin = Math.round(zoneOffsetMs(ms, timeZone) / 60_000);
  const sign = offsetMin < 0 ? "-" : "+";
  const offset = `${sign}${pad(Math.floor(Math.abs(offsetMin) / 60))}:${pad(Math.abs(offsetMin) % 60)}`;
  return `${pad(w.y, 4)}-${pad(w.m)}-${pad(w.d)}T${pad(w.h)}:${pad(w.min)}:${pad(w.s)}${offset}`;
}

// --- Shaping ---

/**
 * Intervals sorted and merged where they overlap or touch, each clipped to
 * the window; empty and unreadable ones dropped.
 */
export function mergeIntervals(
  intervals: readonly { startMs: number; endMs: number }[],
  window: { startMs: number; endMs: number },
): { startMs: number; endMs: number }[] {
  const clipped = intervals
    .map((i) => ({ startMs: Math.max(i.startMs, window.startMs), endMs: Math.min(i.endMs, window.endMs) }))
    .filter((i) => Number.isFinite(i.startMs) && Number.isFinite(i.endMs) && i.endMs > i.startMs)
    .sort((a, b) => a.startMs - b.startMs);
  const merged: { startMs: number; endMs: number }[] = [];
  for (const interval of clipped) {
    const last = merged[merged.length - 1];
    if (last && interval.startMs <= last.endMs) last.endMs = Math.max(last.endMs, interval.endMs);
    else merged.push({ ...interval });
  }
  return merged;
}

/** A freeBusy response for the primary calendar refused it, as Google says when it does. */
export function freeBusyError(response: GoogleFreeBusy, calendarId = "primary"): string | null {
  const errors = response.calendars?.[calendarId]?.errors;
  return errors?.length ? errors.map((e) => e.reason ?? "unknown").join(", ") : null;
}

/** `free_busy`: when the owner is busy that day, merged, and nothing else. */
export function busyFromFreeBusy(
  response: GoogleFreeBusy,
  window: { startMs: number; endMs: number },
  timeZone: string,
  calendarId = "primary",
): BusyInterval[] {
  const busy = response.calendars?.[calendarId]?.busy ?? [];
  const intervals = busy.map((b) => ({ startMs: Date.parse(b.start ?? ""), endMs: Date.parse(b.end ?? "") }));
  return mergeIntervals(intervals, window).map((i) => ({ start: formatInZone(i.startMs, timeZone), end: formatInZone(i.endMs, timeZone) }));
}

function timeOf(time: GoogleTime | undefined, timeZone: string): { text: string; sortMs: number } | null {
  if (time?.dateTime) {
    const ms = Date.parse(time.dateTime);
    return Number.isFinite(ms) ? { text: formatInZone(ms, timeZone), sortMs: ms } : null;
  }
  if (time?.date && isDay(time.date)) return { text: time.date, sortMs: dayBounds(time.date, timeZone).startMs };
  return null;
}

/** Whether the owner declined an event: it is on their calendar, but they are not going. */
function declined(event: GoogleEvent): boolean {
  return event.attendees?.some((a) => a.self && a.responseStatus === "declined") ?? false;
}

function attendeeText(attendee: { email?: string; displayName?: string }): string | null {
  const name = attendee.displayName?.trim();
  const email = attendee.email?.trim();
  if (name && email) return `${name} <${email}>`;
  return name || email || null;
}

/**
 * `summary` and `full`: the day's events in start order, cancelled and
 * declined ones left out. `summary` is title and times; `full` adds the
 * attendees and the location. An event the owner marked private or
 * confidential reads as "Private event" with times only to anyone but the
 * owner, whatever the level: Google hides it from people the calendar is
 * shared with, and so does the mate.
 */
export function eventsAtLevel(
  pages: readonly GoogleEvents[],
  level: "summary" | "full",
  options: { timeZone: string; audience: Audience },
): CalendarEvent[] {
  const shaped: { sortMs: number; event: CalendarEvent }[] = [];
  for (const page of pages) {
    for (const event of page.items ?? []) {
      if (event.status === "cancelled" || declined(event)) continue;
      const start = timeOf(event.start, options.timeZone);
      const end = timeOf(event.end, options.timeZone);
      if (!start || !end) continue;
      const hidden = options.audience !== "owner" && (event.visibility === "private" || event.visibility === "confidential");
      const out: CalendarEvent = {
        start: start.text,
        end: end.text,
        title: hidden ? "Private event" : event.summary?.trim() || "(no title)",
      };
      if (level === "full" && !hidden) {
        const attendees = (event.attendees ?? []).map(attendeeText).filter((a): a is string => a !== null);
        if (attendees.length) out.attendees = attendees;
        const location = event.location?.trim();
        if (location) out.location = location;
      }
      shaped.push({ sortMs: start.sortMs, event: out });
    }
  }
  return shaped.sort((a, b) => a.sortMs - b.sortMs).map((s) => s.event);
}
