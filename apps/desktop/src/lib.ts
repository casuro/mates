import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type PointerEvent as ReactPointerEvent, type RefObject } from "react";
import { useScene } from "./first/scene";
import type { Agent, Item, Mate, Rect, Routine } from "./types";

export const cn = (...parts: (string | false | null | undefined)[]) => parts.filter(Boolean).join(" ");

/** An error from the main process, without the words Electron puts in front of it. */
export const errorText = (e: unknown) =>
  (e instanceof Error ? e.message : String(e)).replace(/^Error invoking remote method '[^']*':\s*/, "").replace(/^(\w*Error):\s*/, "") || "Something went wrong.";

// ---- One line, mostly about something that went wrong, shown for a while (App.tsx draws it).
let said: { text: string; at: number; fine?: true } | null = null;
const listeners = new Set<() => void>();
const tell = () => listeners.forEach((l) => l());
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
export function complain(e: unknown) { said = { text: errorText(e), at: Date.now() }; tell(); }
/** The same line for something that went well where nothing else shows it. */
export function mention(text: string) { said = { text, at: Date.now(), fine: true }; tell(); }
export function dismissComplaint() { said = null; tell(); }
export const useComplaint = () => useSyncExternalStore(subscribe, () => said);
/** Runs a call to the main process and says so if it fails. True when it worked. */
export async function attempt(work: Promise<unknown>): Promise<boolean> {
  try { await work; return true; } catch (e) { complain(e); return false; }
}

// ---- Dialogs and menus that are open. The live page is a native view over the window: nothing drawn
// here can sit above it, so it is hidden while one is.
let covers = 0;
export function useCover(on = true) {
  useLayoutEffect(() => {
    if (!on) return;
    covers++; tell();
    return () => { covers--; tell(); };
  }, [on]);
}
export const useCovered = () => useSyncExternalStore(subscribe, () => covers > 0);

/** Small things this window remembers. */
export const remember = {
  get: (key: string) => { try { return localStorage.getItem(key); } catch { return null; } },
  keys: (start: string) => { try { return Object.keys(localStorage).filter((k) => k.startsWith(start)); } catch { return []; } },
  drop: (key: string) => { try { localStorage.removeItem(key); } catch { /* only a convenience */ } tell(); },
  set: (key: string, value: string) => { try { localStorage.setItem(key, value); } catch { /* only a convenience */ } tell(); },
  /** Lets go of a removed mate's unsaved notes. Their keys are in panels/NotesPanel.tsx. */
  keepOnly(ids: string[]) {
    try {
      for (const key of Object.keys(localStorage)) {
        const of = /^notes(?:-aside)?:(.+)$/.exec(key)?.[1];
        if (of && !ids.includes(of)) localStorage.removeItem(key);
      }
    } catch { /* only a convenience */ }
  },
};

export const AGENTS: Record<Agent, { name: string; program: string; signIn: string; install: string; help: string }> = {
  claude: { name: "Claude", program: "Claude Code", signIn: "claude auth login", install: "https://code.claude.com/docs/en/quickstart", help: "https://code.claude.com/docs/en/authentication" },
  codex: { name: "ChatGPT", program: "Codex", signIn: "codex login", install: "https://developers.openai.com/codex/quickstart", help: "https://developers.openai.com/codex/auth" },
};

export function useNow(every: number, on = true) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!on) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), every);
    return () => clearInterval(t);
  }, [every, on]);
  return now;
}

export function elapsed(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000)), m = Math.floor(s / 60), h = Math.floor(m / 60);
  return h ? `${h}h ${m % 60}m` : m ? `${m}m ${String(s % 60).padStart(2, "0")}s` : `${s}s`;
}
export const clock = (at: number) => new Date(at).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
const dayOf = (at: number) => { const d = new Date(at); return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(); };
export function when(at: number) {
  const days = Math.round((dayOf(at) - dayOf(Date.now())) / 86_400_000);
  const day = days === 0 ? "Today" : days === 1 ? "Tomorrow" : days === -1 ? "Yesterday"
    : new Date(at).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
  return `${day} ${clock(at)}`;
}

/** A time gone by in a few letters, for the end of a row: "6m", "3h", "Mon", "Dec 4". */
export function ago(at: number, now: number) {
  const m = Math.floor((now - at) / 60_000);
  if (m < 1) return "now";
  if (m < 60) return `${m}m`;
  if (m < 24 * 60) return `${Math.floor(m / 60)}h`;
  return new Date(at).toLocaleDateString(undefined, m < 6 * 24 * 60 ? { weekday: "short" } : { month: "short", day: "numeric" });
}
export const isToday = (at: number) => dayOf(at) === dayOf(Date.now());
/** A time to come, in as little as says it: "9:00 AM", "Mon 9:00 AM". */
/** "Today", "Tomorrow" or "Dec 28". */
export const day = (at: number) => { const days = Math.round((dayOf(at) - dayOf(Date.now())) / 86_400_000); return days === 0 ? "Today" : days === 1 ? "Tomorrow" : new Date(at).toLocaleDateString(undefined, { month: "short", day: "numeric" }); };
export const soon = (at: number) => (isToday(at) ? clock(at) : `${new Date(at).toLocaleDateString(undefined, { weekday: "short" })} ${clock(at)}`);

export const useRemembered = (key: string) => useSyncExternalStore(subscribe, () => remember.get(key));

export type Theme = "light" | "dark" | "system";
export const themeNow = () => (document.documentElement.dataset.theme as Theme | undefined) ?? "system";
export function setTheme(theme: Theme) {
  remember.set("theme", theme);
  if (theme === "system") delete document.documentElement.dataset.theme; else document.documentElement.dataset.theme = theme;
}

/** Drags an edge: `size` hears where the pointer is, from the left of the window. */
export function dragEdge(e: ReactPointerEvent<HTMLElement>, size: (x: number) => void, dragging: (on: boolean) => void) {
  if (e.button !== 0) return;
  const edge = e.currentTarget;
  edge.setPointerCapture(e.pointerId);
  dragging(true);
  const move = (m: PointerEvent) => size(m.clientX);
  const end = () => { dragging(false); edge.removeEventListener("pointermove", move); edge.removeEventListener("lostpointercapture", end); };
  edge.addEventListener("pointermove", move);
  edge.addEventListener("lostpointercapture", end);
}
export const edgeClass = (on: boolean) => cn(
  "plain-focus absolute inset-y-0 z-10 w-[9px] cursor-col-resize before:absolute before:inset-y-0 before:left-1 before:w-px before:bg-casuro-dark/40 before:opacity-0 before:transition-opacity before:duration-150 hover:before:opacity-100 focus-visible:before:opacity-100",
  on && "before:opacity-100",
);

/** Each mate's last words, by its id, for the list of them. */
const isWords = (i: Item) => !i.queued && i.kind !== "step" && i.kind !== "note" && i.kind !== "job" && !i.event;
let heardLast: Record<string, Item | null> = {}; // what a screen that opens later begins with
export function useLastWords(ids: string[]) {
  const [all, setAll] = useState<Record<string, Item | null>>(heardLast), key = ids.join(), scene = useScene(), still = !!scene;
  useEffect(() => { heardLast = { ...heardLast, ...all }; }, [all]);
  useEffect(() => {
    if (still) return;
    const off = [
      window.api.onItem((id, item) => { if (isWords(item)) setAll((a) => { const now = a[id]; return now && now.id !== item.id && now.at > item.at ? a : { ...a, [id]: item }; }); }), // one from before may come in too (Api.older)
      window.api.onCleared((id) => setAll((a) => ({ ...a, [id]: null }))),
    ];
    return () => off.forEach((f) => f());
  }, [still]);
  useEffect(() => {
    if (still) return;
    for (const id of key ? key.split(",") : []) void window.api.chat(id).then((list) => {
      const last = list.filter(isWords).at(-1) ?? null;
      setAll((a) => (a[id] && (!last || a[id].at > last.at) ? a : { ...a, [id]: last }));
    }, () => {});
  }, [key, still]);
  return scene ? scene.last ?? {} : all;
}
/** The first line of something written in Markdown, as plain words. */
export const firstLine = (text: string) => (text.split("\n").find((l) => /[\p{L}\p{N}]/u.test(l)) ?? "").replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/^[\s>#|*-]+|[*_`]/g, "").trim();

/** The quiet line of a mate in a list, and its time: what it does now, or its last words. */
export function lineOf(mate: Mate, words: Item | null | undefined, now: number) {
  const busy = mate.status !== "idle", at = busy ? mate.since : words?.at;
  return { line: busy ? mate.doing || "Working" : words ? firstLine(words.routine ?? words.text) : "", time: at ? ago(at, now) : "" };
}

/** The routines of these mates, by mate, kept up to date. */
export function useRoutines(ids: string[]) {
  const [all, setAll] = useState<Record<string, Routine[]>>({}), key = ids.join(), still = !!useScene();
  useEffect(() => {
    if (still) return;
    let gone = false;
    const heard = new Set<string>();
    const off = window.api.onRoutines((id, list) => { heard.add(id); setAll((a) => ({ ...a, [id]: list })); });
    for (const id of key ? key.split(",") : []) void window.api.routines(id).then((list) => { if (!gone && !heard.has(id)) setAll((a) => ({ ...a, [id]: list })); }, () => {});
    return () => { gone = true; off(); };
  }, [key, still]);
  return all;
}
