import { ConvexError, v } from "convex/values";
import { mutation, query, type MutationCtx, type QueryCtx } from "../_generated/server";
import type { Doc, Id } from "../_generated/dataModel";
import { OUTSIDE_KINDS, type OutsideKind } from "../lib/outsideKinds";
import { requireServerSecret } from "../lib/serverSecret";
import { BOARD_COLUMNS, type AssigneeInput, type BoardColumn, type BoardPeople, type Project } from "../../src/lib/project-board";
import { createCardFor, listCardsFor, peopleFor, updateCardFor } from "./board";
import { isActiveMember } from "./index";
import { defaultOf, defaultProjectFor, projectNamed, projectsSeenBy } from "./projects";
import { requireAllowed } from "./locked";

// A mate's side of the project boards: what its
// board tools in Flue call. A mate sees and does what its owner could, and
// is shown on a card as itself. A refusal is a ConvexError with a sentence
// the mate reads.

/** What one listing hands the model: it is paid for by the token. */
const LIST_MAX = 60;
const NOTES_SHOWN = 300;
const RESULT_SHOWN = 300;

const column = v.union(v.literal("todo"), v.literal("in_progress"), v.literal("in_review"), v.literal("done"));

const cut = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max - 3).trimEnd()}...` : text);
const quoted = (names: string[]): string => names.map((name) => `"${name}"`).join(", ") || "none";

/** The mate, once its secret holds and its owner is still an active member. */
export async function mateOf(ctx: QueryCtx | MutationCtx, secret: string, mateId: Id<"mates">): Promise<Doc<"mates">> {
  requireServerSecret(secret);
  const mate = await ctx.db.get(mateId);
  if (!mate || !(await isActiveMember(ctx, mate.organizationId, mate.ownerId))) throw new ConvexError("Your owner is no longer in the organization.");
  requireAllowed(mate);
  return mate;
}

/** The project of that name among the owner's, or a refusal that lists them. */
async function projectCalled(ctx: QueryCtx | MutationCtx, mate: Doc<"mates">, name: string): Promise<Doc<"mateProjects">> {
  const project = await projectNamed(ctx, mate.organizationId, mate.ownerId, name);
  if (project) return project;
  const seen = await projectsSeenBy(ctx, mate.organizationId, mate.ownerId);
  throw new ConvexError(`No single project is called "${name}". Projects: ${quoted(seen.map((p) => p.name))}.`);
}

/** Whom a name means, among those the owner may give a card to; "me" is the mate itself. */
export function assigneeNamed(people: BoardPeople, mateId: string, name: string): AssigneeInput {
  const wanted = name.trim().toLowerCase();
  if (wanted === "me") return { kind: "mate", id: mateId };
  const all = [...people.users, ...people.mates, ...people.outside];
  const full = all.filter((who) => who.name.toLowerCase() === wanted);
  // A first name will do when only one person or agent has it.
  const found = full.length ? full : all.filter((who) => who.name.toLowerCase().split(/\s+/)[0] === wanted);
  if (found.length === 1) return { kind: found[0].kind, id: found[0].id };
  if (found.length) throw new ConvexError(`"${name}" could be ${quoted(found.map((who) => who.name))}. Use the full name, or leave assignee out and say so to your owner.`);
  throw new ConvexError(`Nobody your owner can give a card to is called "${name}". They can give one to: ${quoted(all.slice(0, 40).map((who) => who.name))}.`);
}

export type ProjectLine = { name: string; visibility: Project["visibility"]; default?: true };

/** project_list */
export const projects = query({
  args: { secret: v.string(), mateId: v.id("mates") },
  handler: async (ctx, { secret, mateId }): Promise<ProjectLine[]> => {
    const mate = await mateOf(ctx, secret, mateId);
    const seen = await projectsSeenBy(ctx, mate.organizationId, mate.ownerId);
    return seen.map(({ name, privateTo, isDefault }) => ({ name, visibility: privateTo === undefined ? "team" : "me", ...(isDefault ? { default: true as const } : {}) }));
  },
});

export type CardLine = {
  card: string;
  title: string;
  column: BoardColumn;
  by: string;
  assignee?: string;
  notes?: string;
  work?: string;
  question?: string;
  reason?: string;
  result?: string;
};

/** Whether a card is with an outside agent that nothing wakes. */
const looksItself = (who?: { agentKind?: OutsideKind }): boolean => !!who?.agentKind && OUTSIDE_KINDS[who.agentKind].wake === null;

/** board_list: the cards of a project, or of the default one, lane by lane, long texts cut. */
export const list = query({
  args: { secret: v.string(), mateId: v.id("mates"), project: v.optional(v.string()), column: v.optional(column) },
  handler: async (ctx, { secret, mateId, project: name, column: only }): Promise<{ project: string; cards: CardLine[]; more: number }> => {
    const mate = await mateOf(ctx, secret, mateId);
    const project = name?.trim() ? await projectCalled(ctx, mate, name) : await defaultOf(ctx, mate.organizationId);
    // Nobody has needed it yet.
    if (!project) return { project: "Default", cards: [], more: 0 };
    const all = await listCardsFor(ctx, project, mate.ownerId);
    const lanes = BOARD_COLUMNS.filter((lane) => !only || lane === only);
    const wanted = lanes.flatMap((lane) => all.filter((card) => card.column === lane));
    const cards = wanted.slice(0, LIST_MAX).map((card): CardLine => {
      const { work } = card;
      return {
        card: card._id,
        title: card.title,
        column: card.column,
        by: card.creator.name,
        ...(card.assignee ? { assignee: card.assignee.name } : {}),
        ...(card.notes ? { notes: cut(card.notes, NOTES_SHOWN) } : {}),
        ...(work ? { work: work.state === "sent" && looksItself(card.assignee) ? "sent, not taken yet: it looks for tasks only on its own schedule" : work.state } : {}),
        ...(work?.question ? { question: cut(work.question, NOTES_SHOWN) } : {}),
        ...(work?.reason ? { reason: cut(work.reason, NOTES_SHOWN) } : {}),
        ...(work?.result ? { result: cut(work.result, RESULT_SHOWN) } : {}),
      };
    });
    return { project: project.name, cards, more: wanted.length - cards.length };
  },
});

/** board_add_card: made by the mate. With no project it goes to the default one. */
export const addCard = mutation({
  args: {
    secret: v.string(),
    mateId: v.id("mates"),
    title: v.string(),
    notes: v.optional(v.string()),
    assignee: v.optional(v.string()),
    project: v.optional(v.string()),
  },
  handler: async (ctx, { secret, mateId, title, notes, assignee, project: name }): Promise<{ card: string; project: string }> => {
    const mate = await mateOf(ctx, secret, mateId);
    const project = name?.trim() ? await projectCalled(ctx, mate, name) : await defaultProjectFor(ctx, mate.organizationId, mate.ownerId);
    const given = assignee?.trim() ? assigneeNamed(await peopleFor(ctx, mate.organizationId, mate.ownerId), mateId, assignee) : undefined;
    const card = await createCardFor(ctx, {
      project,
      viewerId: mate.ownerId,
      creator: { kind: "mate", id: mateId },
      title,
      ...(notes ? { notes } : {}),
      ...(given ? { assignee: given } : {}),
    });
    return { card, project: project.name };
  },
});

/** board_update_card: move a card, change its notes, or close the mate's own with its result. */
export const updateCard = mutation({
  args: {
    secret: v.string(),
    mateId: v.id("mates"),
    card: v.string(),
    column: v.optional(column),
    notes: v.optional(v.string()),
    result: v.optional(v.string()),
  },
  handler: async (ctx, { secret, mateId, card, ...change }): Promise<void> => {
    const mate = await mateOf(ctx, secret, mateId);
    if (change.column === undefined && change.notes === undefined && change.result === undefined) throw new ConvexError("Say what to change: column, notes or result.");
    await updateCardFor(ctx, { cardId: card, mateId, viewerId: mate.ownerId, ...change });
  },
});
