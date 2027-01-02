import { createContext, useContext, useEffect, useMemo, useSyncExternalStore } from "react";
import { useScene } from "./first/scene";
import { remember } from "./lib";
import type { PageId } from "./settings/pages";
import type { Mate, MateCopy, OutsideKind, State } from "./types";

// What is open in the window, and where. Kept outside React so that any part can call `open(...)`.

export type PageName = "activity";
const PAGES: string[] = ["activity"] satisfies PageName[];
type MateTab = { id: string; mateId: string };
type AppTab = { id: string; appId: string };
type ProjectTab = { id: string; projectId: string };
/** `lessonId` is empty for one that was never saved. */
type LessonTab = { id: string; lessonId: string };
type PageTab = { id: string; page: PageName };
export type Tab = MateTab | AppTab | ProjectTab | LessonTab | PageTab;
/** What to open: a mate's chat, an app, a project's board, a lesson, or a page of ours. The tab's id follows from it. */
export type Target = { mateId: string } | { appId: string } | { projectId: string } | { lessonId: string } | { page: PageName };
export type Where = "here" | "beside" | "below";
/** `size` is a share of the room, beside the shares of its neighbours. */
export type Pane = { id: string; tabs: Tab[]; active: string; size: number };
export type Column = { id: string; panes: Pane[]; size: number };
export type Layout = { columns: Column[]; /** The pane in front. */ focus: string };

/** A pane is never narrower. */
export const PANE_LEAST = 320;
const MOST_PANES = 4, MOST_COLUMNS = 3;

export const isMate = (tab: Tab): tab is MateTab => "mateId" in tab;
export const isApp = (tab: Tab): tab is AppTab => "appId" in tab;
export const isProject = (tab: Tab): tab is ProjectTab => "projectId" in tab;
export const isLesson = (tab: Tab): tab is LessonTab => "lessonId" in tab;
const tabOf = (to: Target): Tab => ("lessonId" in to ? { id: `lesson:${to.lessonId}`, lessonId: to.lessonId } : "page" in to ? { id: to.page, page: to.page } : "appId" in to ? { id: to.appId, appId: to.appId } : "projectId" in to ? { id: to.projectId, projectId: to.projectId } : { id: to.mateId, mateId: to.mateId });

let made = 0;
const newId = () => `${Date.now().toString(36)}${(made++).toString(36)}`;
const newPane = (tabs: Tab[]): Pane => ({ id: newId(), tabs, active: tabs[0]?.id ?? "", size: 1 });
const oneOf = (pane: Pane): Layout => ({ columns: [{ id: newId(), panes: [pane], size: 1 }], focus: pane.id });

/** Shares that add up to 1, or what is left after one goes would not fill the room. */
const whole = <T extends { size: number }>(list: T[]): T[] => { const sum = list.reduce((n, x) => n + x.size, 0); return list.map((x) => ({ ...x, size: x.size / sum })); };
const evened = (l: Layout): Layout => ({ ...l, columns: whole(l.columns).map((c) => ({ ...c, panes: whole(c.panes) })) });

function saved(): Layout {
  try {
    const was = JSON.parse(remember.get("panes") ?? "") as Layout, panes = was.columns.flatMap((c) => c.panes);
    const right = panes.length > 0 && panes.length <= MOST_PANES && was.columns.every((c) => c.size > 0 && c.panes.length > 0)
      && panes.every((p) => p.id && p.size > 0 && p.tabs.every((t) => typeof t.id === "string" && ("page" in t || "mateId" in t || "appId" in t || "projectId" in t || "lessonId" in t)));
    // A page of an older version is left out.
    if (right) return evened(keeping({ columns: was.columns, focus: panes.some((p) => p.id === was.focus) ? was.focus : panes[0].id }, (t) => !("page" in t) || PAGES.includes(t.page)));
  } catch { /* nothing kept, or not something this version can read */ }
  return oneOf(newPane([]));
}

let layout: Layout | null = null, room = window.innerWidth;
const now = () => (layout ??= saved());
const listeners = new Set<() => void>();
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
const tell = () => listeners.forEach((l) => l());
function set(next: Layout) { layout = evened(next); remember.set("panes", JSON.stringify(layout)); tell(); }

const all = (l: Layout) => l.columns.flatMap((c) => c.panes);
const front = (l: Layout) => all(l).find((p) => p.id === l.focus) ?? all(l)[0];
const withPane = (l: Layout, id: string, change: (p: Pane) => Pane): Layout => ({ ...l, columns: l.columns.map((c) => ({ ...c, panes: c.panes.map((p) => (p.id === id ? change(p) : p)) })) });
const addTab = (l: Layout, id: string, tab: Tab): Layout => ({ ...withPane(l, id, (p) => { const at = p.tabs.findIndex((t) => t.id === p.active) + 1; return { ...p, tabs: [...p.tabs.slice(0, at), tab, ...p.tabs.slice(at)], active: tab.id }; }), focus: id });

/** Shows it. One already open is gone to, or moved when a place for it is named. Without room for another pane, beside and below use the nearest one. */
export function open(to: Target | { page: "settings" }, where: Where = "here") {
  if ("page" in to && to.page === "settings") { openSettings("plans"); return; } // every plan the person has
  closeSettings();
  let l = now();
  const tab = tabOf(to as Target);
  const has = all(l).find((p) => p.tabs.some((t) => t.id === tab.id));
  if (has && (where === "here" || has.tabs.length === 1)) { focus(tab.id); return; }
  if (has) l = keeping(l, (t) => t.id !== tab.id); // it moves there
  const pane = front(l), at = l.columns.findIndex((c) => c.panes.includes(pane)), column = l.columns[at], count = all(l).length;
  if (where === "here" || pane.tabs.length === 0) { set(addTab(l, pane.id, tab)); return; }
  if (where === "beside") {
    if (count < MOST_PANES && l.columns.length < MOST_COLUMNS && (l.columns.length + 1) * PANE_LEAST <= room) {
      const fresh = newPane([tab]), half = column.size / 2;
      set({ columns: [...l.columns.slice(0, at), { ...column, size: half }, { id: newId(), panes: [fresh], size: half }, ...l.columns.slice(at + 1)], focus: fresh.id });
    } else set(addTab(l, (l.columns[at + 1] ?? l.columns[at - 1] ?? column).panes[0].id, tab));
    return;
  }
  if (count < MOST_PANES && column.panes.length < 2) {
    const fresh = newPane([tab]);
    set({ columns: l.columns.map((c) => (c === column ? { ...c, panes: [{ ...pane, size: 1 }, fresh] } : c)), focus: fresh.id });
  } else set(addTab(l, column.panes.find((p) => p !== pane)?.id ?? pane.id, tab));
}

/** Shows `to` in the place of an open tab, wherever `to` was before. Without that tab it is opened. */
export function swap(tabId: string, to: Target) {
  const tab = tabOf(to);
  if (tab.id === tabId) return;
  let l = now();
  if (!all(l).some((p) => p.tabs.some((t) => t.id === tabId))) { open(to); return; }
  l = keeping(l, (t) => t.id !== tab.id);
  const pane = all(l).find((p) => p.tabs.some((t) => t.id === tabId))!;
  set({ ...withPane(l, pane.id, (p) => ({ ...p, tabs: p.tabs.map((t) => (t.id === tabId ? tab : t)), active: tab.id })), focus: pane.id });
}

/** Without what `keep` refuses, and without the panes that leaves empty. */
function keeping(l: Layout, keep: (t: Tab) => boolean): Layout {
  const columns = l.columns.map((c) => ({ ...c, panes: c.panes.map((p) => {
    const tabs = p.tabs.filter(keep);
    if (tabs.length === p.tabs.length) return p;
    const at = p.tabs.findIndex((t) => t.id === p.active);
    const active = tabs.some((t) => t.id === p.active) ? p.active : (p.tabs.slice(at + 1).find(keep) ?? p.tabs.slice(0, at).reverse().find(keep))?.id ?? "";
    return { ...p, tabs, active };
  }).filter((p) => p.tabs.length > 0) })).filter((c) => c.panes.length > 0);
  if (!columns.length) return oneOf(newPane([]));
  const next = { columns, focus: l.focus };
  if (all(next).some((p) => p.id === l.focus)) return next;
  // The pane in front went: the one that was beside it comes forward.
  const at = l.columns.findIndex((c) => c.panes.some((p) => p.id === l.focus));
  const near = columns.find((c) => c.id === l.columns[at]?.id) ?? columns[Math.min(Math.max(at, 0), columns.length - 1)];
  return { columns, focus: near.panes[0].id };
}
export const close = (tabId: string) => set(keeping(now(), (t) => t.id !== tabId));

/** Brings a tab, or a pane by its own id, to the front. */
export function focus(id: string) {
  const l = now(), pane = all(l).find((p) => p.id === id || p.tabs.some((t) => t.id === id));
  if (!pane) return;
  const active = pane.id === id ? pane.active : id;
  if (l.focus !== pane.id || pane.active !== active) set({ ...withPane(l, pane.id, (p) => ({ ...p, active })), focus: pane.id });
}

/** To the tab before (-1) or after (1) the one in front, in the same pane. */
export function step(by: 1 | -1) {
  const { tabs, active } = front(now()), next = tabs[(tabs.findIndex((t) => t.id === active) + by + tabs.length) % tabs.length];
  if (next) focus(next.id);
}

/** Moves the edge after column `at`, or the one between the two panes of column `at`. `part` of the two goes to the first. */
export function share(what: "columns" | "rows", at: number, part: number) {
  const l = now();
  const split = <T extends { size: number }>(list: T[], i: number) => { const both = list[i].size + list[i + 1].size; return list.map((x, n) => (n === i ? { ...x, size: both * part } : n === i + 1 ? { ...x, size: both * (1 - part) } : x)); };
  if (what === "columns" ? l.columns[at + 1] : l.columns[at]?.panes[1]) set({ ...l, columns: what === "columns" ? split(l.columns, at) : l.columns.map((c, n) => (n === at ? { ...c, panes: split(c.panes, 0) } : c)) });
}

/** The mates, apps and projects of the last list, and whether that list was whole. */
let known = new Set<string>(), complete = false;
/**
 * Called with every new list of mates, apps and projects. What was in the last list and is gone from this one is let go; so is
 * what the first whole list does not have. One just made is open before the list has it, and stays; so does one of
 * the cloud's that has not come yet (`isWhole` in cloud.ts).
 */
export function keepOpen(ids: string[], isWhole: boolean) {
  const l = now(), list = new Set(ids), first = isWhole && !complete;
  const had = known, gone = (t: Tab) => !("page" in t) && !isLesson(t) /* LessonTab.tsx closes its own */ && !list.has(t.id) && (first || had.has(t.id));
  known = list; complete ||= isWhole;
  if (all(l).some((p) => p.tabs.some(gone))) set(keeping(l, (t) => !gone(t)));
}
/** How wide the space for panes is (PaneArea.tsx). */
export function setRoom(px: number) { room = px; }

export function usePanes() {
  const mine = useSyncExternalStore(subscribe, now), tabs = useScene()?.tabs, inFront = useScene()?.front ?? "";
  const l = useMemo((): Layout => (tabs ? { columns: [{ id: "scene", size: 1, panes: [{ id: "scene", tabs, active: inFront, size: 1 }] }], focus: "scene" } : mine), [mine, tabs, inFront]);
  return useMemo(() => {
    const pane = front(l), tab = pane.tabs.find((t) => t.id === pane.active);
    return { ...l, panes: all(l), /** The pane, the tab and the mate or app in front. */ pane, tab, mateId: tab && isMate(tab) ? tab.mateId : undefined, appId: tab && isApp(tab) ? tab.appId : undefined, projectId: tab && isProject(tab) ? tab.projectId : undefined, lessonId: tab && isLesson(tab) ? tab.lessonId : undefined };
  }, [l]);
}

// ---- The two sides: shown or not, and how wide. App.tsx draws them only while shown, at `width`.

export const SIDEBAR = { least: 220, usual: 260, most: 500 }, PANEL = { least: 280, usual: 350, most: 900 };
/** The chat stays at least this wide: first the panel, then the sidebar, steps aside by itself. */
const CHAT_LEAST = 480;
type Side = "sidebar" | "panel";
const LIMITS = { sidebar: SIDEBAR, panel: PANEL };
/** Shown or hidden by hand while there is no room. */
const forced: Record<Side, boolean | null> = { sidebar: null, panel: null };
const wide = (s: Side) => Math.min(LIMITS[s].most, Math.max(LIMITS[s].least, Number(remember.get(`width:${s}`)) || LIMITS[s].usual));
const wanted = (s: Side) => remember.get(s) !== "no";
const cramped = (s: Side) => (window.innerWidth - wide("sidebar") - (s === "panel" ? wide("panel") : 0)) / now().columns.length < CHAT_LEAST;
const shows = (s: Side) => (cramped(s) ? forced[s] ?? false : wanted(s));
const sidebarShows = () => shows("sidebar"), panelShows = () => shows("panel"), sidebarWide = () => wide("sidebar"), panelWide = () => wide("panel");
function show(s: Side, on: boolean) { if (cramped(s)) forced[s] = on; else remember.set(s, on ? "yes" : "no"); tell(); }
function widen(s: Side, px: number) { remember.set(`width:${s}`, String(Math.round(Math.min(LIMITS[s].most, Math.max(LIMITS[s].least, px))))); tell(); }
export const toggleSidebar = () => show("sidebar", !shows("sidebar"));
export const togglePanel = () => show("panel", !shows("panel"));

window.addEventListener("resize", () => { for (const s of ["sidebar", "panel"] as const) if (!cramped(s)) forced[s] = null; tell(); });

export function useSidebar() {
  const scene = useScene(), shown = useSyncExternalStore(subscribe, sidebarShows), width = useSyncExternalStore(subscribe, sidebarWide);
  return { shown: scene ? scene.sidebar ?? true : shown, width: scene ? SIDEBAR.least : width, toggle: toggleSidebar, setWidth: (px: number) => widen("sidebar", px) };
}

/** What the panel at the right shows, for the mate in front. */
export type PanelName = "home" | "computer" | "routines" | "phone";
const NAMES: PanelName[] = ["home", "computer", "routines", "phone"];
let panelName: PanelName = NAMES.find((n) => n === remember.get("panel-name")) ?? "home";
const nameNow = () => panelName;
/** Shows a part of the panel, and first the mate it is asked for. */
export function showPanel(name: PanelName, mateId?: string) {
  if (mateId) open({ mateId });
  panelName = name; remember.set("panel-name", name);
  show("panel", true);
}
export function usePanel() {
  const scene = useScene(), shown = useSyncExternalStore(subscribe, panelShows), width = useSyncExternalStore(subscribe, panelWide), name = useSyncExternalStore(subscribe, nameNow);
  return { shown: scene ? !!scene.panel : shown, width: scene ? scene.panelWidth ?? PANEL.usual : width, name: scene?.panel ?? name, show: showPanel, toggle: togglePanel, setWidth: (px: number) => widen("panel", px) };
}

// ---- Settings, over everything that is open (settings/Settings.tsx). The page is remembered.

type SettingsNow = { shown: boolean; page: PageId; /** The agent whose window to connect it is open, on the page Agents. */ connect?: OutsideKind };
let settings: SettingsNow = { shown: false, page: (remember.get("settings-page") as PageId | null) ?? "general" };
export function openSettings(page: PageId = settings.page, connect?: OutsideKind) {
  settings = { shown: true, page, connect };
  remember.set("settings-page", page);
  tell();
}
export function closeSettings() { if (settings.shown) { settings = { shown: false, page: settings.page }; tell(); } }
export const useSettings = () => useSyncExternalStore(subscribe, () => settings);

// ---- Dialogs any part can ask for; App.tsx draws them.

/** `words`: what the new mate is told first. `template`: the ready-made one it begins as. */
export type Asked = { what: "switch"; where?: Where } | { what: "new"; where?: Where; words?: string; template?: string } | { what: "edit" | "clear" | "remove"; mateId: string } | { what: "share"; mateId: string; copy: MateCopy };
let asked: Asked | null = null;
export function ask(next: Asked | null) { asked = next; tell(); }
export const useAsked = () => useSyncExternalStore(subscribe, () => asked);

// ---- The state from the main process, for parts that are not handed it.

export const StateContext = createContext<State | null>(null);
export function useAppState(): State { const s = useContext(StateContext); if (!s) throw new Error("Outside of App."); return s; }
export const useMate = (id: string | undefined): Mate | undefined => useAppState().mates.find((m) => m.id === id);
export const lastMate = () => remember.get("mate");
/** Keeps the last mate in front, for the next start. */
export function useRememberMate() { const { mateId } = usePanes(); useEffect(() => { if (mateId) remember.set("mate", mateId); }, [mateId]); }
