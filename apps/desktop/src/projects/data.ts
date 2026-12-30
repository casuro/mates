import { useEffect, useState, useSyncExternalStore } from "react";
import { isEnded } from "../cloud";
import { attempt, complain, errorText, remember } from "../lib";
import { useAppState, usePanes } from "../panes";
import type { BoardPeople, Card, Project, State } from "../types";
import type { BoardColumn } from "./board";
import { listed, placeIn, startAt, type Move } from "./order";

// What the window has been told of each project's board, and what was moved here and is not confirmed yet.

const boards = new Map<string, Card[]>(), moves = new Map<string, Move>(), wrong = new Map<string, string>();
const listeners = new Set<() => void>();
let version = 0, listening = false;
const tell = () => { version++; listeners.forEach((l) => l()); };
const subscribe = (l: () => void) => {
  if (!listening) { listening = true; window.api.projects.onBoard((id, cards) => { boards.set(id, cards); wrong.delete(id); tell(); }); }
  listeners.add(l);
  return () => { listeners.delete(l); };
};

export const useProject = (id: string): Project | undefined => useAppState().projects?.find((p) => p._id === id);

// ---- The project the icon in the sidebar opens: the one last in front, which is remembered for each organization.

const lastKey = (state: State | null) => `project:${state?.cloud.account?.workspaceId ?? ""}`;
export const projectToOpen = (state: State) => startAt(listed(state.projects ?? []), remember.get(lastKey(state)));
export function useRememberProject(state: State | null) {
  const { projectId } = usePanes(), key = lastKey(state), here = state?.projects?.some((p) => p._id === projectId);
  useEffect(() => { if (projectId && here) remember.set(key, projectId); }, [projectId, key, here]);
}

function read(id: string, quiet = false) {
  return window.api.projects.board(id).then((cards) => { boards.set(id, cards); wrong.delete(id); tell(); }, (e) => { if (!quiet && !boards.has(id)) { wrong.set(id, errorText(e)); tell(); } });
}
/** Opens the board and follows it while anything shows it. `cards` undefined: not read yet. */
export function useBoard(id: string) {
  useSyncExternalStore(subscribe, () => version);
  const state = useAppState(), { link } = state.cloud, ended = isEnded(state);
  useEffect(() => { if (link !== "signing-in") void read(id); }, [id, link, ended]);
  useEffect(() => () => { void window.api.projects.leave(id).catch(() => {}); }, [id]);
  return { cards: boards.get(id), error: wrong.get(id), again: () => { wrong.delete(id); tell(); void read(id); }, moves };
}

/** Puts a card at place `at` of a lane, at once here, and back where the server has it if that is refused. */
export async function moveCard(lane: Card[], card: Card, column: BoardColumn, at: number): Promise<boolean> {
  const put = placeIn(lane, card, column, at);
  if (!put) return true;
  moves.set(card._id, put.move); tell();
  const ok = await attempt(window.api.projects.moveCard(card._id, put.to));
  if (moves.get(card._id) === put.move) { moves.delete(card._id); tell(); } // else it was moved again meanwhile
  return ok;
}

type People = BoardPeople & { own: string[] };
const NOBODY: People = { users: [], mates: [], outside: [], own: [] };
let lastPeople: { of: string; people: People } = { of: "", people: NOBODY };
/** Whom a card may be given to: read when a board opens. */
export function usePeople(): People {
  const state = useAppState(), of = state.cloud.account?.workspaceId ?? "", ready = state.cloud.link === "ready", mates = state.mates.length;
  const [now, setNow] = useState(lastPeople);
  useEffect(() => {
    let gone = false;
    if (ready) window.api.projects.people().then((people) => { lastPeople = { of, people }; if (!gone) setNow(lastPeople); }, (e) => { if (!gone) complain(e); });
    return () => { gone = true; };
  }, [of, ready, mates]);
  return now.of === of ? now.people : NOBODY;
}

// ---- The dialogs any part can ask for; Dialogs.tsx draws them.

/** `from`: the tab a new project is shown in the place of. */
export type ProjectAsked = { what: "new"; from?: string } | { what: "rename" | "archive"; projectId: string };
let asked: ProjectAsked | null = null;
export function askProject(next: ProjectAsked | null) { asked = next; tell(); }
export const useProjectAsked = () => useSyncExternalStore(subscribe, () => asked);
