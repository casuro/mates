import type { Card, Project } from "../types";
import { BOARD_COLUMNS, type BoardColumn } from "./board";

// Where cards stand. No React here, so that it can be tried on its own.

export type Move = { column: BoardColumn; rank: number };
export type Lanes = Record<BoardColumn, Card[]>;

/** The cards by lane and in order. `moves`: those put somewhere else here, which the server has not confirmed yet. */
export function lanesOf(cards: Card[], moves: ReadonlyMap<string, Move> = new Map()): Lanes {
  const lanes: Lanes = { todo: [], in_progress: [], in_review: [], done: [] };
  for (const c of cards) { const card = { ...c, ...moves.get(c._id) }; lanes[card.column].push(card); }
  for (const c of BOARD_COLUMNS) lanes[c].sort((a, b) => a.rank - b.rank || (a._id < b._id ? -1 : 1));
  return lanes;
}

/** Putting a card at place `at` of a lane as it is shown, itself counted: what the server is asked, and where it stands until then. null: it is there already. */
export function placeIn(lane: Card[], card: Card, column: BoardColumn, at: number): { to: { column: BoardColumn; beforeId?: string; afterId?: string }; move: Move } | null {
  const from = lane.findIndex((c) => c._id === card._id);
  if (from >= 0 && (at === from || at === from + 1)) return null;
  const above = lane.slice(0, at).filter((c) => c._id !== card._id).at(-1), below = lane.slice(at).find((c) => c._id !== card._id);
  const rank = above && below ? (above.rank + below.rank) / 2 : above ? above.rank + 1 : below ? below.rank - 1 : card.rank;
  return { to: { column, ...(below ? { beforeId: below._id } : {}), ...(above ? { afterId: above._id } : {}) }, move: { column, rank } };
}

/** Where a key takes a card: up and down in its lane, or to the top of the one beside it. */
export function byKey(lanes: Lanes, card: Card, key: string): { column: BoardColumn; at: number } | null {
  const lane = BOARD_COLUMNS.indexOf(card.column), at = lanes[card.column].findIndex((c) => c._id === card._id);
  if (key === "ArrowUp") return at > 0 ? { column: card.column, at: at - 1 } : null;
  if (key === "ArrowDown") return at < lanes[card.column].length - 1 ? { column: card.column, at: at + 2 } : null;
  const to = key === "ArrowLeft" ? BOARD_COLUMNS[lane - 1] : key === "ArrowRight" ? BOARD_COLUMNS[lane + 1] : undefined;
  return to ? { column: to, at: 0 } : null;
}

/** Cards with every word in their title, their notes or a name on them. */
export function found(cards: Card[], text: string): Card[] {
  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  return words.length ? cards.filter((c) => { const all = [c.title, c.notes, c.creator.name, c.assignee?.name].join(" ").toLowerCase(); return words.every((w) => all.includes(w)); }) : cards;
}

/** What a card says of a job nobody has taken yet. Muse is not woken: it looks on its own schedule. */
export const sentWords = (c: Pick<Card, "assignee">) => (c.assignee?.agentKind === "muse" ? "Waiting for Muse" : "Sent");

/** A mate's or an agent's card can be handed over, as the server has it: not begun, or failed, or waiting for this person's approval. */
export const canStart = (c: Card) => !!c.assignee && c.assignee.kind !== "user" && (!c.work || c.work.state === "failed" || !!c.work.approvalId);

/** The projects as they are listed: the default one first, the Inbox last, and between them the server's order. */
export const listed = <P extends Pick<Project, "isDefault" | "inbox">>(projects: P[]): P[] => { const at = (p: P) => (p.isDefault ? 0 : p.inbox ? 2 : 1); return [...projects].sort((a, b) => at(a) - at(b)); };
/** Which of those listed is opened first: the last one used, or else the default one, which stands first. */
export const startAt = <P extends Pick<Project, "_id">>(projects: P[], last: string | null): P | undefined => projects.find((p) => p._id === last) ?? projects[0];
