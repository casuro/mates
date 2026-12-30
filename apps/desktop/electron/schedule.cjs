// When a routine is due. Times are the computer's own clock and time zone, so "9:00" stays 9:00
// through a change of clocks.

const DAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

/** A schedule as it is kept: { every: "minutes", minutes } or { every: "day" | "weekday" | a day's name, at: "HH:MM" }. */
function cleanSchedule(s) {
  const every = String(s?.every || "").toLowerCase();
  if (every === "minutes") {
    const minutes = Math.round(Number(s.minutes));
    if (!(minutes >= 15 && minutes <= 1440)) throw new Error("Choose between 15 and 1440 minutes.");
    return { every, minutes };
  }
  if (!["day", "weekday", ...DAYS].includes(every)) throw new Error("Choose every day, every weekday, a day of the week, or a number of minutes.");
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(s.at || ""));
  if (!m || +m[1] > 23 || +m[2] > 59) throw new Error("Give the time as HH:MM, for example 09:00.");
  return { every, at: `${m[1].padStart(2, "0")}:${m[2]}` };
}

/** The first time after `from` (ms) that the schedule falls due. */
function nextAfter(s, from) {
  if (s.every === "minutes") return from + s.minutes * 60_000;
  const [h, min] = s.at.split(":").map(Number), base = new Date(from);
  for (let d = 0; d <= 8; d++) {
    const t = new Date(base.getFullYear(), base.getMonth(), base.getDate() + d, h, min);
    const day = t.getDay();
    if (t.getTime() <= from) continue;
    if (s.every === "day" || (s.every === "weekday" && day > 0 && day < 6) || DAYS[day] === s.every) return t.getTime();
  }
  throw new Error("That schedule never falls due.");
}

/** 24 hour clock for a mate; in the person's own way of writing the time when their locale is given. */
const clock = (at, locale) => { if (!locale) return at; const [h, m] = at.split(":"); return new Date(2000, 0, 1, h, m).toLocaleTimeString(locale, { hour: "numeric", minute: "2-digit" }); };

function say(s, locale) {
  if (s.every === "minutes") return s.minutes % 60 === 0 ? (s.minutes === 60 ? "Every hour" : `Every ${s.minutes / 60} hours`) : `Every ${s.minutes} minutes`;
  const day = s.every === "day" ? "Every day" : s.every === "weekday" ? "Weekdays" : `Every ${s.every[0].toUpperCase()}${s.every.slice(1)}`;
  return `${day} at ${clock(s.at, locale)}`;
}

/**
 * The routines due now, and the list with each one moved to its next time. One missed while the
 * computer slept or the app was closed runs once on return, however many times it was missed.
 */
function takeDue(list, now) {
  const due = [];
  const next = list.map((r) => {
    if (r.paused) return r;
    if (r.nextAt > now) {
      // The computer may have moved to another time zone since: "9:00" is 9:00 where it is now.
      const nextAt = r.schedule.every === "minutes" ? r.nextAt : nextAfter(r.schedule, now);
      return nextAt === r.nextAt ? r : { ...r, nextAt };
    }
    due.push(r);
    return { ...r, lastAt: now, nextAt: nextAfter(r.schedule, now) };
  });
  return { due, next };
}

module.exports = { cleanSchedule, nextAfter, say, takeDue };
