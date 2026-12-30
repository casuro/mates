import { v } from "convex/values";
import { internalAction, internalMutation, type MutationCtx } from "../_generated/server";
import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { flueTarget } from "./routines";
import { parsePrincipal } from "../lib/mateChannels";
import { CARD_SIGNAL, cardWakeSettled } from "./boardWork";
import { recordDenied } from "./channels";
import { markReceived, markUndeliverable } from "./requests";
import { askDelivered, askLeaving, askUndeliverable } from "../microApps/mateAsks";

// The outbox of wakes.
// A wake is a row, written in the same mutation as whatever decided it
// (channelWake.ts scheduleWake), then sent to the mate agent's route on
// Flue by `deliver`. A send that fails is tried again with backoff; after
// the last try the row is dead, which is logged as an ALERT and, for a
// channel wake, recorded as a dispatch.denied event. Flue admits a send
// once per idempotencyKey, so a row sent twice starts one turn.

/** The waits between tries: the first retry after 5 seconds, the last an hour later. */
export const BACKOFF_MS = [5_000, 30_000, 120_000, 600_000, 3_600_000] as const;
/** How long a send holds its row: longer than the fetch's own timeout. */
const LEASE_MS = 90_000;
const FETCH_TIMEOUT_MS = 30_000;
/** A pending row this late is sent again by the sweep (a lost schedule, an action that died). */
const OVERDUE_MS = 60_000;
const SWEEP_BATCH = 100;
/** Delivered and dead rows are kept a week for diagnosis, then removed. */
const RETAIN_MS = 7 * 24 * 60 * 60 * 1000;
const PRUNE_BATCH = 200;

type Delivery = Doc<"mateWakeDeliveries">;
export type Outcome = { kind: "delivered" } | { kind: "retry"; error: string } | { kind: "dead"; error: string };

/**
 * What Flue's answer to a send means. 2xx is delivered, and so is 409: the
 * key was admitted before (a resend whose seed changed since). A request
 * Flue refuses as malformed or unauthorised will not get better by
 * waiting, so it is dead at once; anything else is worth another try.
 */
export function outcomeOf(status: number, text: string): Outcome {
  if ((status >= 200 && status < 300) || status === 409) return { kind: "delivered" };
  const error = `HTTP ${status} ${text.slice(0, 200)}`.trim();
  if (status === 408 || status === 425 || status === 429 || status >= 500) return { kind: "retry", error };
  return { kind: "dead", error };
}

/** When a failed row is next tried, or null when it has had every try. */
export function nextAttempt(attempts: number, now: number): number | null {
  const wait = BACKOFF_MS[attempts - 1];
  return wait === undefined ? null : now + wait;
}

/** Hold a pending row for one send; null when it is settled or another send holds it. */
export const claim = internalMutation({
  args: { deliveryId: v.id("mateWakeDeliveries") },
  handler: async (ctx, { deliveryId }): Promise<Delivery | null> => {
    const row = await ctx.db.get(deliveryId);
    const now = Date.now();
    if (!row || row.status !== "pending") return null;
    if (row.leaseUntil !== undefined && row.leaseUntil > now) return null;
    await ctx.db.patch(deliveryId, { leaseUntil: now + LEASE_MS });
    if (row.appSessionId) await askLeaving(ctx, row.appSessionId, row.signal);
    return row;
  },
});

/** Record a send's outcome: delivered, tried again later, or dead. */
export const settle = internalMutation({
  args: {
    deliveryId: v.id("mateWakeDeliveries"),
    outcome: v.union(v.literal("delivered"), v.literal("retry"), v.literal("dead")),
    error: v.optional(v.string()),
    // What Flue admitted it as, for a message to an app's builder.
    submissionId: v.optional(v.string()),
  },
  handler: async (ctx, { deliveryId, outcome, error, submissionId }): Promise<null> => {
    const row = await ctx.db.get(deliveryId);
    if (!row || row.status !== "pending") return null;
    const now = Date.now();
    if (outcome === "delivered") {
      await ctx.db.patch(deliveryId, { status: "delivered", settledAt: now, leaseUntil: undefined, attempts: row.attempts + 1 });
      // A request's wake in its channel arrived: the request is with its mate.
      const requestId = row.channel ? row.signal.attributes.requestId : undefined;
      if (requestId) await markReceived(ctx, requestId);
      if (row.signal.type === CARD_SIGNAL) await cardWakeSettled(ctx, row.idempotencyKey, true);
      if (row.appSessionId) await askDelivered(ctx, row.appSessionId, row.mateId, submissionId, row.signal);
      return null;
    }
    const attempts = row.attempts + 1;
    const next = outcome === "retry" ? nextAttempt(attempts, now) : null;
    if (next !== null) {
      await ctx.db.patch(deliveryId, { attempts, nextAttemptAt: next, leaseUntil: undefined, lastError: error });
      await ctx.scheduler.runAt(next, internal.mates.wakeOutbox.deliver, { deliveryId });
      return null;
    }
    await ctx.db.patch(deliveryId, { status: "dead", attempts, settledAt: now, leaseUntil: undefined, lastError: error });
    await onDead(ctx, { ...row, attempts, lastError: error });
    return null;
  },
});

/**
 * A wake that will not arrive. Logged as an ALERT for whoever watches the
 * logs; a channel wake also leaves a dispatch.denied event, so the channel's
 * audit shows that the mate was never told.
 */
async function onDead(ctx: MutationCtx, row: Delivery): Promise<void> {
  // eslint-disable-next-line no-console -- the ALERT line the logs are watched for: a wake that will never arrive
  console.error(`ALERT [wakes] ${row.conversationId} ${row.signal.type} could not be delivered after ${row.attempts} tries: ${row.lastError ?? "unknown"}`);
  // A request whose mate cannot be reached has failed, and whoever asked is told.
  const requestId = row.channel ? row.signal.attributes.requestId : undefined;
  if (requestId) await markUndeliverable(ctx, requestId);
  if (row.signal.type === CARD_SIGNAL) await cardWakeSettled(ctx, row.idempotencyKey, false);
  if (row.appSessionId) await askUndeliverable(ctx, row.appSessionId, row.mateId);
  const requester = row.channel ? parsePrincipal(row.channel.requesterId) : null;
  if (!row.channel || !requester) return;
  await recordDenied(ctx, row.organizationId, { id: row.channel.requesterId, kind: requester.kind }, "dispatch.denied", {
    targetId: `casuro:${row.organizationId}:agent:${row.mateId}`,
    reason: "undeliverable",
    hop: row.channel.hop,
    ...(row.channel.budgetEventId ? { budgetEventId: row.channel.budgetEventId } : {}),
  });
}

/** Send one row to Flue, once, and record what happened. */
export const deliver = internalAction({
  args: { deliveryId: v.id("mateWakeDeliveries") },
  handler: async (ctx, { deliveryId }): Promise<void> => {
    const row: Delivery | null = await ctx.runMutation(internal.mates.wakeOutbox.claim, { deliveryId });
    if (!row) return;
    const settle = (outcome: Outcome, submissionId?: string): Promise<null> =>
      ctx.runMutation(internal.mates.wakeOutbox.settle, {
        deliveryId,
        outcome: outcome.kind,
        ...(outcome.kind === "delivered" ? {} : { error: outcome.error }),
        ...(submissionId ? { submissionId } : {}),
      });
    const target = flueTarget();
    if (!target) {
      await settle({ kind: "dead", error: "FLUE_MATE_URL / FLUE_EVAL_URL is not configured" });
      return;
    }
    const { appSessionId } = row;
    const seed: unknown = appSessionId
      ? await ctx.runQuery(internal.microApps.apps.seedForMate, { sessionId: appSessionId, mateId: row.mateId })
      : await ctx.runQuery(internal.mates.routines.seedForRoutine, { mateId: row.mateId });
    if (!seed) {
      await settle({ kind: "dead", error: appSessionId ? "the app is gone, or its owner may no longer manage it" : "the mate, or its owner, is no longer here" });
      return;
    }
    let outcome: Outcome;
    let submissionId: string | undefined;
    const agent = appSessionId ? "micro-app-builder" : "mate";
    try {
      const response = await fetch(`${target.url}/agents/${agent}/${encodeURIComponent(row.conversationId)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(target.token ? { Authorization: `Bearer ${target.token}` } : {}) },
        body: JSON.stringify({
          idempotencyKey: row.signal.idempotencyKey,
          // The builder reads its owner's requests as plain messages.
          ...(appSessionId ? { kind: "user" } : { kind: "signal", type: row.signal.type, attributes: row.signal.attributes }),
          body: row.signal.body,
          initialData: row.channel ? { ...(seed as Record<string, unknown>), channel: row.channel } : seed,
        }),
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
      const answer = response.ok && !appSessionId ? "" : await response.text().catch(() => "");
      outcome = outcomeOf(response.status, response.ok ? "" : answer);
      if (appSessionId && response.ok) submissionId = admittedAs(answer);
    } catch (error) {
      outcome = { kind: "retry", error: error instanceof Error ? error.message : String(error) };
    }
    // eslint-disable-next-line no-console -- each failed send, before its retry
    if (outcome.kind !== "delivered") console.warn(`[wakes] ${row.conversationId} ${row.signal.type}: ${outcome.error}`);
    await settle(outcome, submissionId);
  },
});

function admittedAs(answer: string): string | undefined {
  try {
    const { submissionId } = JSON.parse(answer) as { submissionId?: unknown };
    return typeof submissionId === "string" ? submissionId : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The backstop (a cron, every 5 minutes): a pending row whose time has
 * passed by more than a minute, with no send holding it, is sent again,
 * whatever lost its schedule. Settled rows past a week are removed.
 */
export const sweep = internalMutation({
  args: {},
  handler: async (ctx): Promise<{ resent: number; pruned: number }> => {
    const now = Date.now();
    const overdue = await ctx.db
      .query("mateWakeDeliveries")
      .withIndex("by_status_next", (q) => q.eq("status", "pending").lt("nextAttemptAt", now - OVERDUE_MS))
      .take(SWEEP_BATCH);
    let resent = 0;
    for (const row of overdue) {
      if (row.leaseUntil !== undefined && row.leaseUntil > now) continue;
      await ctx.scheduler.runAfter(0, internal.mates.wakeOutbox.deliver, { deliveryId: row._id });
      resent += 1;
    }
    let pruned = 0;
    for (const status of ["delivered", "dead"] as const) {
      const old = await ctx.db
        .query("mateWakeDeliveries")
        .withIndex("by_status_created", (q) => q.eq("status", status).lt("createdAt", now - RETAIN_MS))
        .take(PRUNE_BATCH);
      for (const row of old) await ctx.db.delete(row._id);
      pruned += old.length;
    }
    // eslint-disable-next-line no-console -- what the sweep had to re-send
    if (resent) console.warn(`[wakes] sweep re-sent ${resent} overdue wake(s)`);
    return { resent, pruned };
  },
});

/** Insert a wake and send it at once (channelWake.ts scheduleWake). A repeat of the key is the same row. */
export async function enqueueWake(
  ctx: MutationCtx,
  wake: Pick<Delivery, "mateId" | "conversationId" | "signal" | "channel" | "appSessionId">,
): Promise<Id<"mateWakeDeliveries"> | null> {
  const key = wake.signal.idempotencyKey;
  const earlier = await ctx.db
    .query("mateWakeDeliveries")
    .withIndex("by_key", (q) => q.eq("idempotencyKey", key))
    .first();
  if (earlier) return earlier._id;
  const mate = await ctx.db.get(wake.mateId);
  if (!mate) return null;
  const now = Date.now();
  const deliveryId = await ctx.db.insert("mateWakeDeliveries", {
    organizationId: mate.organizationId,
    mateId: wake.mateId,
    conversationId: wake.conversationId,
    signal: wake.signal,
    ...(wake.channel ? { channel: wake.channel } : {}),
    ...(wake.appSessionId ? { appSessionId: wake.appSessionId } : {}),
    idempotencyKey: key,
    status: "pending",
    attempts: 0,
    nextAttemptAt: now,
    createdAt: now,
  });
  await ctx.scheduler.runAfter(0, internal.mates.wakeOutbox.deliver, { deliveryId });
  return deliveryId;
}
