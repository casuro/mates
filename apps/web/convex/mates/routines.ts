import { completeMission } from "../missions/award";
import { ConvexError, v, type Infer } from "convex/values";
import {
  internalAction,
  internalMutation,
  internalQuery,
  mutation,
  query,
} from "../_generated/server";
import { walletStanding } from "../billing/credits";
import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { savedModel } from "../lib/ai/modelAccess";
import { requireServerSecret } from "../lib/serverSecret";
import { DEFAULT_APPROVAL } from "./defaults";
import { WEEK, mateSchedule, type DaysOn } from "./schedule";
import { isLocked, requireAllowed } from "./locked";
import { isActiveMember, ownedMate } from "./index";

// Routines: scheduled instructions for a mate (schema: mateRoutines). The mate
// creates them from chat with its schedule_routine tool; the owner pauses,
// resumes, or deletes them from the mate page; a minute cron (crons.ts)
// fires the due ones by delivering a `routine.due` signal to the mate's Flue
// conversation, which the agent works through and reports on in chat.

const schedule = mateSchedule;
export type Schedule = Infer<typeof mateSchedule>;

const MIN_INTERVAL_MINUTES = 5;
const MAX_DISPATCH_ATTEMPTS = 3;
const RETRY_DELAY_MS = 3 * 60_000;

function validateSchedule(s: Schedule): void {
  if (s.kind === "interval") {
    if (!Number.isFinite(s.minutes) || s.minutes < MIN_INTERVAL_MINUTES) {
      throw new ConvexError(`Intervals must be at least ${MIN_INTERVAL_MINUTES} minutes`);
    }
    return;
  }
  if (!Number.isInteger(s.hour) || s.hour < 0 || s.hour > 23) throw new ConvexError("Bad hour");
  if (!Number.isInteger(s.minute) || s.minute < 0 || s.minute > 59) throw new ConvexError("Bad minute");
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: s.timezone });
  } catch {
    throw new ConvexError(`Unknown time zone: ${s.timezone}`);
  }
}

// --- time zone arithmetic -------------------------------------------------

function localParts(instant: number, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(new Date(instant));
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  return {
    year: get("year"),
    month: get("month"),
    day: get("day"),
    hour: get("hour"),
    minute: get("minute"),
    second: get("second"),
  };
}

// The zone's UTC offset (ms) in force at `instant`.
function offsetAt(instant: number, timeZone: string): number {
  const l = localParts(instant, timeZone);
  return Date.UTC(l.year, l.month - 1, l.day, l.hour, l.minute, l.second) - Math.floor(instant / 1000) * 1000;
}

// The instant at which the zone's wall clock reads y-m-d h:mi.
function wallToInstant(
  wall: { year: number; month: number; day: number; hour: number; minute: number },
  timeZone: string
): number {
  const asUtc = Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute);
  let instant = asUtc - offsetAt(asUtc, timeZone);
  instant = asUtc - offsetAt(instant, timeZone);
  return instant;
}

/** Whether a daily schedule runs on this day of the week, Sunday being 0. */
const isOn = (on: DaysOn | undefined, day: number) => on === undefined || (on === "weekday" ? day >= 1 && day <= 5 : WEEK.indexOf(on) === day);

/** The first firing strictly after `from`. */
export function nextRunAfter(s: Schedule, from: number): number {
  if (s.kind === "interval") return from + s.minutes * 60_000;
  const today = localParts(from, s.timezone);
  for (let dayOffset = 0; dayOffset <= 8; dayOffset++) {
    // Date.UTC normalizes day overflow (Jan 32 -> Feb 1).
    const d = new Date(Date.UTC(today.year, today.month - 1, today.day + dayOffset));
    if (!isOn(s.on, d.getUTCDay())) continue;
    const instant = wallToInstant(
      {
        year: d.getUTCFullYear(),
        month: d.getUTCMonth() + 1,
        day: d.getUTCDate(),
        hour: s.hour,
        minute: s.minute,
      },
      s.timezone
    );
    if (instant > from) return instant;
  }
  // Unreachable: within nine days there is always a next wall-clock time.
  return from + 24 * 60 * 60_000;
}

// --- owner-facing -----------------------------------------------------------

export const list = query({
  args: { mateId: v.id("mates") },
  handler: async (ctx, { mateId }) => {
    const owned = await ownedMate(ctx, mateId);
    if (!owned) return [];
    const routines = await ctx.db
      .query("mateRoutines")
      .withIndex("by_mate", (q) => q.eq("mateId", mateId))
      .collect();
    return routines.sort((a, b) => a._creationTime - b._creationTime);
  },
});

export const setStatus = mutation({
  args: { routineId: v.id("mateRoutines"), status: v.union(v.literal("active"), v.literal("paused")) },
  handler: async (ctx, { routineId, status }) => {
    const routine = await ctx.db.get(routineId);
    if (!routine) throw new ConvexError("Routine not found");
    const owned = await ownedMate(ctx, routine.mateId);
    if (!owned) throw new ConvexError("Not authorized");
    if (status === "active") requireAllowed(owned.mate);
    await ctx.db.patch(routineId, {
      status,
      // Resuming schedules from now rather than firing a backlog.
      ...(status === "active" ? { nextRunAt: nextRunAfter(routine.schedule, Date.now()), pending: undefined, lastError: undefined } : {}),
    });
  },
});

export const remove = mutation({
  args: { routineId: v.id("mateRoutines") },
  handler: async (ctx, { routineId }) => {
    const routine = await ctx.db.get(routineId);
    if (!routine) return;
    const owned = await ownedMate(ctx, routine.mateId);
    if (!owned) throw new ConvexError("Not authorized");
    await ctx.db.delete(routineId);
  },
});

// --- the agent's glue ---------------------------------------------------------

export const createForAgent = mutation({
  args: {
    mateId: v.id("mates"),
    secret: v.string(),
    title: v.string(),
    prompt: v.string(),
    schedule,
  },
  handler: async (ctx, { mateId, secret, title, prompt, schedule }) => {
    requireServerSecret(secret);
    const mate = await ctx.db.get(mateId);
    if (!mate) throw new ConvexError("Mate not found");
    if (!(await isActiveMember(ctx, mate.organizationId, mate.ownerId))) throw new ConvexError("This mate's owner is no longer in the organization");
    requireAllowed(mate);
    validateSchedule(schedule);
    if (!title.trim() || !prompt.trim()) throw new ConvexError("A routine needs a title and a prompt");
    const now = Date.now();
    const routineId = await ctx.db.insert("mateRoutines", {
      mateId,
      organizationId: mate.organizationId,
      title: title.trim(),
      prompt: prompt.trim(),
      schedule,
      status: "active",
      nextRunAt: nextRunAfter(schedule, now),
    });
    // Told as it is set up: its first run may be a week away (missions/award.ts).
    await completeMission(ctx, { userId: mate.ownerId, organizationId: mate.organizationId, mission: "routine" });
    return { routineId, nextRunAt: nextRunAfter(schedule, now) };
  },
});

export const listForAgent = query({
  args: { mateId: v.id("mates"), secret: v.string() },
  handler: async (ctx, { mateId, secret }) => {
    requireServerSecret(secret);
    return await ctx.db
      .query("mateRoutines")
      .withIndex("by_mate", (q) => q.eq("mateId", mateId))
      .collect();
  },
});

export const cancelForAgent = mutation({
  args: { mateId: v.id("mates"), secret: v.string(), routineId: v.id("mateRoutines") },
  handler: async (ctx, { mateId, secret, routineId }) => {
    requireServerSecret(secret);
    const routine = await ctx.db.get(routineId);
    if (!routine || routine.mateId !== mateId) throw new ConvexError("Routine not found");
    await ctx.db.delete(routineId);
  },
});

// --- firing ---------------------------------------------------------------------

export const due = internalQuery({
  args: { now: v.number() },
  handler: async (ctx, { now }) => {
    return await ctx.db
      .query("mateRoutines")
      .withIndex("by_status_next", (q) => q.eq("status", "active").lte("nextRunAt", now))
      .take(50);
  },
});

// Lease one occurrence until its HTTP admission succeeds. Failed attempts
// retry the same payload and Flue deduplicates the same occurrence ID.
export const claim = internalMutation({
  args: { routineId: v.id("mateRoutines"), now: v.number() },
  handler: async (ctx, { routineId, now }) => {
    const routine = await ctx.db.get(routineId);
    if (!routine || routine.status !== "active" || routine.nextRunAt > now) return null;
    if ((routine.pending?.attempts ?? 0) >= MAX_DISPATCH_ATTEMPTS) {
      await ctx.db.patch(routineId, {
        pending: undefined,
        nextRunAt: nextRunAfter(routine.schedule, now),
        lastError: routine.lastError ?? "Skipped: delivery attempts exhausted",
      });
      return null;
    }
    const mate = await ctx.db.get(routine.mateId);
    if (!mate) return null;
    // A routine is a metered turn nobody is watching: an organization out
    // of credits skips it and is told on the routine, rather than piling
    // up refused sends. It comes due again on its own schedule.
    const org = await ctx.db.get(mate.organizationId);
    const standing = org ? await walletStanding(ctx, org, mate.ownerId) : null;
    if (standing && !standing.canSpend) {
      await ctx.db.patch(routineId, {
        nextRunAt: nextRunAfter(routine.schedule, now),
        pending: undefined,
        lastError: `Skipped: ${standing.blockedReason ?? "out of credits"}`,
      });
      return null;
    }
    const occurrenceAt = routine.pending?.occurrenceAt ?? routine.nextRunAt;
    const attempts = (routine.pending?.attempts ?? 0) + 1;
    await ctx.db.patch(routineId, {
      lastRunAt: now,
      pending: { ...routine.pending, occurrenceAt, attempts },
      nextRunAt: now + RETRY_DELAY_MS,
    });

    return { routine, mate, occurrenceAt, attempts };
  },
});

export const savePayload = internalMutation({
  args: { routineId: v.id("mateRoutines"), occurrenceAt: v.number(), payload: v.string() },
  handler: async (ctx, { routineId, occurrenceAt, payload }) => {
    const routine = await ctx.db.get(routineId);
    if (routine?.status !== "active" || routine.pending?.occurrenceAt !== occurrenceAt) return null;
    if (routine.pending.payload) return routine.pending.payload;
    await ctx.db.patch(routineId, { pending: { ...routine.pending, payload } });
    return payload;
  },
});

export const dispatched = internalMutation({
  args: { routineId: v.id("mateRoutines"), occurrenceAt: v.number() },
  handler: async (ctx, { routineId, occurrenceAt }) => {
    const routine = await ctx.db.get(routineId);
    if (routine?.status !== "active" || routine.pending?.occurrenceAt !== occurrenceAt) return;
    await ctx.db.patch(routineId, {
      pending: undefined,
      nextRunAt: nextRunAfter(routine.schedule, Date.now()),
      lastError: undefined,
    });
  },
});

export const noteError = internalMutation({
  args: { routineId: v.id("mateRoutines"), occurrenceAt: v.number(), attempts: v.number(), error: v.string() },
  handler: async (ctx, { routineId, occurrenceAt, attempts, error }) => {
    const routine = await ctx.db.get(routineId);
    if (routine?.status !== "active" || routine.pending?.occurrenceAt !== occurrenceAt || routine.pending.attempts !== attempts) return;
    await ctx.db.patch(routineId, {
      lastError: error.slice(0, 300),
      ...(attempts >= MAX_DISPATCH_ATTEMPTS
        ? { pending: undefined, nextRunAt: nextRunAfter(routine.schedule, Date.now()) }
        : { nextRunAt: Date.now() + RETRY_DELAY_MS * 2 ** (attempts - 1) }),
    });
  },
});

// Where the mate agents live. Mates may run on their own Flue deployment
// (FLUE_MATE_URL); otherwise the evaluation one, which hosts every agent.
export function flueTarget(): { url: string; token: string | undefined } | null {
  const url = (process.env.FLUE_MATE_URL ?? process.env.FLUE_EVAL_URL)?.replace(/\/+$/, "");
  if (!url) return null;
  const token = process.env.FLUE_MATE_URL
    ? process.env.FLUE_MATE_TOKEN
    : (process.env.FLUE_EVAL_TOKEN ?? process.env.FLUE_ACCESS_TOKEN);
  return { url, token };
}

export const tick = internalAction({
  args: {},
  handler: async (ctx) => {
    const now = Date.now();
    const routines: Doc<"mateRoutines">[] = await ctx.runQuery(internal.mates.routines.due, { now });
    if (routines.length === 0) return;
    const target = flueTarget();
    for (const candidate of routines) {
      const claimed = await ctx.runMutation(internal.mates.routines.claim, {
        routineId: candidate._id,
        now,
      });
      if (!claimed) continue;
      if (!target) {
        await ctx.runMutation(internal.mates.routines.noteError, {
          routineId: candidate._id,
          occurrenceAt: claimed.occurrenceAt,
          attempts: claimed.attempts,
          error: "FLUE_MATE_URL / FLUE_EVAL_URL is not configured",
        });
        continue;
      }
      try {
        let payload: string | null = claimed.routine.pending?.payload ?? null;
        if (!payload) {
          const seed = await ctx.runQuery(internal.mates.routines.seedForRoutine, {
            mateId: claimed.mate._id,
          });
          if (!seed) continue;
          payload = await ctx.runMutation(internal.mates.routines.savePayload, {
            routineId: candidate._id,
            occurrenceAt: claimed.occurrenceAt,
            payload: JSON.stringify({
              idempotencyKey: `routine:${candidate._id}:${claimed.occurrenceAt}`,
              kind: "signal",
              type: "routine.due",
              attributes: { occurrenceId: `${candidate._id}:${claimed.occurrenceAt}` },
              body: JSON.stringify({
                routineId: claimed.routine._id,
                title: claimed.routine.title,
                prompt: claimed.routine.prompt,
                ...(claimed.routine.fromLink ? { fromLink: true } : {}),
              }),
              initialData: seed,
            }),
          });
        }
        if (!payload) continue;
        const response = await fetch(`${target.url}/agents/mate/${claimed.mate._id}`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...(target.token ? { Authorization: `Bearer ${target.token}` } : {}),
          },
          body: payload,
        });
        if (!response.ok) {
          const text = await response.text().catch(() => "");
          throw new Error(`HTTP ${response.status} ${text.slice(0, 120)}`);
        }
        await ctx.runMutation(internal.mates.routines.dispatched, {
          routineId: candidate._id,
          occurrenceAt: claimed.occurrenceAt,
        });
      } catch (error) {
        await ctx.runMutation(internal.mates.routines.noteError, {
          routineId: candidate._id,
          occurrenceAt: claimed.occurrenceAt,
          attempts: claimed.attempts,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  },
});

// The same seed the proxy sends, for a conversation a routine may create.
// Null, and so nothing is sent, when the mate or its owner's seat is gone.
export const seedForRoutine = internalQuery({
  args: { mateId: v.id("mates") },
  handler: async (ctx, { mateId }) => {
    const mate = await ctx.db.get(mateId);
    if (!mate || !(await isActiveMember(ctx, mate.organizationId, mate.ownerId))) return null;
    const owner = await ctx.db.get(mate.ownerId);
    const workspace = await ctx.db
      .query("mateWorkspaces")
      .withIndex("by_org_user", (q) => q.eq("organizationId", mate.organizationId).eq("userId", mate.ownerId))
      .first();
    const ownerName = [owner?.firstName, owner?.lastName].filter(Boolean).join(" ").trim();
    return {
      mateId: mate._id as Id<"mates">,
      name: mate.name,
      instructions: mate.instructions,
      model: savedModel(mate.model),
      thinkingLevel: mate.thinkingLevel ?? "low",
      approval: mate.approval ?? DEFAULT_APPROVAL,
      timezone: mate.timezone ?? "UTC",
      owner: { name: ownerName || owner?.email || "the owner", email: owner?.email ?? "" },
      ...(mate.jobFromLink ? { fromLink: true } : {}),
      ...(isLocked(mate) ? { locked: true, workspace: null } : { workspace: { key: `${mate.organizationId}:${mate.ownerId}`, sandboxId: workspace?.sandboxId ?? null } }),
    };
  },
});
