import { useEffect, useSyncExternalStore } from "react";
import { useScene } from "../first/scene";
import { complain, errorText } from "../lib";
import { useAppState } from "../panes";
import type { Lesson } from "../types";

// The lessons of this Mac, for the sidebar, the search and their tabs. They are files, which may also be changed outside of the app, so they
// are read again whenever the window comes to the front.

type Lessons = { list?: Lesson[]; error?: string; /** The ids of those others can read by a link. */ shared?: string[] };
let now: Lessons = {}, begun = false, sharedOf = "";
const listeners = new Set<() => void>();
const tell = (next: Lessons) => { now = next; listeners.forEach((l) => l()); };
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
export const setLessons = (list: Lesson[]) => { for (const l of list) erased.delete(l.id); tell({ list, shared: now.shared }); };
export async function readLessons() { try { const list = await window.api.mac?.lessons.list(); if (list) setLessons(list); } catch (e) { tell({ ...now, error: errorText(e) }); } }
export async function readShared() { const shared = await window.api.mac?.lessons.shared(); if (shared) tell({ ...now, shared }); }
/** Deleted in this window, and not by another Mac or the web app: what was being written in one goes too. */
export const erased = new Set<string>();

const NONE: Lessons = {};
/** Nothing where there is no Wingmate to teach them, nor in a picture of the app. */
export function useLessons(): Lessons {
  const state = useAppState(), { server, account, link } = state.cloud, who = `${server?.url} ${account?.email} ${link}`;
  const scene = useScene(), there = !!state.wingmate && !scene && !!window.api.mac, lessons = useSyncExternalStore(subscribe, () => now);
  useEffect(() => { if (there && !begun) { begun = true; void readLessons(); window.api.mac!.lessons.onLessons((list) => { setLessons(list); void readShared(); }); window.api.mac!.lessons.onUnsent(complain); window.addEventListener("focus", () => void readLessons()); } }, [there]);
  useEffect(() => { if (there && sharedOf !== who) { sharedOf = who; void readShared(); } }, [there, who]); // whose they are
  return there ? lessons : NONE;
}

// ---- What is asked about one, from wherever it is pressed. Dialogs.tsx draws it.

type Asked = { what: "remove" | "unshare"; lesson: Lesson } | { what: "link"; /** Missing: the person has it. */ link?: string };
let asked: Asked | null = null;
const askers = new Set<() => void>();
/** One at a time: a link that comes while another one is looked at would change what is under the pointer. */
export function askLesson(next: Asked | null) { if (next && asked) return; asked = next; askers.forEach((l) => l()); }
const hear = (l: () => void) => { askers.add(l); return () => { askers.delete(l); }; };
export const useLessonAsked = () => useSyncExternalStore(hear, () => asked);
