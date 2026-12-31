import { laneCards, matchesSearch } from "../../../web/src/lib/board-view";
import { BOARD_COLUMNS, type BoardColumn, type BoardPeople, type Card, type Project } from "../../../web/src/lib/project-board";

// A project's board on the phone: one column at a time. What a card says and
// who may start it are the web's own rules (apps/web/src/lib/board-view.ts);
// what only the phone decides is here. Pure; tests/mobile-projects.test.mjs.

export { COLUMN_LABEL, age, handOver, laneCards, matchesSearch, meFirst, ranFor, stateLine, whoKey } from "../../../web/src/lib/board-view";
export {
  BOARD_COLUMNS,
  BOARD_LIMITS,
  type AssigneeInput,
  type BoardColumn,
  type BoardPeople,
  type BoardVisibility,
  type Card,
  type Project,
  type Who,
} from "../../../web/src/lib/project-board";

/** The column a board opens on: where something waits for the reader, else the first with a card. */
export function firstColumn(cards: readonly Card[]): BoardColumn {
  const has = (test: (card: Card) => boolean) => BOARD_COLUMNS.find((column) => cards.some((card) => card.column === column && test(card)));
  return has((card) => card.needsYou === true) ?? has(() => true) ?? "todo";
}

export type BoardSection = { column: BoardColumn; data: Card[] };

/** The cards listed: the chosen column's, or, for a search, every match under its column. */
export function boardSections(cards: readonly Card[], column: BoardColumn, query: string): BoardSection[] {
  if (!query.trim()) return [{ column, data: laneCards(cards, column) }];
  return BOARD_COLUMNS.map((each) => ({ column: each, data: laneCards(cards, each).filter((card) => matchesSearch(card, query)) })).filter(
    (section) => section.data.length > 0,
  );
}

/** Whom a card of this project may be given to: in one only its maker sees, no other person. */
export function peopleIn(people: BoardPeople, project: Pick<Project, "visibility">, myId: string): BoardPeople {
  return project.visibility === "me" ? { ...people, users: people.users.filter((who) => who.id === myId) } : people;
}

/** The projects a card may leave for, as the server allows (convex/mates/board.ts update). */
export function projectsToMoveTo(projects: readonly Project[], from: Project): Project[] {
  if (!from.isDefault && !from.inbox) return [];
  return projects.filter((p) => p._id !== from._id && !p.inbox && (!from.isDefault || p.visibility === "team"));
}

/** Whether the card is with whoever does it, so that it cannot be given to someone else. */
export const beingWorkedOn = (card: Card): boolean => !!card.work && card.work.state !== "done" && card.work.state !== "failed";

/** A job from someone else's chat: its notes are theirs, and are not sent here. */
export const notesWithheld = (card: Card): boolean =>
  card.notes === undefined && card.creator.kind === "mate" && !!card.work && !card.work.chat;

/** What leaving a field sends, or null when there is nothing to: unchanged, or empty where it may not be. */
export function textToSave(draft: string | undefined, saved: string, required: boolean): string | null {
  if (draft === undefined) return null;
  const text = draft.trim();
  return text === saved.trim() || (required && !text) ? null : text;
}

/** How many cards wait for the reader, over all their projects; "" for none. */
export function waitingCount(projects: readonly Pick<Project, "needsYou">[]): string {
  const count = projects.reduce((sum, project) => sum + project.needsYou, 0);
  return count === 0 ? "" : count > 99 ? "99+" : String(count);
}
