import { cronJobs } from "convex/server";
import { internal } from "./_generated/api";
import { registerEditionCrons } from "./editionCrons";

const crons = cronJobs();

// Spent and expired sign-in handoffs for Apps are kept a day, then removed,
// so the table holds only codes that could still be in use.
crons.daily(
  "sweep-app-handoffs",
  { hourUTC: 4, minuteUTC: 40 },
  internal.microApps.access.sweepHandoffs,
  {}
);

// Deleted apps whose teardown is due (microApps/provision.ts): the pass that
// confirms everything is gone, a step that failed, and apps deleted before
// completion was recorded, a few at a time.
crons.interval("sweep-app-teardowns", { minutes: 5 }, internal.microApps.provision.sweepTeardowns, {});

// The backstop for mate wakes (mates/wakeOutbox.ts): an overdue wake is
// sent again, and settled ones older than a week are removed.
crons.interval("sweep-mate-wakes", { minutes: 5 }, internal.mates.wakeOutbox.sweep, {});
// The backstop for request timers (mates/requests.ts): an open request
// past its due time whose timer was lost is timed out.
crons.interval("sweep-mate-requests", { minutes: 5 }, internal.mates.requests.sweep, {});
// The morning digest of channel notices (mates/feed.ts): each hour, the
// people whose local time is the digest's hour get what waited.
crons.hourly("mate-notice-digests", { minuteUTC: 0 }, internal.mates.feed.digests, {});

crons.interval(
  "reconcile-stale-ai-cost-events",
  { minutes: 15 },
  internal.lib.ai.costLedger.reconcileStale,
  {},
);

// Pictures a model drew that no mate's reply claimed leave file storage
// (mates/images.ts).
crons.hourly("sweep-staged-mate-images", { minuteUTC: 25 }, internal.mates.images.sweepStaged);

// Avatars made and then left, which no mate wears (mates/avatarCleanup.ts).
crons.hourly("sweep-unused-mate-avatars", { minuteUTC: 35 }, internal.mates.avatarCleanup.sweep, {});

// Steps on a person's Mac that nobody read the end of (mates/macCalls.ts).
crons.interval("sweep-mate-mac-calls", { minutes: 10 }, internal.mates.macCalls.sweep, {});

// Mate routines: deliver every due scheduled instruction to its mate
// (mates/routines.ts). A minute is the finest schedule the UI offers.
crons.interval("mate-routines", { minutes: 1 }, internal.mates.routines.tick);

// The paused computers are kept from being deleted by their provider
// (mates/machines.ts).
crons.daily("renew-machines", { hourUTC: 5, minuteUTC: 10 }, internal.mates.machines.renew, {});

// The registry itself: prices and context windows move more often than
// scores do, and a model list a week stale is a model nobody can select.
crons.daily(
  "ai-model-registry",
  { hourUTC: 4, minuteUTC: 30 },
  internal.ai.models.sync,
);

// Scores and prices both move as providers ship; the router is only as
// good as how fresh they are, and weekly is well inside how fast the
// leaderboard actually changes.
crons.weekly(
  "model-benchmarks",
  { dayOfWeek: "monday", hourUTC: 4, minuteUTC: 0 },
  internal.ai.benchmarks.sync,
);

// What this edition runs besides (editionCrons.ts).
registerEditionCrons(crons);

export default crons;
