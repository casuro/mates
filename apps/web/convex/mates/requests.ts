import { ConvexError, v } from "convex/values";
import { action, internalMutation, internalQuery, mutation, query, type MutationCtx, type QueryCtx } from "../_generated/server";
import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { requireServerSecret } from "../lib/serverSecret";
import { agentPrincipal, parsePrincipal, userPrincipal, type PrincipalId } from "../lib/mateChannels";
import { cleanText, type Appended, type Principal } from "../lib/mateRooms";
import {
  REQUEST_LIMITS,
  canMove,
  dueAt,
  isOpen,
  onTimeout,
  routePost,
  type OpenRequest,
  type RequestState,
  type Route,
  type WaitingOn,
} from "../lib/mateRequests";
import { walletStanding } from "../billing/credits";
import { appendEvent, appendMessage, createChannel, membersOf } from "./channels";
import { channelAudience } from "./channelAudience";
import { channelConversationId, scheduleWake, wakeForMessage, type WakeOutcome, type WakeRefusal } from "./channelWake";
import { screenText, type Held } from "./channelAgents";
import { isActiveMember, ownedMate } from "./index";
import { requireOrganizationAdmin } from "../lib/auth";
import { enqueuePost } from "./feed";
import { isLocked, requireAllowed } from "./locked";

// Requests and the
// router that starts them. A request is a row moved only here: created by
// the router or ask_person, closed by the mate it targets through one of
// its outcome tools, timed out by `timeout`, and returned to whoever asked.
// Every move is a channel.request event, so the channel shows the state and
// the audit keeps it.

type Ctx = QueryCtx | MutationCtx;
type Req = Doc<"mateRequests">;
const HOUR_MS = 60 * 60 * 1000;

// ---- names ----------------------------------------------------------------------

async function userName(ctx: Ctx, userId: Id<"users">): Promise<string> {
  const user = await ctx.db.get(userId);
  return [user?.firstName, user?.lastName].filter(Boolean).join(" ").trim() || user?.email || "someone";
}

async function principalName(ctx: Ctx, id: PrincipalId): Promise<string> {
  const parsed = parsePrincipal(id);
  if (!parsed) return "someone";
  if (parsed.kind === "user") {
    const userId = ctx.db.normalizeId("users", parsed.userId);
    return userId ? await userName(ctx, userId) : "someone";
  }
  const mateId = ctx.db.normalizeId("mates", parsed.mateId);
  return (mateId && (await ctx.db.get(mateId))?.name) || "a mate";
}

const principalOf = (id: PrincipalId): Principal => ({ id, kind: parsePrincipal(id)?.kind ?? "user" });

/**
 * Turn request routing on or off for one organization (the rollout switch,
 * plan step 10 removes it): `bunx convex run mates/requests:setRouting`.
 */
export const setRouting = internalMutation({
  args: { organizationId: v.id("organizations"), on: v.boolean() },
  handler: async (ctx, { organizationId, on }) => {
    await ctx.db.patch(organizationId, { mateRouting: on ? "requests" : undefined });
  },
});

// ---- moving a request -------------------------------------------------------------

/**
 * Move a request: check the move, set its state, its due time and its
 * timer, and record a channel.request event with a one-line `line` for the
 * channel. A final move tells whoever asked (`settle`). Returns the row as
 * it now is, or null when the move is not allowed (a request already
 * final), which callers treat as nothing to do.
 */
async function move(
  ctx: MutationCtx,
  req: Req,
  to: RequestState,
  by: PrincipalId,
  line: string,
  patch: Partial<Pick<Req, "waitingOn" | "pendingQuestion" | "askedAt" | "reminded" | "answer" | "reason">> = {},
): Promise<Req | null> {
  if (!canMove(req.state, to)) return null;
  const now = Date.now();
  const open = isOpen(to);
  const reminded = patch.reminded ?? (to === "input_required" ? false : undefined);
  const due = dueAt(to, now, reminded ?? false, patch.askedAt ?? req.askedAt ?? now);
  const changes = {
    ...patch,
    state: to,
    open,
    updatedAt: now,
    ...(reminded !== undefined ? { reminded } : {}),
    dueAt: due ?? undefined,
    ...(to !== "input_required" ? { waitingOn: undefined, pendingQuestion: undefined } : {}),
  };
  await ctx.db.patch(req._id, changes);
  const next: Req = { ...req, ...changes };
  if (due !== null) await ctx.scheduler.runAt(due, internal.mates.requests.timeout, { requestId: req._id, due });
  await appendEvent(ctx, req.channelId, principalOf(by), {
    type: "channel.request",
    body: line,
    attrs: { requestId: req._id, state: to, lane: "request" },
  });
  if (!open) await settle(ctx, next);
  return next;
}

/**
 * A request reached a final state. Its open children are canceled; a parent
 * waiting on its children resumes once the last one is final; a group
 * returns once every request in it is final; anything else returns alone.
 */
async function settle(ctx: MutationCtx, req: Req): Promise<void> {
  const children = await ctx.db
    .query("mateRequests")
    .withIndex("by_parent", (q) => q.eq("parentId", req._id))
    .take(50);
  for (const child of children) {
    if (child.open) await move(ctx, child, "canceled", agentPrincipal(req.organizationId, req.targetMateId), "Canceled: what it was for is closed");
  }
  if (req.parentId) {
    const parent = await ctx.db.get(req.parentId);
    if (!parent || !parent.open || parent.waitingOn !== "child") return;
    const siblings = await ctx.db
      .query("mateRequests")
      .withIndex("by_parent", (q) => q.eq("parentId", parent._id))
      .take(50);
    if (siblings.some((s) => s.open)) return;
    const lines = await Promise.all(siblings.map(async (s) => `- ${await mateName(ctx, s.targetMateId)}: ${outcomeLine(s)}`));
    const resumed = await move(ctx, parent, "working", agentPrincipal(parent.organizationId, parent.targetMateId), "Working on it again");
    if (resumed) await wakeTarget(ctx, resumed, "request.child", `What you asked for came back:\n${lines.join("\n")}`);
    return;
  }
  if (req.groupId) {
    const group = await ctx.db
      .query("mateRequests")
      .withIndex("by_group", (q) => q.eq("groupId", req.groupId))
      .take(20);
    if (group.some((g) => g.open)) return;
    await returnToAsker(ctx, group);
    return;
  }
  await returnToAsker(ctx, [req]);
}

async function mateName(ctx: Ctx, mateId: Id<"mates">): Promise<string> {
  return (await ctx.db.get(mateId))?.name ?? "a mate";
}

/** A final request in one line: the answer, or why there is none. */
export function outcomeLine(req: Pick<Req, "state" | "answer" | "reason">): string {
  switch (req.state) {
    case "completed":
      return req.answer ?? "(answered)";
    case "rejected":
      return `declined${req.reason ? `: ${req.reason}` : ""}`;
    case "expired":
      return "no answer within a day";
    case "canceled":
      return "canceled";
    case "failed":
      return `could not be done (${FAILED[req.reason ?? ""] ?? req.reason ?? "unknown"})`;
    default:
      return req.state;
  }
}

const FAILED: Record<string, string> = {
  stuck: "no response in time",
  no_outcome: "the mate ended without answering",
  undeliverable: "the mate could not be reached",
  turn_cap: "too many turns between mates",
  credits: "out of credits",
  left: "the mate was taken out of the channel",
};

/**
 * Tell whoever asked: a `request.update` wake of the asking mate's 1:1,
 * which its owner pays for, as any 1:1 turn. A person who asked in the
 * channel reads the answer there, so nothing is sent.
 */
async function returnToAsker(ctx: MutationCtx, reqs: Req[]): Promise<void> {
  const first = reqs[0];
  if (!first || first.returnedAt !== undefined) return;
  const now = Date.now();
  for (const r of reqs) await ctx.db.patch(r._id, { returnedAt: now });
  if (!first.returnTo || !first.askerMateId) return;
  const asker = await ctx.db.get(first.askerMateId);
  const org = await ctx.db.get(first.organizationId);
  if (!asker || !org || !(await walletStanding(ctx, org, asker.ownerId)).canSpend) return;
  const channel = await ctx.db.get(first.channelId);
  const lines = await Promise.all(reqs.map(async (r) => `- ${await userName(ctx, r.targetUserId)} (via ${await mateName(ctx, r.targetMateId)}): ${outcomeLine(r)}`));
  await scheduleWake(ctx, {
    mateId: asker._id,
    conversationId: first.returnTo,
    signal: {
      type: "request.update",
      body: `${reqs.length === 1 ? "Your request" : "Your requests"} closed. You asked: ${first.question}\n${lines.join("\n")}`,
      attributes: {
        requestId: first._id,
        state: reqs.length === 1 ? first.state : "group",
        channelId: first.channelId,
        ...(channel?.name ? { channelName: channel.name } : {}),
      },
      idempotencyKey: `req-return:${first.groupId ?? first._id}`,
    },
  });
}

/** A mate left a channel (channels.ts removeMember): the open requests it was to answer there fail, and whoever asked is told. */
export async function closeForRemoved(ctx: MutationCtx, channelId: Id<"mateChannels">, mateId: Id<"mates">): Promise<void> {
  const open = await ctx.db
    .query("mateRequests")
    .withIndex("by_channel_open", (q) => q.eq("channelId", channelId).eq("open", true))
    .take(REQUEST_LIMITS.OPEN_PER_CHANNEL);
  for (const req of open) {
    if (req.targetMateId !== mateId) continue;
    await move(ctx, req, "failed", agentPrincipal(req.organizationId, mateId), "Stopped: the mate was taken out of the channel", { reason: "left" });
  }
}

/**
 * A channel was deleted (channels.ts destroy): every request open in it is
 * canceled, the ones nothing else waits on first, so a parent never resumes
 * in a channel that is gone. Whoever asked from their own chat is told.
 */
export async function closeForDeleted(ctx: MutationCtx, channelId: Id<"mateChannels">, by: PrincipalId): Promise<void> {
  const open = await ctx.db
    .query("mateRequests")
    .withIndex("by_channel_open", (q) => q.eq("channelId", channelId).eq("open", true))
    .take(REQUEST_LIMITS.OPEN_PER_CHANNEL);
  for (const req of [...open].sort((a, b) => Number(!!a.parentId) - Number(!!b.parentId))) {
    const now = await ctx.db.get(req._id);
    if (now?.open) await move(ctx, now, "canceled", by, "Canceled: the channel was deleted", { reason: "channel_deleted" });
  }
}

/** Somebody was removed from the organization: what their mates were to answer fails, and what they or their mates asked is canceled. A batch at a time. */
export const closeForPerson = internalMutation({
  args: { organizationId: v.id("organizations"), userId: v.id("users"), asked: v.array(v.string()) },
  handler: async (ctx, { organizationId, userId, asked }): Promise<void> => {
    if (await isActiveMember(ctx, organizationId, userId)) return;
    const by = userPrincipal(organizationId, userId);
    const targeted = await ctx.db
      .query("mateRequests")
      .withIndex("by_target_user_open", (q) => q.eq("targetUserId", userId).eq("open", true))
      .take(PERSON_BATCH);
    for (const { _id } of targeted) {
      const req = await ctx.db.get(_id);
      if (req?.open && req.organizationId === organizationId) await move(ctx, req, "failed", by, "Stopped: the mate's owner left", { reason: "left" });
    }
    // Children first, so a parent never resumes for somebody who is gone.
    const [asker, ...rest] = asked;
    if (asker) {
      const theirs = await ctx.db
        .query("mateRequests")
        .withIndex("by_asker_time", (q) => q.eq("askerId", asker))
        .order("desc")
        .take(PERSON_BATCH);
      for (const { _id } of theirs.filter((req) => req.open).sort((a, b) => Number(!!b.parentId) - Number(!!a.parentId))) {
        const req = await ctx.db.get(_id);
        if (req?.open) await move(ctx, req, "canceled", by, "Canceled: whoever asked left", { reason: "left" });
      }
    }
    if (targeted.length === PERSON_BATCH || rest.length) await ctx.scheduler.runAfter(0, internal.mates.requests.closeForPerson, { organizationId, userId, asked: rest });
  },
});
const PERSON_BATCH = 100;

// ---- waking the mate a request targets ----------------------------------------------

/**
 * Wake the target mate in the request's channel with the request's
 * trusted context: who asked, the audience now, who pays. Every wake is a
 * turn of the root request; past the cap, or with a payer who cannot
 * spend, the request fails instead. A mateChannelWakes row records the
 * payer, so the cost ledger books the turn to them (ai/flueCosts.ts).
 */
/** Why a wake of a request's mate did not happen; the request has failed for the first two. */
type NotWoken = "turn_cap" | "credits" | "gone";

async function wakeTarget(ctx: MutationCtx, req: Req, type: string, body: string): Promise<true | NotWoken> {
  const root = req.rootId ? await ctx.db.get(req.rootId) : req;
  if (!root) return "gone";
  const by = agentPrincipal(req.organizationId, req.targetMateId);
  if (root.turns >= REQUEST_LIMITS.TURN_CAP) {
    await move(ctx, req, "failed", by, "Stopped: too many turns between mates", { reason: "turn_cap" });
    return "turn_cap";
  }
  const payer = parsePrincipal(req.chargeTo);
  const org = await ctx.db.get(req.organizationId);
  const payerId = payer?.kind === "user" ? ctx.db.normalizeId("users", payer.userId) : null;
  if (!org || !payerId || !(await walletStanding(ctx, org, payerId)).canSpend) {
    await move(ctx, req, "failed", by, "Stopped: out of credits", { reason: "credits" });
    return "credits";
  }
  const turn = root.turns + 1;
  await ctx.db.patch(root._id, { turns: turn });
  const mate = await ctx.db.get(req.targetMateId);
  const channel = await ctx.db.get(req.channelId);
  if (!mate || !channel) return "gone";
  const audience = await channelAudience(ctx, req.channelId, mate.ownerId);
  const budget = `req:${root._id}`;
  const key = `req:${req._id}:${type}:${turn}`;
  await ctx.db.insert("mateChannelWakes", {
    organizationId: req.organizationId,
    channelId: req.channelId,
    mateId: mate._id,
    causeId: key,
    budgetEventId: budget,
    hop: 0,
    chargeTo: req.chargeTo,
    idempotencyKey: key,
    createdAt: Date.now(),
  });
  await scheduleWake(ctx, {
    mateId: mate._id,
    conversationId: channelConversationId(req.channelId, mate._id),
    signal: {
      type,
      body,
      attributes: {
        requestId: req._id,
        from: await principalName(ctx, req.askerId),
        fromKind: req.askerKind,
      },
      idempotencyKey: key,
    },
    channel: {
      channelId: req.channelId,
      requesterId: req.askerId,
      audience,
      chargeTo: req.chargeTo,
      ...(channel.originConversationId ? { originConversationId: channel.originConversationId } : {}),
      budgetEventId: budget,
      hop: 0,
    },
  });
  return true;
}

// ---- opening one ----------------------------------------------------------------------

export type OpenArgs = {
  channel: Doc<"mateChannels">;
  asker: Principal;
  askerUserId: Id<"users">;
  askerMateId?: Id<"mates">;
  returnTo?: string;
  target: Doc<"mates">;
  question: string;
  eventId?: Id<"mateChannelEvents">;
  groupId?: string;
  parent?: Req;
};

/**
 * Open a request and wake its target. Refused (with a reason, never a
 * throw, so the message that asked stays) past the depth, the rate limits
 * or the channel's open cap.
 */
export type Opened =
  | { ok: true; requestId: Id<"mateRequests">; woke: true }
  | { ok: true; requestId: Id<"mateRequests">; woke: false; refusal: WakeRefusal }
  | { ok: false; reason: string; refusal: WakeRefusal };

/** The wake outcome a mention gets for a request opened, or refused, for it. */
export function outcomeOf(targetId: PrincipalId, opened: Opened): WakeOutcome {
  return opened.ok && opened.woke ? { targetId, woken: true, hop: 0 } : { targetId, woken: false, reason: opened.refusal };
}

export async function openRequest(ctx: MutationCtx, a: OpenArgs): Promise<Opened> {
  const depth = a.parent ? a.parent.depth + 1 : 0;
  if (depth > REQUEST_LIMITS.MAX_DEPTH) return { ok: false, reason: "Too many mates asking mates for one request.", refusal: "mention_hops" };
  const now = Date.now();
  const asked = await ctx.db
    .query("mateRequests")
    .withIndex("by_asker_time", (q) => q.eq("askerId", a.asker.id).gte("createdAt", now - HOUR_MS))
    .take(REQUEST_LIMITS.PER_ASKER_PER_HOUR);
  if (asked.length >= REQUEST_LIMITS.PER_ASKER_PER_HOUR) return { ok: false, reason: "Too many requests from you this hour.", refusal: "hourly_cap" };
  const received = await ctx.db
    .query("mateRequests")
    .withIndex("by_target_time", (q) => q.eq("targetMateId", a.target._id).gte("createdAt", now - HOUR_MS))
    .take(REQUEST_LIMITS.PER_TARGET_PER_HOUR);
  if (received.length >= REQUEST_LIMITS.PER_TARGET_PER_HOUR) return { ok: false, reason: `${a.target.name} has had too many requests this hour.`, refusal: "hourly_cap" };
  const openHere = await ctx.db
    .query("mateRequests")
    .withIndex("by_channel_open", (q) => q.eq("channelId", a.channel._id).eq("open", true))
    .take(REQUEST_LIMITS.OPEN_PER_CHANNEL);
  if (openHere.length >= REQUEST_LIMITS.OPEN_PER_CHANNEL) return { ok: false, reason: "This channel has too many open requests.", refusal: "hourly_cap" };
  const question = cleanText(a.question, REQUEST_LIMITS.QUESTION_MAX, "A request") ?? "";
  if (!question) return { ok: false, reason: "Say what you are asking.", refusal: "unreachable" };

  const chargeTo = a.parent ? a.parent.chargeTo : userPrincipal(a.channel.organizationId, a.askerUserId);
  const requestId = await ctx.db.insert("mateRequests", {
    organizationId: a.channel.organizationId,
    channelId: a.channel._id,
    contextId: a.parent?.contextId ?? "",
    ...(a.groupId ? { groupId: a.groupId } : {}),
    ...(a.parent ? { parentId: a.parent._id, rootId: a.parent.rootId ?? a.parent._id } : {}),
    depth,
    askerId: a.asker.id,
    askerKind: a.asker.kind,
    askerUserId: a.askerUserId,
    ...(a.askerMateId ? { askerMateId: a.askerMateId } : {}),
    ...(a.returnTo ? { returnTo: a.returnTo } : {}),
    targetMateId: a.target._id,
    targetUserId: a.target.ownerId,
    question,
    ...(a.eventId ? { eventId: a.eventId } : {}),
    state: "submitted",
    open: true,
    turns: 0,
    chargeTo,
    createdAt: now,
    updatedAt: now,
  });
  const due = dueAt("submitted", now, false)!;
  await ctx.db.patch(requestId, { dueAt: due, ...(a.parent ? {} : { contextId: requestId }) });
  await ctx.scheduler.runAt(due, internal.mates.requests.timeout, { requestId, due });
  const row = (await ctx.db.get(requestId))!;
  const askerName = await principalName(ctx, a.asker.id);
  const woke = await wakeTarget(ctx, row, "request.new", `${askerName} asks you: ${question}`);
  if (woke === true) return { ok: true, requestId, woke: true };
  return { ok: true, requestId, woke: false, refusal: woke === "credits" ? "credits" : woke === "turn_cap" ? "turn_budget" : "unreachable" };
}

// ---- the router -------------------------------------------------------------------

export type Routed = { route: Route; wakes: WakeOutcome[]; requests: Id<"mateRequests">[] };

/** The open requests of a channel, as the router reads them. */
async function openRequestsIn(ctx: Ctx, channelId: Id<"mateChannels">): Promise<Req[]> {
  return await ctx.db
    .query("mateRequests")
    .withIndex("by_channel_open", (q) => q.eq("channelId", channelId).eq("open", true))
    .take(REQUEST_LIMITS.OPEN_PER_CHANNEL);
}

const asOpen = (r: Req): OpenRequest => ({
  id: r._id,
  askerId: r.askerId,
  targetId: agentPrincipal(r.organizationId, r.targetMateId),
  targetOwnerId: userPrincipal(r.organizationId, r.targetUserId),
  state: r.state,
  ...(r.waitingOn ? { waitingOn: r.waitingOn } : {}),
  createdAt: r.createdAt,
});

/**
 * Route a message just appended (every post passes here: a person's, a
 * mate's post_to_channel, a mate's post_in_channel from its 1:1). The lane
 * is recorded on the event in every organization; where the organization
 * routes by requests it is acted on, and otherwise the plain
 * mention wakes run as before.
 *
 * `closing` is the room service's own message for a request (an answer, a
 * question back): it starts nothing. `inRequest` is the request the
 * posting mate's turn answers: a mate it mentions is asked as a child of
 * it. `fromOneToOne` is a post from the mate's 1:1, so what it asks comes
 * back there.
 */
export async function routeAppended(
  ctx: MutationCtx,
  appended: Appended,
  body: string,
  senderName: string,
  opts: { closing?: boolean; inRequest?: Id<"mateRequests">; fromOneToOne?: boolean } = {},
): Promise<Routed> {
  const channel = await ctx.db.get(appended.channelId);
  if (!channel) return { route: { lane: "none" }, wakes: [], requests: [] };
  const rows = await membersOf(ctx, channel._id);
  const members = [];
  for (const row of rows) {
    if (row.kind === "agent" && row.mateId) {
      const mate = await ctx.db.get(row.mateId);
      if (mate) members.push({ principalId: row.principalId, kind: "agent" as const, ownerId: userPrincipal(mate.organizationId, mate.ownerId) });
    } else members.push({ principalId: row.principalId, kind: row.kind });
  }
  const open = await openRequestsIn(ctx, channel._id);
  const route = routePost({
    channelType: channel.type,
    sender: appended.sender,
    mentions: appended.mentions,
    members,
    open: open.map(asOpen),
    ...(opts.closing ? { closing: true } : {}),
  });
  const event = await ctx.db.get(appended.eventId);
  if (event) {
    const requestId = "requestId" in route ? route.requestId : opts.inRequest;
    await ctx.db.patch(event._id, { attrs: { ...(event.attrs ?? {}), lane: route.lane, ...(requestId ? { requestId } : {}) } });
  }
  const org = await ctx.db.get(channel.organizationId);
  if (org?.mateRouting !== "requests") {
    if (opts.closing) return { route, wakes: [], requests: [] };
    return { route, wakes: await wakeForMessage(ctx, appended, body, senderName), requests: [] };
  }
  return await act(ctx, channel, appended, body, route, open, opts);
}

async function act(
  ctx: MutationCtx,
  channel: Doc<"mateChannels">,
  appended: Appended,
  body: string,
  route: Route,
  open: Req[],
  opts: { inRequest?: Id<"mateRequests">; fromOneToOne?: boolean },
): Promise<Routed> {
  const none: Routed = { route, wakes: [], requests: [] };
  if (route.lane === "none") return none;
  if (route.lane === "post") {
    await enqueuePost(ctx, channel, appended, route.notify);
    return none;
  }
  if (route.kind === "close") return none;
  if (route.kind === "owner_reply" || route.kind === "asker_reply") {
    const req = open.find((r) => r._id === route.requestId);
    if (req) await resume(ctx, req, appended.sender, body, route.kind === "owner_reply" ? "owner" : "asker");
    return none;
  }
  // New requests: one per mate the message mentions.
  const sender = parsePrincipal(appended.sender.id);
  if (!sender) return none;
  let askerUserId: Id<"users"> | null = null;
  let askerMateId: Id<"mates"> | undefined;
  if (sender.kind === "user") askerUserId = ctx.db.normalizeId("users", sender.userId);
  else {
    const mate = await ctx.db.get(ctx.db.normalizeId("mates", sender.mateId)!);
    askerUserId = mate?.ownerId ?? null;
    askerMateId = mate?._id;
  }
  if (!askerUserId) return none;
  const parent = opts.inRequest ? await ctx.db.get(opts.inRequest) : null;
  const usableParent = parent && parent.open && askerMateId === parent.targetMateId ? parent : undefined;
  const groupId = route.targets.length > 1 ? `grp:${appended.eventId}` : undefined;
  const wakes: WakeOutcome[] = [];
  const requests: Id<"mateRequests">[] = [];
  for (const targetId of route.targets) {
    const parsed = parsePrincipal(targetId);
    const mateId = parsed?.kind === "agent" ? ctx.db.normalizeId("mates", parsed.mateId) : null;
    const target = mateId ? await ctx.db.get(mateId) : null;
    if (!target || !(await isActiveMember(ctx, channel.organizationId, target.ownerId))) {
      wakes.push({ targetId, woken: false, reason: "unreachable" });
      continue;
    }
    const opened = await openRequest(ctx, {
      channel,
      asker: appended.sender,
      askerUserId,
      ...(askerMateId ? { askerMateId } : {}),
      ...(opts.fromOneToOne && askerMateId ? { returnTo: askerMateId } : {}),
      target,
      question: body,
      eventId: appended.eventId,
      ...(groupId ? { groupId } : {}),
      ...(usableParent ? { parent: usableParent } : {}),
    });
    if (opened.ok) requests.push(opened.requestId);
    wakes.push(outcomeOf(targetId, opened));
  }
  // The message is the first request's: the channel draws the request's progress under it.
  const event = requests[0] ? await ctx.db.get(appended.eventId) : null;
  if (event) await ctx.db.patch(event._id, { attrs: { ...(event.attrs ?? {}), requestId: requests[0] } });
  if (usableParent && requests.length > 0) {
    // The parent waits only on children still open; children that failed at
    // once (turn cap, credits) are told to its mate now, in the turn it is in.
    const children = (await Promise.all(requests.map((id) => ctx.db.get(id)))).filter((c): c is Req => c !== null);
    if (children.some((c) => c.open)) {
      await move(ctx, usableParent, "input_required", agentPrincipal(usableParent.organizationId, usableParent.targetMateId), "Waiting on another mate", {
        waitingOn: "child",
        askedAt: Date.now(),
      });
    } else {
      const lines = await Promise.all(children.map(async (c) => `- ${await mateName(ctx, c.targetMateId)}: ${outcomeLine(c)}`));
      await wakeTarget(ctx, usableParent, "request.child", `What you asked for came back:\n${lines.join("\n")}`);
    }
  }
  return { route, wakes, requests };
}

/**
 * The owner or the asker answered what the request waited on: it is
 * working again and its mate is woken with the answer. An asker's follow-up
 * while the mate is still at work reaches it too, without a move.
 */
async function resume(ctx: MutationCtx, req: Req, from: Principal, text: string, who: "owner" | "asker"): Promise<boolean> {
  if (!req.open) return false;
  const name = await principalName(ctx, from.id);
  if (req.state === "input_required" && req.waitingOn === who) {
    const line = who === "owner" ? `${name} answered` : `${name} replied`;
    const moved = await move(ctx, req, "working", from.id, line);
    if (!moved) return false;
    return (await wakeTarget(ctx, moved, "request.reply", `${name} ${who === "owner" ? "(your owner) answered your question" : "replied"}: ${text}`)) === true;
  }
  if (who === "asker") return (await wakeTarget(ctx, req, "request.followup", `${name} adds: ${text}`)) === true;
  return false;
}

// ---- timers -------------------------------------------------------------------------

/**
 * A request's timer. Only the timer for the request's current due time
 * acts (a later move set another), so a request is never timed out twice.
 */
export const timeout = internalMutation({
  args: { requestId: v.id("mateRequests"), due: v.number() },
  handler: async (ctx, { requestId, due }) => {
    const req = await ctx.db.get(requestId);
    if (!req || !req.open || req.dueAt !== due) return;
    await applyTimeout(ctx, req);
  },
});

async function applyTimeout(ctx: MutationCtx, req: Req): Promise<void> {
  const action = onTimeout(req.state, req.reminded ?? false);
  const by = agentPrincipal(req.organizationId, req.targetMateId);
  if (action.kind === "fail") await move(ctx, req, "failed", by, "Stopped: no response in time", { reason: "stuck" });
  else if (action.kind === "expire") await move(ctx, req, "expired", by, "Expired: no answer within a day", { reason: "expired" });
  else if (action.kind === "remind") {
    const due = (req.askedAt ?? Date.now()) + REQUEST_LIMITS.EXPIRE_MS;
    await ctx.db.patch(req._id, { reminded: true, dueAt: due, updatedAt: Date.now() });
    await ctx.scheduler.runAt(due, internal.mates.requests.timeout, { requestId: req._id, due });
    if (req.waitingOn === "owner") await askOwnerWake(ctx, { ...req, reminded: true }, true);
    if (req.waitingOn === "asker") await askBackWake(ctx, { ...req, reminded: true }, true);
  }
}

/**
 * The backstop (a cron, with the wake sweep): an open request past its due
 * time by a minute whose timer was lost is timed out now.
 */
export const sweep = internalMutation({
  args: {},
  handler: async (ctx): Promise<number> => {
    const now = Date.now();
    const late = await ctx.db
      .query("mateRequests")
      .withIndex("by_open_due", (q) => q.eq("open", true).lt("dueAt", now - 60_000))
      .take(100);
    for (const req of late) await applyTimeout(ctx, req);
    return late.length;
  },
});

// ---- asking the owner, asking back ---------------------------------------------------

/** The target owner's own conversation with the mate gets the question (their 1:1, which they pay for). */
async function askOwnerWake(ctx: MutationCtx, req: Req, reminder = false): Promise<void> {
  const mate = await ctx.db.get(req.targetMateId);
  const org = await ctx.db.get(req.organizationId);
  if (!mate || !org || !(await walletStanding(ctx, org, mate.ownerId)).canSpend) return;
  const channel = await ctx.db.get(req.channelId);
  const asker = await principalName(ctx, req.askerId);
  await scheduleWake(ctx, {
    mateId: mate._id,
    conversationId: mate._id,
    signal: {
      type: "request.ask_owner",
      body: `${reminder ? "Reminder: still waiting on you. " : ""}${asker} asked: ${req.question}\nTo answer it, I need from you: ${req.pendingQuestion ?? ""}`,
      attributes: { requestId: req._id, channelId: req.channelId, from: asker, ...(channel?.name ? { channelName: channel.name } : {}) },
      idempotencyKey: `req-ask-owner:${req._id}:${req.askedAt ?? 0}:${reminder ? "r" : "a"}`,
    },
  });
}

/** The asking mate's 1:1 gets the question back, when it asked from there. */
async function askBackWake(ctx: MutationCtx, req: Req, reminder = false): Promise<void> {
  if (!req.returnTo || !req.askerMateId) return;
  const asker = await ctx.db.get(req.askerMateId);
  const org = await ctx.db.get(req.organizationId);
  if (!asker || !org || !(await walletStanding(ctx, org, asker.ownerId)).canSpend) return;
  const target = await userName(ctx, req.targetUserId);
  await scheduleWake(ctx, {
    mateId: asker._id,
    conversationId: req.returnTo,
    signal: {
      type: "request.ask_back",
      body: `${reminder ? "Reminder: " : ""}About what you asked ${target} ("${req.question}"), their mate asks: ${req.pendingQuestion ?? ""}`,
      attributes: { requestId: req._id, channelId: req.channelId, from: target },
      idempotencyKey: `req-ask-back:${req._id}:${req.askedAt ?? 0}:${reminder ? "r" : "a"}`,
    },
  });
}

// ---- the target mate's outcomes (Flue tools, by the server secret) ------------------

async function targetRequest(ctx: MutationCtx, mateId: Id<"mates">, requestId: string): Promise<{ req: Req; mate: Doc<"mates"> }> {
  const id = ctx.db.normalizeId("mateRequests", requestId);
  const req = id ? await ctx.db.get(id) : null;
  const mate = await ctx.db.get(mateId);
  if (!req || !mate || req.targetMateId !== mate._id) throw new ConvexError("No such request for you.");
  if (!req.open) throw new ConvexError(`This request is already closed (${req.state}).`);
  return { req, mate };
}

/** The mate's message for a request, in the channel: from the room service, so it starts nothing. */
async function postFor(ctx: MutationCtx, req: Req, mate: Doc<"mates">, text: string): Promise<Appended> {
  const sender: Principal = { id: agentPrincipal(mate.organizationId, mate._id), kind: "agent" };
  const appended = await appendMessage(ctx, req.channelId, sender, text);
  await routeAppended(ctx, appended, text, mate.name, { closing: true });
  const event = await ctx.db.get(appended.eventId);
  if (event) await ctx.db.patch(event._id, { attrs: { ...(event.attrs ?? {}), requestId: req._id, lane: "request" } });
  return appended;
}

const outcomeArgs = { secret: v.string(), mateId: v.id("mates"), requestId: v.string() };
const commitArgs = { mateId: v.id("mates"), requestId: v.string(), text: v.string() };

/** Where an outcome's text will be read, for its output check: the request's channel and who asked. */
export const outcomeContext = internalQuery({
  args: { mateId: v.id("mates"), requestId: v.string() },
  handler: async (ctx, { mateId, requestId }) => {
    const id = ctx.db.normalizeId("mateRequests", requestId);
    const req = id ? await ctx.db.get(id) : null;
    if (!req || req.targetMateId !== mateId) throw new ConvexError("No such request for you.");
    if (!req.open) throw new ConvexError(`This request is already closed (${req.state}).`);
    return { channelId: req.channelId, askerId: req.askerId };
  },
});

/**
 * An outcome whose text others read (an answer, a question back, a reason
 * for declining) passes the same output check as post_to_channel before
 * anything is written; held text closes nothing and the mate is told to
 * rephrase.
 */
async function checkedOutcome<T>(
  ctx: Parameters<typeof screenText>[0],
  a: { mateId: Id<"mates">; requestId: string; text: string },
  commit: () => Promise<T>,
): Promise<T | Held> {
  const where: { channelId: Id<"mateChannels">; askerId: string } = await ctx.runQuery(internal.mates.requests.outcomeContext, {
    mateId: a.mateId,
    requestId: a.requestId,
  });
  const screened = await screenText(ctx, { mateId: a.mateId, channelId: where.channelId, text: a.text, requesterId: where.askerId });
  if (screened.status === "held") return screened;
  return await commit();
}

export const answerForAgent = action({
  args: { ...outcomeArgs, answer: v.string() },
  handler: async (ctx, { secret, mateId, requestId, answer }): Promise<{ state: "completed" } | Held> => {
    requireServerSecret(secret);
    return await checkedOutcome(ctx, { mateId, requestId, text: answer }, () =>
      ctx.runMutation(internal.mates.requests.answerCommit, { mateId, requestId, text: answer }),
    );
  },
});

export const answerCommit = internalMutation({
  args: commitArgs,
  handler: async (ctx, { mateId, requestId, text: answer }): Promise<{ state: "completed" }> => {
    const { req, mate } = await targetRequest(ctx, mateId, requestId);
    const text = cleanText(answer, REQUEST_LIMITS.ANSWER_MAX, "An answer");
    if (!text) throw new ConvexError("Write the answer first.");
    const appended = await postFor(ctx, req, mate, text);
    await move(ctx, (await ctx.db.get(req._id))!, "completed", agentPrincipal(mate.organizationId, mate._id), "Answered", { answer: text });
    // The answer is news for the rest of the room (the plan's rule 7): the
    // feed tells whoever it concerns, never the asker or the target's owner.
    const channel = await ctx.db.get(req.channelId);
    if (channel && (await ctx.db.get(channel.organizationId))?.mateRouting === "requests") {
      const askerUser = userPrincipal(req.organizationId, req.askerUserId);
      await enqueuePost(ctx, channel, appended, [], [askerUser, userPrincipal(req.organizationId, req.targetUserId)]);
    }
    return { state: "completed" };
  },
});

export const declineForAgent = action({
  args: { ...outcomeArgs, reason: v.string() },
  handler: async (ctx, { secret, mateId, requestId, reason }): Promise<{ state: "rejected" } | Held> => {
    requireServerSecret(secret);
    return await checkedOutcome(ctx, { mateId, requestId, text: reason }, () =>
      ctx.runMutation(internal.mates.requests.declineCommit, { mateId, requestId, text: reason }),
    );
  },
});

export const declineCommit = internalMutation({
  args: commitArgs,
  handler: async (ctx, { mateId, requestId, text: reason }): Promise<{ state: "rejected" }> => {
    const { req, mate } = await targetRequest(ctx, mateId, requestId);
    const text = cleanText(reason, REQUEST_LIMITS.ANSWER_MAX, "A reason");
    if (!text) throw new ConvexError("Say why.");
    await postFor(ctx, req, mate, text);
    await move(ctx, (await ctx.db.get(req._id))!, "rejected", agentPrincipal(mate.organizationId, mate._id), "Declined", { reason: text });
    return { state: "rejected" };
  },
});

/**
 * The mate needs its owner: the request waits on them, the channel shows
 * one line (never the question, which only the owner and the audit see),
 * and the owner's own chat with the mate gets the question.
 */
export const askOwnerForAgent = mutation({
  args: { ...outcomeArgs, question: v.string() },
  handler: async (ctx, { secret, mateId, requestId, question }) => {
    requireServerSecret(secret);
    const { req, mate } = await targetRequest(ctx, mateId, requestId);
    if (req.state === "input_required") throw new ConvexError("This request is already waiting on someone.");
    const text = cleanText(question, REQUEST_LIMITS.QUESTION_MAX, "A question");
    if (!text) throw new ConvexError("Write the question first.");
    const owner = await userName(ctx, mate.ownerId);
    const moved = await move(ctx, req, "input_required", agentPrincipal(mate.organizationId, mate._id), `${mate.name} asked ${owner}`, {
      waitingOn: "owner",
      pendingQuestion: text,
      askedAt: Date.now(),
    });
    if (moved) await askOwnerWake(ctx, moved);
    return { state: "input_required" as const, waitingOn: "owner" as const };
  },
});

/** The mate needs something from whoever asked: the question is posted here, and the asking mate's chat gets it. */
export const askBackForAgent = action({
  args: { ...outcomeArgs, question: v.string() },
  handler: async (ctx, { secret, mateId, requestId, question }): Promise<{ state: "input_required"; waitingOn: "asker" } | Held> => {
    requireServerSecret(secret);
    return await checkedOutcome(ctx, { mateId, requestId, text: question }, () =>
      ctx.runMutation(internal.mates.requests.askBackCommit, { mateId, requestId, text: question }),
    );
  },
});

export const askBackCommit = internalMutation({
  args: commitArgs,
  handler: async (ctx, { mateId, requestId, text: question }): Promise<{ state: "input_required"; waitingOn: "asker" }> => {
    const { req, mate } = await targetRequest(ctx, mateId, requestId);
    if (req.state === "input_required") throw new ConvexError("This request is already waiting on someone.");
    const text = cleanText(question, REQUEST_LIMITS.QUESTION_MAX, "A question");
    if (!text) throw new ConvexError("Write the question first.");
    await postFor(ctx, req, mate, text);
    const moved = await move(ctx, (await ctx.db.get(req._id))!, "input_required", agentPrincipal(mate.organizationId, mate._id), `Waiting on ${await principalName(ctx, req.askerId)}`, {
      waitingOn: "asker",
      pendingQuestion: text,
      askedAt: Date.now(),
    });
    if (moved) await askBackWake(ctx, moved);
    return { state: "input_required", waitingOn: "asker" };
  },
});

/** A turn that ended without an outcome after its reminder: the request fails and the asker is told. */
export const failNoOutcomeForAgent = mutation({
  args: outcomeArgs,
  handler: async (ctx, { secret, mateId, requestId }) => {
    requireServerSecret(secret);
    const id = ctx.db.normalizeId("mateRequests", requestId);
    const req = id ? await ctx.db.get(id) : null;
    if (!req || req.targetMateId !== mateId || !req.open || req.state === "input_required") return { state: req?.state ?? null };
    await move(ctx, req, "failed", agentPrincipal(req.organizationId, mateId), "Stopped: the mate ended without answering", { reason: "no_outcome" });
    return { state: "failed" as const };
  },
});

/** Where a request stands, for the target mate's turn to check its outcome. */
export const stateForAgent = query({
  args: outcomeArgs,
  handler: async (ctx, { secret, mateId, requestId }) => {
    requireServerSecret(secret);
    const id = ctx.db.normalizeId("mateRequests", requestId);
    const req = id ? await ctx.db.get(id) : null;
    if (!req || req.targetMateId !== mateId) return null;
    return { state: req.state, waitingOn: req.waitingOn ?? null };
  },
});

/** The outbox delivered a request's wake: the mate has it, so the request is working. */
export async function markReceived(ctx: MutationCtx, requestId: string): Promise<void> {
  const id = ctx.db.normalizeId("mateRequests", requestId);
  const req = id ? await ctx.db.get(id) : null;
  if (!req || req.state !== "submitted") return;
  await move(ctx, req, "working", agentPrincipal(req.organizationId, req.targetMateId), `Received by ${await mateName(ctx, req.targetMateId)}`);
}

/** The outbox gave up on a request's wake: the request fails and the asker is told. */
export async function markUndeliverable(ctx: MutationCtx, requestId: string): Promise<void> {
  const id = ctx.db.normalizeId("mateRequests", requestId);
  const req = id ? await ctx.db.get(id) : null;
  if (!req || !req.open) return;
  await move(ctx, req, "failed", agentPrincipal(req.organizationId, req.targetMateId), "Stopped: the mate could not be reached", { reason: "undeliverable" });
}

// ---- asking from a 1:1 ------------------------------------------------------------

/**
 * The mate that takes requests for a person (pure, so it is tested as it
 * is): the one they pinned; else, among those not turned off, the one they
 * were last with (`ownerSeenAt`: a message from them, or its page open),
 * and before they have used any, their oldest. Null when every one is off.
 *
 * `lastMessageAt` is not the measure: every delivery moves it, a request's
 * own question included, so the mate asked once would be asked for ever.
 */
export function pickReceiving<M extends Pick<Doc<"mates">, "receivesRequests" | "ownerSeenAt" | "_creationTime">>(mates: readonly M[]): M | null {
  const pinned = mates.find((m) => m.receivesRequests === true);
  if (pinned) return pinned;
  const open = mates.filter((m) => m.receivesRequests !== false);
  const used = open.filter((m) => m.ownerSeenAt !== undefined).sort((a, b) => (b.ownerSeenAt ?? 0) - (a.ownerSeenAt ?? 0));
  return used[0] ?? [...open].sort((a, b) => a._creationTime - b._creationTime)[0] ?? null;
}

/** Those that can take a request at all: one added from a link cannot until it is allowed. */
async function matesOf(ctx: Ctx, organizationId: Id<"organizations">, userId: Id<"users">): Promise<Doc<"mates">[]> {
  const mates = await ctx.db
    .query("mates")
    .withIndex("by_org_owner", (q) => q.eq("organizationId", organizationId).eq("ownerId", userId))
    .take(50);
  return mates.filter((mate) => !isLocked(mate));
}

export async function receivingMate(ctx: Ctx, organizationId: Id<"organizations">, userId: Id<"users">): Promise<Doc<"mates"> | null> {
  return pickReceiving(await matesOf(ctx, organizationId, userId));
}

/**
 * Whether this mate takes its owner's requests, for its settings: how it is
 * set ("auto" follows the mate last used), and which mate takes them now.
 */
export const receiving = query({
  args: { mateId: v.id("mates") },
  handler: async (ctx, { mateId }) => {
    const owned = await ownedMate(ctx, mateId);
    if (!owned) return null;
    const { mate } = owned;
    const now = pickReceiving(await matesOf(ctx, mate.organizationId, mate.ownerId));
    return {
      mode: mate.receivesRequests === true ? ("always" as const) : mate.receivesRequests === false ? ("never" as const) : ("auto" as const),
      now: now ? { mateId: now._id, name: now.name, pinned: now.receivesRequests === true } : null,
    };
  },
});

/**
 * Set whether a mate takes its owner's requests: always (it is pinned, and
 * any other mate of theirs pinned before goes back to automatic), never,
 * or automatic.
 */
export const setReceiving = mutation({
  args: { mateId: v.id("mates"), mode: v.union(v.literal("auto"), v.literal("always"), v.literal("never")) },
  handler: async (ctx, { mateId, mode }) => {
    const owned = await ownedMate(ctx, mateId);
    if (!owned) throw new ConvexError("Not authorized");
    const { mate } = owned;
    if (mode === "always") {
      for (const other of await matesOf(ctx, mate.organizationId, mate.ownerId)) {
        if (other._id !== mate._id && other.receivesRequests === true) await ctx.db.patch(other._id, { receivesRequests: undefined });
      }
    }
    await ctx.db.patch(mate._id, { receivesRequests: mode === "always" ? true : mode === "never" ? false : undefined });
  },
});

/** The org's active members whose name or email matches `person`. */
async function peopleNamed(ctx: Ctx, organizationId: Id<"organizations">, person: string): Promise<Doc<"users">[]> {
  const wanted = person.trim().toLowerCase().replace(/^@/, "");
  if (!wanted) return [];
  const memberships = await ctx.db
    .query("memberships")
    .withIndex("by_org_status", (q) => q.eq("orgId", organizationId).eq("status", "active"))
    .take(500);
  const found: Doc<"users">[] = [];
  for (const m of memberships) {
    const user = await ctx.db.get(m.userId);
    if (!user) continue;
    const full = [user.firstName, user.lastName].filter(Boolean).join(" ");
    if ([user.firstName ?? "", user.lastName ?? "", full, user.email].some((f) => f.toLowerCase().includes(wanted))) found.push(user);
  }
  return found;
}

/** The direct channel between two mates, made on first use: requests between them reuse it. */
async function directBetween(ctx: MutationCtx, asker: Doc<"mates">, target: Doc<"mates">): Promise<Doc<"mateChannels"> | { reason: string }> {
  const askerId = agentPrincipal(asker.organizationId, asker._id);
  const targetId = agentPrincipal(target.organizationId, target._id);
  const mine = await ctx.db
    .query("mateChannelMembers")
    .withIndex("by_principal", (q) => q.eq("principalId", askerId))
    .take(100);
  for (const row of mine) {
    const channel = await ctx.db.get(row.channelId);
    if (!channel || channel.type !== "direct") continue;
    const members = await membersOf(ctx, channel._id);
    const agents = members.filter((m) => m.kind === "agent").map((m) => m.principalId);
    if (agents.length === 2 && agents.includes(targetId)) return channel;
  }
  const created = await createChannel(ctx, { id: askerId, kind: "agent" }, {
    type: "direct",
    members: [targetId],
    purpose: `Requests between ${asker.name} and ${target.name}`,
    originConversationId: asker._id,
    receiving: [targetId],
  });
  if (!created.ok) return { reason: created.reason };
  return (await ctx.db.get(created.channelId))!;
}

/**
 * ask_person, from a mate's 1:1: ask a person something through the mate
 * that takes their requests. The question is posted in the direct channel
 * between the two mates, the request opened there, and the answer comes
 * back to this 1:1 as a request.update.
 */
export const askPersonForAgent = mutation({
  args: { secret: v.string(), mateId: v.id("mates"), person: v.string(), question: v.string() },
  handler: async (ctx, { secret, mateId, person, question }) => {
    requireServerSecret(secret);
    const asker = await ctx.db.get(mateId);
    if (!asker) throw new ConvexError("Mate not found");
    requireAllowed(asker);
    if ((await ctx.db.get(asker.organizationId))?.mateRouting !== "requests") {
      return { ok: false as const, reason: "Asking people through their mates is not on for this organization yet. Use find_agents and open_channel." };
    }
    const people = (await peopleNamed(ctx, asker.organizationId, person)).filter((u) => u._id !== asker.ownerId);
    if (people.length === 0) return { ok: false as const, reason: `No one in your organization matches "${person}".` };
    if (people.length > 1) {
      const names = await Promise.all(people.slice(0, 8).map(async (u) => `${await userName(ctx, u._id)} (${u.email})`));
      return { ok: false as const, reason: `More than one person matches "${person}": ${names.join("; ")}. Ask again with the full name or email.` };
    }
    const target = await receivingMate(ctx, asker.organizationId, people[0]._id);
    const targetName = await userName(ctx, people[0]._id);
    if (!target) return { ok: false as const, reason: `${targetName} has no mate taking requests. Ask them yourself.` };
    const channel = await directBetween(ctx, asker, target);
    if ("reason" in channel) return { ok: false as const, reason: channel.reason };
    const text = cleanText(question, REQUEST_LIMITS.QUESTION_MAX, "A request");
    if (!text) return { ok: false as const, reason: "Say what you are asking." };
    const sender: Principal = { id: agentPrincipal(asker.organizationId, asker._id), kind: "agent" };
    const appended = await appendMessage(ctx, channel._id, sender, text);
    await routeAppended(ctx, appended, text, asker.name, { closing: true });
    const opened = await openRequest(ctx, {
      channel,
      asker: sender,
      askerUserId: asker.ownerId,
      askerMateId: asker._id,
      returnTo: asker._id,
      target,
      question: text,
      eventId: appended.eventId,
    });
    if (!opened.ok) return { ok: false as const, reason: opened.reason };
    const event = await ctx.db.get(appended.eventId);
    if (event) await ctx.db.patch(event._id, { attrs: { ...(event.attrs ?? {}), requestId: opened.requestId, lane: "request" } });
    return { ok: true as const, requestId: opened.requestId, channelId: channel._id, person: targetName, mate: target.name };
  },
});

/**
 * A mate asks the mates of a channel something from its 1:1 (open_channel
 * in an organization that routes by requests): its message is posted, and
 * each named mate gets a request, grouped when there are several, whose
 * answers come back to the 1:1 together.
 */
export async function askFromOneToOne(
  ctx: MutationCtx,
  channel: Doc<"mateChannels">,
  asker: Doc<"mates">,
  text: string,
  targets: readonly PrincipalId[],
): Promise<WakeOutcome[]> {
  const sender: Principal = { id: agentPrincipal(asker.organizationId, asker._id), kind: "agent" };
  const appended = await appendMessage(ctx, channel._id, sender, text);
  await routeAppended(ctx, appended, text, asker.name, { closing: true });
  const agents = targets.filter((id) => parsePrincipal(id)?.kind === "agent");
  const groupId = agents.length > 1 ? `grp:${appended.eventId}` : undefined;
  const wakes: WakeOutcome[] = [];
  let first: Id<"mateRequests"> | undefined;
  for (const targetId of agents) {
    const parsed = parsePrincipal(targetId);
    const mateId = parsed?.kind === "agent" ? ctx.db.normalizeId("mates", parsed.mateId) : null;
    const target = mateId ? await ctx.db.get(mateId) : null;
    const opened = target
      ? await openRequest(ctx, {
          channel,
          asker: sender,
          askerUserId: asker.ownerId,
          askerMateId: asker._id,
          returnTo: asker._id,
          target,
          question: text,
          eventId: appended.eventId,
          ...(groupId ? { groupId } : {}),
        })
      : ({ ok: false, reason: "unreachable", refusal: "unreachable" } as const);
    if (opened.ok) first ??= opened.requestId;
    wakes.push(outcomeOf(targetId, opened));
  }
  const event = await ctx.db.get(appended.eventId);
  if (event && first) await ctx.db.patch(event._id, { attrs: { ...(event.attrs ?? {}), requestId: first, lane: "request" } });
  return wakes;
}

/**
 * reply_to_request, from a mate's 1:1: the owner's answer to what their
 * mate asked them (a request waiting on its owner), or the asker's reply to
 * a question back. The owner's words reach their mate only; an asker's
 * reply is posted in the channel, as a person's would be.
 */
export const replyForAgent = mutation({
  args: { secret: v.string(), mateId: v.id("mates"), requestId: v.string(), answer: v.string() },
  handler: async (ctx, { secret, mateId, requestId, answer }) => {
    requireServerSecret(secret);
    const id = ctx.db.normalizeId("mateRequests", requestId);
    const req = id ? await ctx.db.get(id) : null;
    const mate = await ctx.db.get(mateId);
    if (!req || !mate) throw new ConvexError("No such request.");
    requireAllowed(mate);
    if (!req.open || req.state !== "input_required") throw new ConvexError(`This request is not waiting on an answer (${req.state}).`);
    const text = cleanText(answer, REQUEST_LIMITS.ANSWER_MAX, "An answer");
    if (!text) throw new ConvexError("Write the answer first.");
    if (req.waitingOn === "owner" && req.targetMateId === mate._id) {
      await resume(ctx, req, { id: userPrincipal(mate.organizationId, mate.ownerId), kind: "user" }, text, "owner");
      return { ok: true as const };
    }
    if (req.waitingOn === "asker" && req.askerMateId === mate._id) {
      const sender: Principal = { id: agentPrincipal(mate.organizationId, mate._id), kind: "agent" };
      const appended = await appendMessage(ctx, req.channelId, sender, text);
      await routeAppended(ctx, appended, text, mate.name, { closing: true });
      await resume(ctx, req, sender, text, "asker");
      return { ok: true as const };
    }
    throw new ConvexError("This request is not waiting on you.");
  },
});

// ---- what people see ------------------------------------------------------------------

export type RequestView = {
  requestId: Id<"mateRequests">;
  channelId: Id<"mateChannels">;
  question: string;
  state: RequestState;
  waitingOn: WaitingOn | null;
  /** The person asked, and the mate that answers for them. */
  person: string;
  mate: string;
  answer: string | null;
  outcome: string | null;
  /** The owner a request waits on has been in Casuro since it was put to them. */
  seen: boolean;
  createdAt: number;
  updatedAt: number;
};

async function view(ctx: Ctx, req: Req): Promise<RequestView> {
  const target = await ctx.db.get(req.targetMateId);
  return {
    requestId: req._id,
    channelId: req.channelId,
    question: req.question,
    state: req.state,
    waitingOn: req.waitingOn ?? null,
    person: await userName(ctx, req.targetUserId),
    mate: target?.name ?? "a mate",
    answer: req.answer ?? null,
    outcome: isOpen(req.state) ? null : outcomeLine(req),
    seen: req.waitingOn === "owner" && req.askedAt !== undefined && (target?.ownerSeenAt ?? 0) > req.askedAt,
    createdAt: req.createdAt,
    updatedAt: req.updatedAt,
  };
}

async function signedInUser(ctx: Ctx): Promise<Doc<"users"> | null> {
  const identity = await ctx.auth.getUserIdentity();
  if (!identity) return null;
  return await ctx.db
    .query("users")
    .withIndex("by_clerk_id", (q) => q.eq("clerkId", identity.subject))
    .first();
}

/** The requests a mate of the signed-in person sent, newest first: the progress cards in its chat. */
export const forMate = query({
  args: { mateId: v.id("mates"), limit: v.optional(v.number()) },
  handler: async (ctx, { mateId, limit }): Promise<RequestView[]> => {
    // The owner while still a member, as at every other mate door: someone
    // removed from the organization keeps no view of their former mate.
    if (!(await ownedMate(ctx, mateId))) return [];
    const rows = await ctx.db
      .query("mateRequests")
      .withIndex("by_asker_mate_time", (q) => q.eq("askerMateId", mateId))
      .order("desc")
      .take(Math.min(20, Math.max(1, limit ?? 5)));
    return await Promise.all(rows.map((r) => view(ctx, r)));
  },
});

/** Requests waiting on the signed-in person: their mates asked them something (the bell). */
export const waitingOnMe = query({
  args: { organizationId: v.id("organizations") },
  handler: async (ctx, { organizationId }) => {
    const user = await signedInUser(ctx);
    if (!user || !(await isActiveMember(ctx, organizationId, user._id))) return [];
    const rows = await ctx.db
      .query("mateRequests")
      .withIndex("by_target_user_open", (q) => q.eq("targetUserId", user._id).eq("open", true).eq("waitingOn", "owner"))
      .take(20);
    const out = [];
    for (const r of rows) {
      if (r.organizationId !== organizationId) continue;
      const mate = await ctx.db.get(r.targetMateId);
      out.push({
        requestId: r._id,
        mateId: r.targetMateId,
        mateName: mate?.name ?? "Your mate",
        from: await principalName(ctx, r.askerId),
        question: r.pendingQuestion ?? r.question,
        askedAt: r.askedAt ?? r.updatedAt,
      });
    }
    return out;
  },
});

/**
 * The owner answers what their mate asked them, from the card in the
 * sidebar (or the bell): as replying in their chat would, the answer goes
 * to their mate only, which is woken with it.
 */
export const answerAsOwner = mutation({
  args: { requestId: v.id("mateRequests"), answer: v.string() },
  handler: async (ctx, { requestId, answer }) => {
    const user = await signedInUser(ctx);
    const req = await ctx.db.get(requestId);
    if (!user || !req || req.targetUserId !== user._id || !(await isActiveMember(ctx, req.organizationId, user._id))) throw new ConvexError("This request is not for you.");
    if (!req.open || req.state !== "input_required" || req.waitingOn !== "owner") throw new ConvexError("This request is no longer waiting on you.");
    const text = cleanText(answer, REQUEST_LIMITS.ANSWER_MAX, "An answer");
    if (!text) throw new ConvexError("Write your answer first.");
    await resume(ctx, req, { id: userPrincipal(req.organizationId, user._id), kind: "user" }, text, "owner");
  },
});

/**
 * For an org admin (Settings > Mates): requests still open, the newest
 * final ones with how long they took, and wakes that could not be
 * delivered in the last week.
 */
export const adminOverview = query({
  args: { organizationId: v.id("organizations") },
  handler: async (ctx, { organizationId }) => {
    await requireOrganizationAdmin(ctx, organizationId);
    const rows = await ctx.db
      .query("mateRequests")
      .withIndex("by_org", (q) => q.eq("organizationId", organizationId))
      .order("desc")
      .take(200);
    const now = Date.now();
    const line = async (r: Req) => ({
      requestId: r._id,
      channelId: r.channelId,
      asker: await principalName(ctx, r.askerId),
      person: await userName(ctx, r.targetUserId),
      mate: await mateName(ctx, r.targetMateId),
      question: r.question.slice(0, 200),
      state: r.state,
      waitingOn: r.waitingOn ?? null,
      outcome: isOpen(r.state) ? null : outcomeLine(r).slice(0, 200),
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
      // Past its due time with its timer not yet fired: the sweep will close it.
      late: r.open && r.dueAt !== undefined && r.dueAt < now,
    });
    const open = await Promise.all(rows.filter((r) => r.open).slice(0, 20).map(line));
    const closed = rows.filter((r) => !r.open);
    const answered = closed.filter((r) => r.state === "completed");
    const minutes = answered.map((r) => (r.updatedAt - r.createdAt) / 60_000).sort((a, b) => a - b);
    const dead = await ctx.db
      .query("mateWakeDeliveries")
      .withIndex("by_org", (q) => q.eq("organizationId", organizationId))
      .order("desc")
      .take(300);
    const undelivered = dead.filter((d) => d.status === "dead" && d.createdAt > now - 7 * 24 * 3_600_000).slice(0, 10);
    return {
      open,
      recent: await Promise.all(closed.slice(0, 10).map(line)),
      counts: {
        open: rows.filter((r) => r.open).length,
        answered: answered.length,
        unanswered: closed.length - answered.length,
        medianMinutes: minutes.length ? Math.round(minutes[Math.floor(minutes.length / 2)]) : null,
      },
      undelivered: await Promise.all(
        undelivered.map(async (d) => ({
          deliveryId: d._id,
          mate: await mateName(ctx, d.mateId),
          type: d.signal.type,
          error: (d.lastError ?? "").slice(0, 160),
          attempts: d.attempts,
          createdAt: d.createdAt,
        })),
      ),
    };
  },
});
