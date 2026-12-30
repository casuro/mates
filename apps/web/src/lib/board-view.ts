import { formatElapsed } from "./mate-chat/tool-facts";
import { sentLabel, type BoardColumn, type Card, type Who } from "./project-board";

// What a project's board shows, worked out from its cards: which are in a
// lane, where a dragged one lands, and the one line that says how a mate or
// an agent is getting on. No React and no Convex, so tests call it directly.

export const COLUMN_LABEL: Record<BoardColumn, string> = {
  todo: "To do",
  in_progress: "In progress",
  in_review: "In review",
  done: "Done",
};

/** A lane's cards, in the order they are drawn. */
export function laneCards(cards: readonly Card[], column: BoardColumn): Card[] {
  return cards
    .filter((card) => card.column === column)
    .sort((a, b) => a.rank - b.rank || (a._id < b._id ? -1 : 1));
}

export function whoKey(who: { kind: Who["kind"]; id: string }): string {
  return `${who.kind}:${who.id}`;
}

/** Whether every word searched for is in the card: its title, notes, or who made it or does it. */
export function matchesSearch(card: Card, query: string): boolean {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const text = [card.title, card.notes, card.creator.name, card.assignee?.name].filter(Boolean).join(" ").toLowerCase();
  return words.every((word) => text.includes(word));
}

/** Whom a card may be given to, the reader first among the people. */
export function meFirst(users: readonly Who[], myId: string | null): Who[] {
  return [...users.filter((who) => who.id === myId), ...users.filter((who) => who.id !== myId)];
}

// --- Moving a card ---

/** Where a card lands: a lane, and its place among that lane's shown cards with the card itself left out. */
export type Place = { column: BoardColumn; index: number };

/**
 * The cards it lands between, in the whole lane. While a search
 * hides some, it lands right under the shown card above it, or, put first,
 * right over the shown card below it.
 */
export function neighbours(
  lane: readonly Card[],
  shown: readonly Card[],
  cardId: string,
  index: number,
): { above?: Card; below?: Card } {
  const all = lane.filter((card) => card._id !== cardId);
  const seen = shown.filter((card) => card._id !== cardId);
  const over = seen[index - 1];
  if (over) {
    const at = all.findIndex((card) => card._id === over._id);
    return { above: over, below: all[at + 1] };
  }
  const under = seen[index];
  if (!under) return { above: all[all.length - 1] };
  const at = all.findIndex((card) => card._id === under._id);
  return { above: all[at - 1], below: under };
}

/** A rank between two cards, either of which may be missing. */
export function rankBetween(above?: Card, below?: Card): number {
  if (above && below) return (above.rank + below.rank) / 2;
  if (above) return above.rank + 1;
  if (below) return below.rank - 1;
  return 0;
}

/** Whether a drop would leave the card exactly where it is. */
export function staysPut(shown: readonly Card[], card: Card, place: Place): boolean {
  return card.column === place.column && shown.findIndex((c) => c._id === card._id) === place.index;
}

const STEP = { ArrowLeft: -1, ArrowRight: 1 } as const;

/** A picked-up card's next place for an arrow key, or null when the key does nothing there. */
export function stepPlace(
  place: Place,
  key: string,
  columns: readonly BoardColumn[],
  /** How many shown cards a lane holds, the picked-up one left out. */
  size: (column: BoardColumn) => number,
): Place | null {
  if (key === "ArrowUp") return place.index > 0 ? { ...place, index: place.index - 1 } : null;
  if (key === "ArrowDown") return place.index < size(place.column) ? { ...place, index: place.index + 1 } : null;
  if (key !== "ArrowLeft" && key !== "ArrowRight") return null;
  const column = columns[columns.indexOf(place.column) + STEP[key]];
  return column ? { column, index: Math.min(place.index, size(column)) } : null;
}

/** The place in a lane for a pointer at `y`, from the middles of its cards (the dragged one left out). */
export function indexAt(middles: readonly number[], y: number): number {
  const at = middles.findIndex((middle) => y < middle);
  return at === -1 ? middles.length : at;
}

// --- What a card says ---

/** How old a card is, one figure only: "4m", "3h", "2d". */
export function age(ms: number): string {
  const minutes = Math.floor(Math.max(0, ms) / 60_000);
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h` : `${Math.floor(hours / 24)}d`;
}

/** How long work has run: "4:07" in its first hour, "2 h 5 min" after. */
export function ranFor(ms: number): string {
  const seconds = Math.floor(Math.max(0, ms) / 1000);
  if (seconds < 3600) return formatElapsed(seconds);
  const minutes = Math.floor(seconds / 60);
  return minutes % 60 ? `${Math.floor(minutes / 60)} h ${minutes % 60} min` : `${minutes / 60} h`;
}

export type StateLine = { tone: "quiet" | "working" | "waiting" | "failed"; label: string; detail?: string };

/** How a mate's or an agent's work on a card stands, or null when there is nothing to say (a person's card, or done). */
export function stateLine(card: Card): StateLine | null {
  const work = card.work;
  if (!work || work.state === "done") return null;
  switch (work.state) {
    // Someone else's to answer: said, and not made to stand out.
    case "waiting_ok":
      return card.needsYou ? { tone: "waiting", label: "Waiting for your OK" } : { tone: "quiet", label: "Waiting for an OK" };
    case "needs_you":
      return {
        ...(card.needsYou ? { tone: "waiting", label: "Waiting for you" } : { tone: "quiet", label: "Waiting for an answer" }),
        ...(work.question ? { detail: work.question } : {}),
      };
    case "failed":
      return { tone: "failed", label: "Failed", ...(work.reason ? { detail: work.reason } : {}) };
    case "sent":
      return { tone: "quiet", label: sentLabel(card.assignee?.agentKind) };
    case "working":
      return { tone: "working", label: "Working" };
  }
}

/**
 * The button that hands a card over, when one is due: a mate starts, an
 * agent is sent it. One that waits for this person's OK is sent by it.
 * Only the owner of the mate or agent can start it (mates/board.ts), so
 * `own` holds the ids of this person's.
 */
export function handOver(card: Card, own: ReadonlySet<string>): "Start" | "Send" | "Try again" | null {
  if (card.work?.approvalId) return "Send";
  if (!card.assignee || card.assignee.kind === "user" || card.column === "done" || !own.has(card.assignee.id)) return null;
  if (card.work?.state === "failed") return "Try again";
  if (card.work) return null;
  return card.assignee.kind === "mate" ? "Start" : "Send";
}
