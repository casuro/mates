import type { MutationCtx } from "../_generated/server";
import type { Doc, Id } from "../_generated/dataModel";
import { enqueueWake } from "../mates/wakeOutbox";

// The line between a mate and an app's builder. The
// owner talks only to their mate. What they want of an app goes from the
// mate to that app's builder as a message (askBuilder), and what comes of
// it comes back to the mate as an `app.update` signal in its own chat
// (tellMate), which the mate puts to its owner in its own words.
//
// Both directions go through the outbox of wakes (mates/wakeOutbox.ts), so
// a send that fails is tried again. What a mate is waiting for is kept on
// the builder's session (mateAsk) and cleared as it is told, so it hears
// once, and hears nothing of work it did not ask for.
//
// An ask also says whether it was made in a turn the mate's owner started
// (ownerAsked, from the mate's host, never from what the model wrote). One
// that was not leaves `unprompted` on the builder's session, from just
// before it is sent until a person's own message follows it, and while it
// is there the builder is refused what needs its owner (manage.ts).

const MAX_SAID = 4000;

export type AppEvent =
  | "built"
  | "failed"
  | "question"
  | "setup_failed"
  | "unreachable"
  | "published"
  | "publish_failed"
  | "public"
  | "public_refused";

async function sessionOf(ctx: MutationCtx, app: Doc<"microApps">): Promise<Doc<"microAppSessions"> | null> {
  return app.sessionId ? await ctx.db.get(app.sessionId) : null;
}

/** An `app.update` in the mate's own chat. Nothing for a mate since deleted. */
async function tellMate(
  ctx: MutationCtx,
  mateId: Id<"mates">,
  app: Doc<"microApps">,
  event: AppEvent,
  key: string,
  more: Record<string, unknown> = {},
): Promise<void> {
  const mate = await ctx.db.get(mateId);
  if (!mate || mate.organizationId !== app.organizationId) return;
  await enqueueWake(ctx, {
    mateId,
    conversationId: mateId,
    signal: {
      type: "app.update",
      body: JSON.stringify({ app: { id: app._id, name: app.name }, event, ...more }),
      attributes: { appId: app._id, event },
      idempotencyKey: `app-update:${app._id}:${event}:${key}`,
    },
  });
}

/** A mate's message to an app's builder: sent now, or once the app is set up. */
export async function askBuilder(
  ctx: MutationCtx,
  app: Doc<"microApps">,
  session: Doc<"microAppSessions">,
  mateId: Id<"mates">,
  message: string,
  callId: string,
  ownerAsked: boolean,
): Promise<"sent" | "waiting"> {
  const kept = session.mateAsk?.callId;
  const base = { mateId, at: Date.now(), ...(kept ? { callId: kept } : {}) };
  if (!app.infra) {
    const waiting = session.mateAsk?.state === "setup" && session.mateAsk.message ? session.mateAsk : null;
    await ctx.db.patch(session._id, {
      mateAsk: {
        ...base,
        state: "setup",
        message: waiting ? `${waiting.message}\n\n${message}` : message,
        ownerAsked: ownerAsked && (!waiting || waiting.ownerAsked === true),
      },
    });
    return "waiting";
  }
  await ctx.db.patch(session._id, { mateAsk: { ...base, state: "sending" } });
  await enqueueWake(ctx, {
    mateId,
    conversationId: session._id,
    appSessionId: session._id,
    signal: { type: "app.ask", body: message, attributes: { appId: app._id, ownerAsked: String(ownerAsked) }, idempotencyKey: `app-ask:${session._id}:${callId}` },
  });
  return "sent";
}

/** The app is set up (provision.ts): what waited for it goes to the builder. */
export async function setupFinished(ctx: MutationCtx, appId: Id<"microApps">): Promise<void> {
  const app = await ctx.db.get(appId);
  const session = app ? await sessionOf(ctx, app) : null;
  const ask = session?.mateAsk;
  if (!app || !session || ask?.state !== "setup" || !ask.message) return;
  await askBuilder(ctx, app, session, ask.mateId, ask.message, `setup:${ask.at}`, ask.ownerAsked === true);
}

/** The app could not be set up. The ask is kept: it goes out if a second try works. */
export async function setupFailed(ctx: MutationCtx, appId: Id<"microApps">, reason: string): Promise<void> {
  const app = await ctx.db.get(appId);
  const session = app ? await sessionOf(ctx, app) : null;
  if (!app || session?.mateAsk?.state !== "setup") return;
  await tellMate(ctx, session.mateAsk.mateId, app, "setup_failed", String(Date.now()), { reason: reason.slice(0, 500) });
}

/** Whether a message to a builder came from a turn its owner started. */
const byOwner = (signal: Doc<"mateWakeDeliveries">["signal"]) => signal.attributes.ownerAsked === "true";

/** The ask is about to be sent: from here on the builder may be reading it. */
export async function askLeaving(ctx: MutationCtx, sessionId: Id<"microAppSessions">, signal: Doc<"mateWakeDeliveries">["signal"]): Promise<void> {
  if (!byOwner(signal) && (await ctx.db.get(sessionId))) await ctx.db.patch(sessionId, { unprompted: true });
}

/** The builder has the message: the turn that ends next is the answer. */
export async function askDelivered(
  ctx: MutationCtx,
  sessionId: Id<"microAppSessions">,
  mateId: Id<"mates">,
  submissionId: string | undefined,
  signal: Doc<"mateWakeDeliveries">["signal"],
): Promise<void> {
  const session = await ctx.db.get(sessionId);
  if (!session) return;
  // Said again for one of the mate's own: a person may have written while it was on its way.
  await ctx.db.patch(sessionId, { unprompted: byOwner(signal) ? undefined : true });
  const ask = session.mateAsk;
  if (ask?.state === "sending") {
    const { ended, ...rest } = ask;
    await ctx.db.patch(sessionId, { mateAsk: { ...rest, state: "working", ...(submissionId ? { submissionId } : {}) } });
    if (ended && ended.submissionId === submissionId) await builderTurnEnded(ctx, sessionId, ended);
  }
  // In the builder's own chat the message is the owner's, as it is there.
  const mate = await ctx.db.get(mateId);
  if (mate && submissionId) await ctx.db.insert("microAppMessageSenders", { sessionId, submissionId, userId: mate.ownerId });
}

export async function askUndeliverable(ctx: MutationCtx, sessionId: Id<"microAppSessions">, mateId: Id<"mates">): Promise<void> {
  const session = await ctx.db.get(sessionId);
  const app = session ? await ctx.db.get(session.appId) : null;
  if (!session || !app || app.status === "deleted") return;
  await ctx.db.patch(sessionId, { mateAsk: undefined });
  await tellMate(ctx, mateId, app, "unreachable", String(Date.now()));
}

export interface BuilderTurnEnd {
  /** The message this is the end of: each one sent to the builder ends once. */
  submissionId: string;
  outcome: "completed" | "failed" | "aborted";
  said: string;
  /** The builder went on in a message of its own (its look at the preview): that one ends the work. */
  continuesAs?: string;
}

/** What the builder did with one message ended (Flue, app-turns.ts). Says something only to the mate that sent it. */
export async function builderTurnEnded(ctx: MutationCtx, sessionId: Id<"microAppSessions">, end: BuilderTurnEnd): Promise<void> {
  const session = await ctx.db.get(sessionId);
  const ask = session?.mateAsk;
  if (!session || !ask || ask.state === "setup") return;
  const { submissionId, outcome, said, continuesAs } = end;
  if (ask.state === "sending") {
    // It can end before the outbox has heard that it arrived.
    if (!continuesAs) await ctx.db.patch(sessionId, { mateAsk: { ...ask, ended: { submissionId, outcome, said: said.slice(0, MAX_SAID) } } });
    return;
  }
  if (ask.submissionId !== submissionId) return;
  if (continuesAs) {
    await ctx.db.patch(sessionId, { mateAsk: { ...ask, submissionId: continuesAs } });
    return;
  }
  await ctx.db.patch(sessionId, { mateAsk: undefined });
  const app = await ctx.db.get(session.appId);
  // Stopped is the owner's own doing, here or on the app's page.
  if (!app || app.status === "deleted" || outcome === "aborted") return;
  await tellMate(ctx, ask.mateId, app, outcome === "completed" ? "built" : "failed", submissionId, {
    [outcome === "completed" ? "said" : "reason"]: said.slice(0, MAX_SAID),
  });
}

export interface BuilderQuestion {
  question: string;
  options: { label: string; hint?: string }[];
}

/** The builder asked its owner something (ask_owner) and carries on with its own pick meanwhile. */
export async function builderAsked(ctx: MutationCtx, sessionId: Id<"microAppSessions">, questions: BuilderQuestion[], callId: string): Promise<void> {
  const session = await ctx.db.get(sessionId);
  if (!session?.mateAsk) return;
  const app = await ctx.db.get(session.appId);
  if (app) await tellMate(ctx, session.mateAsk.mateId, app, "question", callId, { questions });
}

/** A release a mate started went live or failed (releases.ts). */
export async function releaseEnded(ctx: MutationCtx, releaseId: Id<"microAppReleases">): Promise<void> {
  const release = await ctx.db.get(releaseId);
  if (!release?.askedByMate) return;
  const app = await ctx.db.get(release.appId);
  if (!app || app.status === "deleted") return;
  if (release.status === "live") await tellMate(ctx, release.askedByMate, app, "published", releaseId, { version: release.number });
  else if (release.status === "failed") {
    await tellMate(ctx, release.askedByMate, app, "publish_failed", releaseId, { version: release.number, reason: release.error ?? "" });
  }
}

/** The check of an app a mate asked to make public was decided (publicApps.ts). */
export async function launchDecided(ctx: MutationCtx, appId: Id<"microApps">): Promise<void> {
  const app = await ctx.db.get(appId);
  if (!app?.launch?.askedByMate) return;
  const { state, askedByMate, reasons, at } = app.launch;
  if (state === "checking") return;
  await tellMate(ctx, askedByMate, app, state === "passed" && app.visibility === "public" ? "public" : "public_refused", `${state}:${at}`, {
    ...(state === "review" ? { waitingFor: "a person to look at it" } : {}),
    ...(reasons?.length && state !== "passed" ? { reasons } : {}),
  });
}
