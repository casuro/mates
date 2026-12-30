import { v } from "convex/values";
import { internalMutation, type MutationCtx, type QueryCtx } from "../_generated/server";
import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { shapeOf } from "../lib/agentLooks";
import { avatarOf } from "../lib/mateAvatar";
import { BOARD_LIMITS, type BoardColumn, type Who, type WorkState } from "../../src/lib/project-board";

// The cards of a project's board, as rows. Every
// card is written here, so the lane counts hold, and `setWork` alone decides
// a card's column from its work. A job (an outside agent's task, a mate's
// wake) calls in from the place its own state changes, in that transaction.

type Ctx = QueryCtx | MutationCtx;
export type CardDoc = Doc<"mateBoardCards">;
type Work = NonNullable<CardDoc["work"]>;
type WhoRef = CardDoc["creator"];

/** The space left between two cards, and what a rank is always above. */
const STEP = 1024;
const LOWEST_RANK = -Number.MAX_VALUE;
/** The cards moved up at once when no number is left between two. */
const RESPACE_MAX = 1000;
const SWEEP_BATCH = 100;
/** A mate silent in its chat for this long, with a card still open, has stopped working on it. */
export const SILENT_MS = 30 * 60 * 1000;
/** The mate's latest model calls looked through for one in its 1:1: some are a channel's. */
const CALLS_READ_MAX = 50;

const COLUMN_OF: Record<WorkState, BoardColumn> = {
  waiting_ok: "todo",
  sent: "todo",
  working: "in_progress",
  needs_you: "in_review",
  done: "done",
  failed: "todo",
};

/** Whether a mate or an agent has the card now, so it cannot be started or given away. */
export const isWorkOpen = (work: Pick<Work, "state"> | undefined): boolean => work !== undefined && work.state !== "done" && work.state !== "failed";

/**
 * Whether a card's words are this person's to read, and so its job theirs to
 * give or take: always, unless it began in someone else's chat.
 */
export const readsNotes = (card: CardDoc, userId: Id<"users">): boolean => !card.fromChat || card.chatUserId === userId;

/** Whether nobody but this person and their own mates wrote the card: only then may it go to an agent unasked. */
export const ownWords = (card: CardDoc, userId: Id<"users">): boolean => card.wordsBy === userId || card.wordsFrom === userId;

// ---- names ------------------------------------------------------------------------

/** Reads who a card names, each once. Someone gone still has a name to show. */
export function whoReader(ctx: Ctx): (who: WhoRef) => Promise<Who> {
  const read = new Map<string, Promise<Who>>();
  return (who) => {
    const key = `${who.kind}:${who.id}`;
    const known = read.get(key) ?? readWho(ctx, who);
    read.set(key, known);
    return known;
  };
}

async function readWho(ctx: Ctx, { kind, id }: WhoRef): Promise<Who> {
  if (kind === "user") {
    const userId = ctx.db.normalizeId("users", id);
    const user = userId && (await ctx.db.get(userId));
    return user && user.deletedAt === undefined ? whoIsUser(user) : { kind, id, name: "Someone who left" };
  }
  if (kind === "mate") {
    const mateId = ctx.db.normalizeId("mates", id);
    const mate = mateId && (await ctx.db.get(mateId));
    return mate ? await whoIsMate(ctx, mate) : { kind, id, name: "A removed mate" };
  }
  const agentId = ctx.db.normalizeId("mateOutsideAgents", id);
  const agent = agentId && (await ctx.db.get(agentId));
  return agent ? whoIsAgent(agent) : { kind, id, name: "A removed agent" };
}

export function whoIsUser(user: Doc<"users">): Who {
  const name = [user.firstName, user.lastName].filter(Boolean).join(" ").trim() || user.email;
  return { kind: "user", id: user._id, name, ...(user.imageUrl ? { imageUrl: user.imageUrl } : {}) };
}
export const whoIsMate = async (ctx: Ctx, mate: Doc<"mates">): Promise<Who> => ({
  kind: "mate",
  id: mate._id,
  name: mate.name,
  character: shapeOf(mate),
  avatar: await avatarOf(ctx, mate),
});
export const whoIsAgent = (agent: Doc<"mateOutsideAgents">): Who => ({ kind: "outside", id: agent._id, name: agent.name, agentKind: agent.kind });

// ---- rows -------------------------------------------------------------------------

/** Count a card out of one lane and into another, and mark the project as active. */
async function count(ctx: MutationCtx, projectId: Id<"mateProjects">, change: { from?: BoardColumn; to?: BoardColumn }): Promise<void> {
  const project = await ctx.db.get(projectId);
  if (!project) return;
  const counts = { ...project.counts };
  if (change.from) counts[change.from] = Math.max(0, counts[change.from] - 1);
  if (change.to) counts[change.to] += 1;
  await ctx.db.patch(projectId, { counts, activityAt: Date.now() });
}

/** The nearest card above (or below) a rank in a lane, leaving out the one being moved. */
async function nextCard(ctx: MutationCtx, lane: { projectId: Id<"mateProjects">; column: BoardColumn }, side: "above" | "below", rank: number, except?: Id<"mateBoardCards">) {
  const near = await ctx.db
    .query("mateBoardCards")
    .withIndex("by_project_column", (q) => {
      const inLane = q.eq("projectId", lane.projectId).eq("column", lane.column);
      return side === "above" ? inLane.lt("rank", rank) : inLane.gt("rank", rank);
    })
    .order(side === "above" ? "desc" : "asc")
    .take(2);
  return near.find((card) => card._id !== except) ?? null;
}

/**
 * The rank for a card between two others, either of which may be missing;
 * with neither, the top of the lane. When no number is left between them,
 * the cards above are moved up to make room.
 */
async function rankBetween(ctx: MutationCtx, lane: { projectId: Id<"mateProjects">; column: BoardColumn }, above: CardDoc | null, below: CardDoc | null, except?: Id<"mateBoardCards">): Promise<number> {
  if (!above && !below) below = await nextCard(ctx, lane, "below", LOWEST_RANK, except);
  if (!below) return above ? above.rank + STEP : 0;
  if (!above) return below.rank - STEP;
  const middle = above.rank + (below.rank - above.rank) / 2;
  if (middle > above.rank && middle < below.rank) return middle;
  const over = await ctx.db
    .query("mateBoardCards")
    .withIndex("by_project_column", (q) => q.eq("projectId", lane.projectId).eq("column", lane.column).lte("rank", above.rank))
    .order("desc")
    .take(RESPACE_MAX);
  let rank = below.rank - STEP;
  for (const card of over) if (card._id !== except) await ctx.db.patch(card._id, { rank: (rank -= STEP) });
  return below.rank - STEP;
}

/** A new card, on top of its lane. */
export async function addCard(
  ctx: MutationCtx,
  project: Doc<"mateProjects">,
  card: Pick<CardDoc, "title" | "notes" | "column" | "creator" | "assignee" | "wordsBy" | "wordsFrom" | "fromChat">,
): Promise<CardDoc> {
  const now = Date.now();
  const id = await ctx.db.insert("mateBoardCards", {
    ...card,
    organizationId: project.organizationId,
    projectId: project._id,
    rank: await rankBetween(ctx, { projectId: project._id, column: card.column }, null, null),
    createdAt: now,
    updatedAt: now,
  });
  await count(ctx, project._id, { to: card.column });
  return (await ctx.db.get(id))!;
}

/**
 * Put a card in a lane, between the cards named: `beforeId` is the one it
 * goes above, `afterId` the one it goes under. A neighbour that has since
 * left the lane is ignored; with none, it goes on top, or stays where it is
 * when it is in that lane already.
 */
export async function placeCard(
  ctx: MutationCtx,
  card: CardDoc,
  to: { projectId?: Id<"mateProjects">; column: BoardColumn; beforeId?: Id<"mateBoardCards">; afterId?: Id<"mateBoardCards"> },
): Promise<void> {
  const lane = { projectId: to.projectId ?? card.projectId, column: to.column };
  const inLane = async (id?: Id<"mateBoardCards">) => {
    const near = id && id !== card._id ? await ctx.db.get(id) : null;
    return near?.projectId === lane.projectId && near.column === lane.column ? near : null;
  };
  let below = await inLane(to.beforeId);
  let above = await inLane(to.afterId);
  const stays = lane.projectId === card.projectId && lane.column === card.column;
  if (!above && !below && stays) return;
  // What the person saw may be old: a card put between them since stays on
  // the other side of the one it is dropped against.
  if (below) above = await nextCard(ctx, lane, "above", below.rank, card._id);
  else if (above) below = await nextCard(ctx, lane, "below", above.rank, card._id);
  const from = { projectId: card.projectId, column: card.column };
  const rank = await rankBetween(ctx, lane, above, below, card._id);
  await ctx.db.patch(card._id, { ...lane, rank, updatedAt: Date.now() });
  if (!stays) {
    await count(ctx, from.projectId, { from: from.column });
    await count(ctx, lane.projectId, { to: lane.column });
  }
}

export async function deleteCard(ctx: MutationCtx, card: CardDoc): Promise<void> {
  await ctx.db.delete(card._id);
  await count(ctx, card.projectId, { from: card.column });
}

// ---- work -------------------------------------------------------------------------

/** A job a card is given: its key, whose it is, and the mate in whose 1:1 with them it runs; undefined when it runs in none. */
export type Job = { jobKey: string; chatUserId: Id<"users">; chatMateId: Id<"mates"> | undefined };

/**
 * The one place a card's column follows its work. A new state moves the card
 * to that state's lane; the same state again leaves it where a person put it.
 */
export async function setWork(
  ctx: MutationCtx,
  card: CardDoc,
  next: { state: WorkState } & Partial<Pick<Work, "question" | "reason" | "result" | "approvalId" | "startedAt">>,
  job?: Job,
): Promise<void> {
  const now = Date.now();
  const { state } = next;
  const open = isWorkOpen(next);
  const startedAt = next.startedAt ?? (job ? undefined : card.work?.startedAt) ?? (state === "working" ? now : undefined);
  const work: Work = {
    state,
    ...(startedAt !== undefined ? { startedAt } : {}),
    ...(open ? {} : { endedAt: now }),
    ...(next.question !== undefined ? { question: next.question } : {}),
    ...(next.reason !== undefined ? { reason: next.reason } : {}),
    ...(next.result !== undefined ? { result: next.result } : {}),
    ...(next.approvalId !== undefined ? { approvalId: next.approvalId } : {}),
  };
  const on = job ?? card;
  const moves = job !== undefined || state !== card.work?.state;
  await ctx.db.patch(card._id, {
    work,
    ...(job ? { ...job, starts: (card.starts ?? 0) + 1 } : {}),
    openMateId: open ? on.chatMateId : undefined,
    waitingUserId: state === "waiting_ok" || state === "needs_you" ? on.chatUserId : undefined,
    updatedAt: now,
  });
  if (moves) await placeCard(ctx, (await ctx.db.get(card._id))!, { column: COLUMN_OF[state] });
  if (moves && state === "working" && isMateJob(on)) await ctx.scheduler.runAfter(SILENT_MS, internal.mates.boardWork.unfinished, { cardId: card._id, jobKey: on.jobKey! });
}

/** Take the work off a card: it is nobody's job until it is started again. */
export async function clearWork(ctx: MutationCtx, card: CardDoc): Promise<void> {
  await ctx.db.patch(card._id, { work: undefined, jobKey: undefined, openMateId: undefined, waitingUserId: undefined, updatedAt: Date.now() });
}

/** The card a job is on; null when it was removed since, which makes no other. */
async function cardOf(ctx: MutationCtx, jobKey: string): Promise<CardDoc | null> {
  return await ctx.db
    .query("mateBoardCards")
    .withIndex("by_job", (q) => q.eq("jobKey", jobKey))
    .first();
}

// ---- an outside agent's job (outsideAgents.ts, outsideRing.ts) --------------------------

/** What an outside task's card is found by: the key its approval, or a quiet start, gives it. */
export const outsideJobKey = (mateId: Id<"mates"> | undefined, idempotencyKey: string): string => `outside:${mateId ?? "none"}:${idempotencyKey}`;

/** An outside task moved: its card follows. */
export async function outsideMoved(ctx: MutationCtx, task: Doc<"mateOutsideTasks">): Promise<void> {
  const card = await cardOf(ctx, outsideJobKey(task.mateId, task.idempotencyKey));
  if (!card) return;
  const result = task.result !== undefined ? { result: task.result } : {};
  if (task.state === "submitted") await setWork(ctx, card, { state: "sent" });
  else if (task.state === "working") await setWork(ctx, card, { state: "working", startedAt: task.claimedAt });
  else if (task.state === "completed") await setWork(ctx, card, { state: "done", ...result });
  else {
    const reason = task.reason ?? (task.state === "canceled" ? "Canceled" : task.state === "rejected" ? "The agent turned it down" : "The agent could not do it");
    await setWork(ctx, card, { state: "failed", reason, ...result });
  }
}

/** The owner did not say yes to an outside task: its card failed, and nothing was sent. */
export async function outsideNotSent(ctx: MutationCtx, jobKey: string, outcome: "denied" | "expired"): Promise<void> {
  const card = await cardOf(ctx, jobKey);
  if (card?.work?.state !== "waiting_ok") return;
  await setWork(ctx, card, { state: "failed", reason: outcome === "denied" ? "You said no, so nothing was sent" : "Not answered within a day, so nothing was sent" });
}

// ---- a mate's own card (board.ts start, wakeOutbox.ts) --------------------------------

const MATE_JOB = "card:";
/** The key of a card's next job with a mate, new at each start. */
export const mateJobKey = (card: CardDoc): string => `${MATE_JOB}${card._id}:${(card.starts ?? 0) + 1}`;
/** A mate's own job, not an outside agent's, which has timers of its own (outsideRing.ts). */
export const isMateJob = ({ jobKey }: { jobKey?: string }): boolean => jobKey?.startsWith(MATE_JOB) ?? false;

/** The signal a card wakes its mate's 1:1 with. */
export const CARD_SIGNAL = "board.card";

/** The outbox delivered a card's wake, or gave up on it. The wake's key is the card's job. */
export async function cardWakeSettled(ctx: MutationCtx, jobKey: string, delivered: boolean): Promise<void> {
  const card = await cardOf(ctx, jobKey);
  if (card?.work?.state !== "sent") return;
  if (!delivered) return await setWork(ctx, card, { state: "failed", reason: "Your mate could not be reached" });
  await setWork(ctx, card, { state: "working" });
}

/** When a mate last called a model in its 1:1, since a time: the cost ledger has a row as each call starts. */
async function lastHeard(ctx: MutationCtx, card: CardDoc, since: number): Promise<number | null> {
  const mateId = card.chatMateId;
  if (!mateId) return null;
  const calls = await ctx.db
    .query("aiCostEvents")
    .withIndex("by_org_subject", (q) => q.eq("organizationId", card.organizationId).eq("subjectType", "mate").eq("subjectId", mateId).gt("occurredAt", since))
    .order("desc")
    .take(CALLS_READ_MAX);
  return calls.find((call) => call.correlationId === mateId)?.occurredAt ?? null;
}

/**
 * Whether a mate still works on its card. While it is heard from, it is
 * looked at again later, however long the job is; once silent, the card
 * failed. A mate that closes it after that still does (board.ts).
 */
export const unfinished = internalMutation({
  args: { cardId: v.id("mateBoardCards"), jobKey: v.string() },
  handler: async (ctx, { cardId, jobKey }): Promise<void> => {
    const card = await ctx.db.get(cardId);
    if (card?.jobKey !== jobKey || card.work?.state !== "working") return;
    const heard = await lastHeard(ctx, card, Date.now() - SILENT_MS);
    if (heard === null) return await setWork(ctx, card, { state: "failed", reason: "The mate stopped before finishing it" });
    await ctx.scheduler.runAt(heard + SILENT_MS, internal.mates.boardWork.unfinished, { cardId, jobKey });
  },
});

// ---- people, mates and jobs born in a chat ------------------------------------------------

/** The card of a job asked for in a chat: titled after it, its words kept to the person who asked. */
export async function addJobCard(ctx: MutationCtx, project: Doc<"mateProjects">, a: { title: string; notes: string; creator: WhoRef; assignee: WhoRef; ownerId: Id<"users"> }): Promise<CardDoc> {
  return await addCard(ctx, project, {
    title: a.title.slice(0, BOARD_LIMITS.TITLE_MAX),
    notes: a.notes,
    column: "todo",
    creator: a.creator,
    assignee: a.assignee,
    wordsFrom: a.ownerId,
    fromChat: true,
  });
}

/** A mate was removed (index.ts removeMateRecords): what it was doing stops, and its cards stay. */
export const mateGone = internalMutation({
  args: { mateId: v.id("mates") },
  handler: async (ctx, { mateId }): Promise<void> => {
    const cards = await ctx.db
      .query("mateBoardCards")
      .withIndex("by_open_mate", (q) => q.eq("openMateId", mateId))
      .take(SWEEP_BATCH);
    for (const card of cards) await setWork(ctx, card, { state: "failed", reason: "The mate was removed" });
    if (cards.length === SWEEP_BATCH) await ctx.scheduler.runAfter(0, internal.mates.boardWork.mateGone, { mateId });
  },
});

/**
 * A person left a team by deleting their account: their own projects go with
 * their cards, and on the team's cards what came from their chats goes. A
 * batch at a time.
 */
export const personGone = internalMutation({
  args: { organizationId: v.id("organizations"), userId: v.id("users") },
  handler: async (ctx, { organizationId, userId }): Promise<void> => {
    const again = () => ctx.scheduler.runAfter(0, internal.mates.boardWork.personGone, { organizationId, userId });
    const project = await ctx.db
      .query("mateProjects")
      .withIndex("by_org_private", (q) => q.eq("organizationId", organizationId).eq("privateTo", userId))
      .first();
    if (project) {
      const cards = await ctx.db
        .query("mateBoardCards")
        .withIndex("by_project_column", (q) => q.eq("projectId", project._id))
        .take(SWEEP_BATCH);
      for (const card of cards) await ctx.db.delete(card._id);
      if (cards.length < SWEEP_BATCH) await ctx.db.delete(project._id);
      await again();
      return;
    }
    const cards = await ctx.db
      .query("mateBoardCards")
      .withIndex("by_org_chat_user", (q) => q.eq("organizationId", organizationId).eq("chatUserId", userId))
      .take(SWEEP_BATCH);
    for (const card of cards) {
      if (isWorkOpen(card.work)) await setWork(ctx, card, { state: "failed" });
      const { state, startedAt, endedAt } = (await ctx.db.get(card._id))!.work ?? {};
      await ctx.db.patch(card._id, {
        work: state && { state, ...(startedAt !== undefined ? { startedAt } : {}), ...(endedAt !== undefined ? { endedAt } : {}) },
        ...(card.fromChat ? { notes: undefined, fromChat: undefined } : {}),
        chatUserId: undefined,
        chatMateId: undefined,
        jobKey: undefined,
      });
    }
    if (cards.length === SWEEP_BATCH) await again();
  },
});
