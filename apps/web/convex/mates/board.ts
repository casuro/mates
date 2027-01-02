import { ConvexError, v } from "convex/values";
import { mutation, query, type MutationCtx, type QueryCtx } from "../_generated/server";
import type { Doc, Id } from "../_generated/dataModel";
import { BOARD_LIMITS, type AssigneeInput, type BoardColumn, type BoardPeople, type Card } from "../../src/lib/project-board";
import { walletStanding } from "../billing/credits";
import { isAdminRole, requireActiveMember } from "../lib/auth";
import { boardColumn, boardWho } from "../schema";
import { CARD_SIGNAL, addCard, clearWork, deleteCard, isMateJob, isWorkOpen, mateJobKey, outsideJobKey, ownWords, placeCard, readsNotes, setWork, whoIsAgent, whoIsMate, whoIsUser, whoReader, type CardDoc } from "./boardWork";
import { scheduleWake } from "./channelWake";
import { givenTo, noteGiven, type GivenCard } from "./boardGiven";
import { activeMember, isActiveMember } from "./index";
import { approvalKey } from "./outsideAgents";
import { askToSend, goesUnasked, onOutsideAnswer, sendQuietly } from "./outsideRing";
import { defaultProjectFor, requireProject, seesProject, type ProjectDoc } from "./projects";
import { reachableMate } from "./reach";
import { receivingMate } from "./requests";
import { PRODUCT_NAME } from "../lib/product";
import { isLocked } from "./locked";

// A project's board: what people do to its cards.
// The rows, and how a card's column follows its work, are boardWork.ts.
// Only the owner of a mate or an outside agent can start it: it runs in
// their chat, on their credits, with their approval.

type Ctx = QueryCtx | MutationCtx;

const OPEN_MAX = 300;
const DONE_SHOWN = 50;
const PEOPLE_MAX = 200;
const MATES_READ_MAX = 500;

// ---- reading ----------------------------------------------------------------------

/** Whether this person may read what a job on the card says: it runs in their own chat. */
const readsWork = (card: CardDoc, userId: Id<"users">): boolean => card.chatUserId === userId;

/** The cards of a board as one person may see them. The caller checks that they see the project. */
export async function listCardsFor(ctx: Ctx, project: ProjectDoc, userId: Id<"users">): Promise<Card[]> {
  const lane = async (column: BoardColumn, max: number) =>
    max > 0
      ? await ctx.db
          .query("mateBoardCards")
          .withIndex("by_project_column", (q) => q.eq("projectId", project._id).eq("column", column))
          .take(max)
      : [];
  const working = await lane("in_progress", OPEN_MAX);
  const review = await lane("in_review", OPEN_MAX - working.length);
  const todo = await lane("todo", OPEN_MAX - working.length - review.length);
  const cards = [...todo, ...working, ...review, ...(await lane("done", DONE_SHOWN))];
  const who = whoReader(ctx);
  return await Promise.all(
    cards.map(async (card): Promise<Card> => {
      const { work } = card;
      const mine = readsWork(card, userId);
      return {
        _id: card._id,
        projectId: card.projectId,
        title: card.title,
        ...(card.notes !== undefined && readsNotes(card, userId) ? { notes: card.notes } : {}),
        ...(ownWords(card, userId) ? {} : { othersWords: true as const }),
        column: card.column,
        rank: card.rank,
        creator: await who(card.creator),
        ...(card.assignee ? { assignee: await who(card.assignee) } : {}),
        ...(work
          ? {
              work: mine
                ? { ...work, ...(card.chatMateId && (await ctx.db.get(card.chatMateId)) ? { chat: { mateId: card.chatMateId } } : {}) }
                : { state: work.state, startedAt: work.startedAt, endedAt: work.endedAt },
            }
          : {}),
        ...(card.waitingUserId === userId ? { needsYou: true as const } : {}),
        createdAt: card.createdAt,
        updatedAt: card.updatedAt,
      };
    }),
  );
}

export const list = query({
  args: { projectId: v.id("mateProjects") },
  handler: async (ctx, { projectId }): Promise<{ cards: Card[] }> => {
    const project = await ctx.db.get(projectId);
    const user = project && (await activeMember(ctx, project.organizationId));
    if (!project || !user || !seesProject(project, user._id)) return { cards: [] };
    return { cards: await listCardsFor(ctx, project, user._id) };
  },
});

/** Whom a person may give a card to: every teammate, the mates they reach, and their own outside agents that are on. */
export async function peopleFor(ctx: Ctx, organizationId: Id<"organizations">, userId: Id<"users">): Promise<BoardPeople> {
  const memberships = await ctx.db
    .query("memberships")
    .withIndex("by_org_status", (q) => q.eq("orgId", organizationId).eq("status", "active"))
    .take(PEOPLE_MAX);
  const users = (await Promise.all(memberships.map((m) => ctx.db.get(m.userId)))).filter((u) => u !== null && u.deletedAt === undefined);
  const mates = await ctx.db
    .query("mates")
    .withIndex("by_org", (q) => q.eq("organizationId", organizationId))
    .take(MATES_READ_MAX);
  const reached = (await Promise.all(mates.map((mate) => reachableMate(ctx, { organizationId, ownerId: userId }, mate._id)))).filter((m) => m !== null);
  const agents = await ctx.db
    .query("mateOutsideAgents")
    .withIndex("by_org_owner", (q) => q.eq("organizationId", organizationId).eq("ownerId", userId))
    .take(PEOPLE_MAX);
  const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name);
  return {
    users: users.map((u) => whoIsUser(u!)).sort(byName),
    // Their own mates first.
    mates: await Promise.all(
      [...reached]
        .sort((a, b) => Number(b!.ownerId === userId) - Number(a!.ownerId === userId) || a!.name.localeCompare(b!.name))
        .slice(0, PEOPLE_MAX)
        .map((m) => whoIsMate(ctx, m!)),
    ),
    outside: agents.filter((a) => a.enabled).map((a) => ({ ...whoIsAgent(a), autoSend: a.autoSend === true })).sort(byName),
  };
}

export const people = query({
  args: { organizationId: v.id("organizations") },
  handler: async (ctx, { organizationId }): Promise<BoardPeople> => {
    const user = await activeMember(ctx, organizationId);
    return user ? await peopleFor(ctx, organizationId, user._id) : { users: [], mates: [], outside: [] };
  },
});

// ---- writing ----------------------------------------------------------------------

function titleFrom(text: string): string {
  const title = text.trim();
  if (!title || title.length > BOARD_LIMITS.TITLE_MAX) throw new ConvexError(`A card needs a title of up to ${BOARD_LIMITS.TITLE_MAX} characters.`);
  return title;
}

function notesFrom(text: string): string | undefined {
  const notes = text.trim();
  if (notes.length > BOARD_LIMITS.NOTES_MAX) throw new ConvexError(`Notes can be up to ${BOARD_LIMITS.NOTES_MAX} characters.`);
  return notes || undefined;
}

/** Who a card is given to, when this person may give it to them. */
async function assigneeFrom(ctx: Ctx, project: ProjectDoc, userId: Id<"users">, to: AssigneeInput): Promise<CardDoc["assignee"]> {
  const { organizationId } = project;
  if (to.kind === "user") {
    const id = ctx.db.normalizeId("users", to.id);
    if (id && (await isActiveMember(ctx, organizationId, id)) && seesProject(project, id)) return { kind: "user", id };
    throw new ConvexError(id && project.privateTo ? "Only you see this project, so nobody else can take a card in it." : "This person is not on your team.");
  }
  if (to.kind === "mate") {
    const id = ctx.db.normalizeId("mates", to.id);
    if (id && (await reachableMate(ctx, { organizationId, ownerId: userId }, id))) return { kind: "mate", id };
    throw new ConvexError("You cannot give a card to this mate.");
  }
  const id = ctx.db.normalizeId("mateOutsideAgents", to.id);
  const agent = id && (await ctx.db.get(id));
  if (agent?.enabled && agent.ownerId === userId && agent.organizationId === organizationId) return { kind: "outside", id: agent._id };
  throw new ConvexError("You cannot give a card to this agent.");
}

/** A board shows so many open cards; no person or mate adds one it could not show. */
function requireRoom(project: ProjectDoc, column: BoardColumn): void {
  const { todo, in_progress, in_review } = project.counts;
  if (column !== "done" && todo + in_progress + in_review >= OPEN_MAX) throw new ConvexError(`This board has ${OPEN_MAX} open cards, the most it shows. Finish or remove some first.`);
}

/** A new card, by a person or by their mate (`creator`). The caller checks that the person sees the project. */
export async function createCardFor(
  ctx: MutationCtx,
  a: { project: ProjectDoc; viewerId: Id<"users">; creator: CardDoc["creator"]; title: string; notes?: string; column?: BoardColumn; assignee?: AssigneeInput },
): Promise<Id<"mateBoardCards">> {
  if (a.project.archivedAt !== undefined) throw new ConvexError("This project is archived.");
  const column = a.column ?? "todo";
  requireRoom(a.project, column);
  const notes = notesFrom(a.notes ?? "");
  const card = await addCard(ctx, a.project, {
    title: titleFrom(a.title),
    ...(notes ? { notes } : {}),
    column,
    creator: a.creator,
    ...(a.assignee ? { assignee: await assigneeFrom(ctx, a.project, a.viewerId, a.assignee) } : {}),
    ...(a.creator.kind === "user" ? { wordsBy: a.viewerId } : {}),
    wordsFrom: a.viewerId,
  });
  await noteGiven(ctx, card, a.viewerId, card.assignee);
  return card._id;
}

/** The cards other people gave to the caller, the newest first: what the Mac app tells them of. */
export const givenToMe = query({
  args: { organizationId: v.id("organizations") },
  handler: async (ctx, { organizationId }): Promise<{ cards: GivenCard[] }> => {
    const user = await activeMember(ctx, organizationId);
    return { cards: user ? await givenTo(ctx, organizationId, user._id) : [] };
  },
});

/** The organization's default project, made if it has none yet. Safe to call at any time, by any active member. */
export const ensureDefault = mutation({
  args: { organizationId: v.id("organizations") },
  handler: async (ctx, { organizationId }): Promise<Id<"mateProjects">> => {
    const { user } = await requireActiveMember(ctx, organizationId);
    return (await defaultProjectFor(ctx, organizationId, user._id))._id;
  },
});

/** With no `projectId`, in the default project of `organizationId`. */
export const create = mutation({
  args: { projectId: v.optional(v.id("mateProjects")), organizationId: v.optional(v.id("organizations")), title: v.string(), notes: v.optional(v.string()), column: v.optional(boardColumn), assignee: v.optional(boardWho) },
  handler: async (ctx, { projectId, organizationId, ...card }): Promise<Id<"mateBoardCards">> => {
    const { project, user } = projectId ? await requireProject(ctx, projectId) : await inDefault(ctx, organizationId);
    return await createCardFor(ctx, { ...card, project, viewerId: user._id, creator: { kind: "user", id: user._id } });
  },
});

async function inDefault(ctx: MutationCtx, organizationId: Id<"organizations"> | undefined) {
  if (!organizationId) throw new ConvexError("Choose a project for this card.");
  const { user } = await requireActiveMember(ctx, organizationId);
  return { user, project: await defaultProjectFor(ctx, organizationId, user._id) };
}

async function requireCard(ctx: MutationCtx, cardId: Id<"mateBoardCards">) {
  const card = await ctx.db.get(cardId);
  if (!card) throw new ConvexError("This card is gone.");
  return { card, ...(await requireProject(ctx, card.projectId)) };
}

export const update = mutation({
  args: {
    cardId: v.id("mateBoardCards"),
    title: v.optional(v.string()),
    notes: v.optional(v.string()),
    assignee: v.optional(v.union(boardWho, v.null())),
    // Out of the default project or an Inbox only, where cards land that named none.
    projectId: v.optional(v.id("mateProjects")),
  },
  handler: async (ctx, { cardId, title, notes, assignee, projectId }): Promise<void> => {
    const { card, project, user } = await requireCard(ctx, cardId);
    if (notes !== undefined && !readsNotes(card, user._id)) throw new ConvexError("Only the person whose chat this came from can change its notes.");
    const newTitle = title === undefined ? card.title : titleFrom(title);
    const newNotes = notes === undefined ? card.notes : notesFrom(notes);
    const changed = newTitle !== card.title || newNotes !== card.notes;
    // Both sent, both are this person's words now; one alone, only if the rest was theirs.
    const theirs = card.wordsBy === user._id || (title !== undefined && notes !== undefined);
    const from = theirs || ownWords(card, user._id) ? user._id : undefined;
    if (changed) await ctx.db.patch(cardId, { title: newTitle, notes: newNotes, wordsBy: theirs ? user._id : undefined, wordsFrom: from, updatedAt: Date.now() });

    const to = projectId === undefined || projectId === card.projectId ? project : (await requireProject(ctx, projectId)).project;
    if (to._id !== project._id) {
      if (project.inboxOf === undefined && !project.isDefault) throw new ConvexError("Only a card in the default project or your Inbox can move to another project.");
      // The team's card stays in the team's sight.
      if (project.isDefault && to.privateTo !== undefined) throw new ConvexError("A card of the team can only move to a project the team sees.");
      if (to.organizationId !== project.organizationId || to.archivedAt !== undefined) throw new ConvexError("A card cannot move to this project.");
      requireRoom(to, card.column);
      await placeCard(ctx, (await ctx.db.get(cardId))!, { projectId: to._id, column: card.column });
    }

    if (assignee === undefined || (assignee?.kind === card.assignee?.kind && assignee?.id === card.assignee?.id)) return;
    if (!readsNotes(card, user._id)) throw new ConvexError("Only the person whose chat this came from can give it to someone else.");
    // A mate's job can be taken back by its owner; a task already with an outside agent runs to its end.
    if (isWorkOpen(card.work) && !(isMateJob(card) && readsWork(card, user._id))) throw new ConvexError("It is being worked on. Wait until it is done to give it to someone else.");
    const takenBack = isWorkOpen(card.work);
    const next = assignee ? await assigneeFrom(ctx, to, user._id, assignee) : undefined;
    // What the last one did stays with them.
    await clearWork(ctx, card);
    await ctx.db.patch(cardId, { assignee: next });
    await noteGiven(ctx, card, user._id, next);
    if (takenBack) await placeCard(ctx, (await ctx.db.get(cardId))!, { column: "todo" });
  },
});

export const move = mutation({
  args: { cardId: v.id("mateBoardCards"), column: boardColumn, beforeId: v.optional(v.id("mateBoardCards")), afterId: v.optional(v.id("mateBoardCards")) },
  handler: async (ctx, { cardId, ...to }): Promise<void> => {
    const { card, user } = await requireCard(ctx, cardId);
    // Someone who cannot start it still moves it, by hand.
    if (to.column === "in_progress" && card.column !== "in_progress" && isStartable(card) && (await whyNotStart(ctx, card, user)) === null) await startCard(ctx, card, user);
    await placeCard(ctx, (await ctx.db.get(cardId))!, to);
  },
});

/**
 * `quiet`: an outside agent's card whose outcome stays on it, waking no mate,
 * for a mate that lives in the desktop app and watches the card itself.
 * `words` is the text its owner said yes to there.
 */
export const start = mutation({
  args: { cardId: v.id("mateBoardCards"), quiet: v.optional(v.boolean()), words: v.optional(v.string()) },
  handler: async (ctx, { cardId, quiet, words }): Promise<void> => {
    const { card, user } = await requireCard(ctx, cardId);
    const why = await whyNotStart(ctx, card, user);
    if (why) throw new ConvexError(why);
    // Being worked on, or done: a second click starts nothing.
    if (!isStartable(card)) return;
    if (quiet) await startQuietly(ctx, card, user, words);
    else await startCard(ctx, card, user);
  },
});

export const remove = mutation({
  args: { cardId: v.id("mateBoardCards") },
  handler: async (ctx, { cardId }): Promise<void> => {
    const { card, user, membership } = await requireCard(ctx, cardId);
    const creatorMate = card.creator.kind === "mate" ? ctx.db.normalizeId("mates", card.creator.id) : null;
    const theirs = card.creator.id === user._id || card.chatUserId === user._id || (creatorMate !== null && (await ctx.db.get(creatorMate))?.ownerId === user._id);
    if (!theirs && !isAdminRole(membership.role)) throw new ConvexError("Only who made this card, or an admin, can remove it.");
    await deleteCard(ctx, card);
  },
});

// ---- starting a card ----------------------------------------------------------------

/** Given to a mate or an agent, and not begun, or failed and worth another try. */
const isStartable = (card: CardDoc): boolean =>
  card.assignee !== undefined && card.assignee.kind !== "user" && (card.work === undefined || card.work.state === "failed");

async function doerOf(ctx: Ctx, card: CardDoc): Promise<Doc<"mates"> | Doc<"mateOutsideAgents"> | null> {
  if (!card.assignee) return null;
  const id = card.assignee.kind === "mate" ? ctx.db.normalizeId("mates", card.assignee.id) : ctx.db.normalizeId("mateOutsideAgents", card.assignee.id);
  return id && (await ctx.db.get(id));
}

/** Why this person cannot start a card at all, or null when they can. */
async function whyNotStart(ctx: Ctx, card: CardDoc, user: Doc<"users">): Promise<string | null> {
  if (!card.assignee || card.assignee.kind === "user") return "Give it to a mate or an agent first.";
  const doer = await doerOf(ctx, card);
  if (!doer || doer.organizationId !== card.organizationId) return "Whoever had this card is gone. Give it to someone else.";
  if (doer.ownerId !== user._id) return `Only the owner of ${doer.name} can start this.`;
  if (!readsNotes(card, user._id)) return "Only the person whose chat this came from can start it.";
  if ((await ctx.db.get(card.projectId))?.archivedAt !== undefined) return "This project is archived.";
  return null;
}

/** All of what a card gives whoever does it. */
const textOf = (card: CardDoc): string => (card.notes ? `${card.title}\n\n${card.notes}` : card.title);

/** Sent only as its owner has seen it: every word theirs, or the very text they said yes to. */
async function startQuietly(ctx: MutationCtx, card: CardDoc, user: Doc<"users">, words: string | undefined): Promise<void> {
  if (card.assignee?.kind !== "outside") throw new ConvexError(`Only a card given to an agent outside ${PRODUCT_NAME} can be started this way.`);
  const agent = (await doerOf(ctx, card)) as Doc<"mateOutsideAgents">;
  if (!agent.enabled) throw new ConvexError(turnedOff(agent));
  const brief = textOf(card);
  if (words === undefined ? card.wordsBy !== user._id : words !== brief) throw new ConvexError("The card is not what you said yes to. Look at it again before it is sent.");
  const idempotencyKey = `card:${card._id}:${(card.starts ?? 0) + 1}`;
  await setWork(ctx, card, { state: "sent" }, { jobKey: outsideJobKey(undefined, idempotencyKey), chatUserId: user._id, chatMateId: undefined });
  await sendQuietly(ctx, { agent, brief, idempotencyKey });
}

const turnedOff = (agent: Doc<"mateOutsideAgents">): string => `${agent.name} is turned off. Turn it on in Settings > Agents.`;

/**
 * Hand a card to its mate or agent, by the paths a chat uses: the mate's
 * 1:1 is woken; an outside agent's task needs its owner's yes. Their own
 * start is that yes when every word on the card is theirs, or theirs and
 * their mates' for an agent they always allow; otherwise it waits for them
 * as any approval does.
 */
async function startCard(ctx: MutationCtx, card: CardDoc, user: Doc<"users">): Promise<void> {
  const text = textOf(card);
  if (card.assignee?.kind === "mate") {
    const mate = (await doerOf(ctx, card)) as Doc<"mates">;
    const org = await ctx.db.get(card.organizationId);
    const standing = org && (await walletStanding(ctx, org, user._id));
    if (!standing?.canSpend) throw new ConvexError(standing?.blockedReason ?? "You are out of credits.");
    const jobKey = mateJobKey(card);
    await setWork(ctx, card, { state: "sent" }, { jobKey, chatUserId: user._id, chatMateId: mate._id });
    await scheduleWake(ctx, {
      mateId: mate._id,
      conversationId: mate._id,
      signal: {
        type: CARD_SIGNAL,
        body: text,
        attributes: { cardId: card._id, projectName: (await ctx.db.get(card.projectId))?.name ?? "", words: card.wordsBy === user._id ? "owner" : "others" },
        idempotencyKey: jobKey,
      },
    });
    return;
  }
  const agent = (await doerOf(ctx, card)) as Doc<"mateOutsideAgents">;
  if (!agent.enabled) throw new ConvexError(turnedOff(agent));
  const mate = await chatMateFor(ctx, card, user);
  if (!mate) throw new ConvexError("Make a mate first: the result comes back to its chat.");
  const agreed = card.wordsBy === user._id || (await goesUnasked(ctx, agent, card));
  const asked = await askToSend(ctx, { mate, agent, task: text, quiet: true, approved: agreed });
  if (!asked.ok) throw new ConvexError(asked.reason);
  if (asked.repeat) throw new ConvexError("The same task already waits for your yes.");
  await setWork(
    ctx,
    card,
    { state: "waiting_ok", approvalId: asked.approvalId },
    { jobKey: outsideJobKey(mate._id, approvalKey(asked.approvalId)), chatUserId: user._id, chatMateId: mate._id },
  );
  if (agreed) await onOutsideAnswer(ctx, (await ctx.db.get(asked.approvalId))!, "approved");
}

/** The person's mate whose chat an outside agent's result comes back to: the card's own, else the one they use. */
async function chatMateFor(ctx: Ctx, card: CardDoc, user: Doc<"users">): Promise<Doc<"mates"> | null> {
  const maker = card.creator.kind === "mate" ? ctx.db.normalizeId("mates", card.creator.id) : null;
  const made = maker && (await ctx.db.get(maker));
  if (made && made.ownerId === user._id && made.organizationId === card.organizationId) return made;
  return (
    (await receivingMate(ctx, card.organizationId, user._id)) ??
    (
      await ctx.db
        .query("mates")
        .withIndex("by_org_owner", (q) => q.eq("organizationId", card.organizationId).eq("ownerId", user._id))
        .collect()
    ).find((mate) => !isLocked(mate)) ??
    null
  );
}

// ---- for a mate (boardTools.ts) --------------------------------------------------------

/**
 * A mate changes a card its owner sees. On its own card the column says how
 * the work is going, and `result` is what came of it, what it needs, or why
 * not. Any other card it only moves, and never starts.
 */
export async function updateCardFor(
  ctx: MutationCtx,
  a: { cardId: string; mateId: Id<"mates">; viewerId: Id<"users">; notes?: string; column?: BoardColumn; result?: string },
): Promise<void> {
  const id = ctx.db.normalizeId("mateBoardCards", a.cardId);
  const found = id && (await ctx.db.get(id));
  const project = found && (await ctx.db.get(found.projectId));
  const mate = await ctx.db.get(a.mateId);
  if (!found || !project || !mate || mate.ownerId !== a.viewerId || mate.organizationId !== found.organizationId || !seesProject(project, a.viewerId)) {
    throw new ConvexError("There is no such card.");
  }
  let card = found;
  if (a.notes !== undefined) {
    if (!readsNotes(card, a.viewerId)) throw new ConvexError("These notes are someone else's.");
    await ctx.db.patch(card._id, { notes: notesFrom(a.notes), wordsBy: undefined, wordsFrom: ownWords(card, a.viewerId) ? a.viewerId : undefined, updatedAt: Date.now() });
    card = (await ctx.db.get(card._id))!;
  }
  const text = notesFrom(a.result ?? "");
  const own = card.assignee?.kind === "mate" && card.assignee.id === a.mateId;
  if (!own) {
    if (text) throw new ConvexError("Only a card given to you takes a result.");
    if (a.column && a.column !== card.column) await placeCard(ctx, card, { column: a.column });
    return;
  }
  const column = a.column ?? (text ? "done" : undefined);
  if (!column) return;
  if (!readsNotes(card, a.viewerId)) throw new ConvexError("This card came from someone else's chat, so it is not yours to do.");
  // Picked up in the chat, with no start before it: the job begins here.
  const job = card.jobKey && card.chatMateId === a.mateId ? undefined : { jobKey: mateJobKey(card), chatUserId: a.viewerId, chatMateId: a.mateId };
  if (column === "in_progress") await setWork(ctx, card, { state: "working" }, job);
  else if (column === "in_review") await setWork(ctx, card, { state: "needs_you", question: text }, job);
  else if (column === "done") await setWork(ctx, card, { state: "done", result: text }, job);
  else if (text) await setWork(ctx, card, { state: "failed", reason: text }, job);
  else {
    await clearWork(ctx, card);
    await placeCard(ctx, (await ctx.db.get(card._id))!, { column: "todo" });
  }
}
