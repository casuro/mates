// Ported from Orca (MIT, Copyright (c) 2026 Lovecast Inc.): src/renderer/src/components/tab-group, tab-bar, pane-resize. See THIRD_PARTY_NOTICES.md.
import { useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { Bell, Columns, Ellipsis, Eraser, Kanban, Lesson, PanelRight, Pencil, Plus, Rows, Share, SquarePen, Trash, X, type Icon } from "./icons";
import { Activity } from "./Activity";
import { AppCover, AppTab, AppTools } from "./apps";
import { Avatar } from "./Avatar";
import { Chat } from "./Chat";
import { canOf, isEnded, isOffline } from "./cloud";
import { useScene } from "./first/scene";
import { Home } from "./Home";
import { Menu } from "./kit";
import { useLessons } from "./lessons/data";
import { LessonTab } from "./lessons/LessonTab";
import { cn, useCover } from "./lib";
import { ask, close, focus, isApp, isLesson, isMate, isProject, PANE_LEAST, setRoom, share, togglePanel, useAppState, usePanel, usePanes, useSidebar, type PageName, type Pane, type Tab } from "./panes";
import { openNotes } from "./panels/NotesDialog";
import { Board } from "./projects/ProjectBoard";
import { Corner, frameButton } from "./Shell";
import { shareMate } from "./ShareMate";
import type { Lesson as LessonOf, State } from "./types";

const PAGES: Record<PageName, { name: string; icon: Icon }> = { activity: { name: "Activity", icon: Bell } };
const tool = "flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent/50 hover:text-foreground aria-expanded:bg-accent/50 aria-expanded:text-foreground";
/** Two panes in a column need this much height, or they fold into one. */
const ROW_LEAST = 240;

export function PaneArea() {
  const box = useRef<HTMLDivElement>(null), [size, setSize] = useState({ w: window.innerWidth, h: window.innerHeight }), { columns, panes, pane } = usePanes(), still = !!useScene();
  useLayoutEffect(() => {
    if (still) return;
    const measure = () => { const { clientWidth: w, clientHeight: h } = box.current!; if (!w) return; /* behind Settings */ setRoom(w); setSize({ w, h }); };
    measure();
    const seen = new ResizeObserver(measure);
    seen.observe(box.current!);
    return () => seen.disconnect();
  }, [still]);
  // Too small for all of them: one, with every tab.
  const fold = panes.length > 1 && (columns.length * PANE_LEAST > size.w || (columns.some((c) => c.panes.length > 1) && size.h < 2 * ROW_LEAST));
  return (
    <div ref={box} className="flex min-h-0 min-w-0 flex-1">
      {fold ? <PaneView pane={{ ...pane, tabs: panes.flatMap((p) => p.tabs) }} first last front split={false} /> : columns.map((c, i) => (
        <div key={c.id} className="relative flex min-h-0 min-w-0 flex-col" style={{ flex: `${c.size} 1 0px` }}>
          {c.panes.map((p, n) => (
            <div key={p.id} className="relative flex min-h-0 min-w-0 flex-col" style={{ flex: `${p.size} 1 0px` }}>
              <PaneView pane={p} first={i === 0 && n === 0} last={i === columns.length - 1 && n === 0} front={p.id === pane.id} split={panes.length > 1} />
              {n > 0 && <Edge what="rows" at={i} />}
            </div>
          ))}
          {i > 0 && <Edge what="columns" at={i - 1} />}
        </div>
      ))}
    </div>
  );
}

/** The line at the start of a pane, dragged to share the room with the one before it. */
function Edge({ what, at }: { what: "columns" | "rows"; at: number }) {
  const [dragging, setDragging] = useState(false), across = what === "columns";
  useCover(dragging); // a live page would take the pointer from the line
  const line = useRef<HTMLDivElement>(null);
  const both = () => { const mine = line.current!.parentElement!, before = mine.previousElementSibling!.getBoundingClientRect(), r = mine.getBoundingClientRect(); return across ? { from: before.left, to: r.right, now: r.left, least: PANE_LEAST } : { from: before.top, to: r.bottom, now: r.top, least: 160 }; };
  const put = (px: number) => { const b = both(), part = (Math.min(b.to - b.least, Math.max(b.from + b.least, px)) - b.from) / (b.to - b.from); if (part > 0 && part < 1) share(what, at, part); };
  const drag = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const el = e.currentTarget, move = (m: globalThis.PointerEvent) => put(across ? m.clientX : m.clientY);
    el.setPointerCapture(e.pointerId); setDragging(true);
    el.addEventListener("pointermove", move);
    el.addEventListener("lostpointercapture", () => { el.removeEventListener("pointermove", move); setDragging(false); }, { once: true });
  };
  const keys = (e: KeyboardEvent) => { const by = e.key === (across ? "ArrowLeft" : "ArrowUp") ? -24 : e.key === (across ? "ArrowRight" : "ArrowDown") ? 24 : 0; if (by) { e.preventDefault(); put(both().now + by); } };
  return (
    <div ref={line} role="separator" aria-orientation={across ? "vertical" : "horizontal"} aria-label="Pane size" tabIndex={0} onPointerDown={drag} onKeyDown={keys} onDoubleClick={() => share(what, at, 0.5)}
      className={cn("plain-focus group/edge absolute z-20", across ? "inset-y-0 -left-1 w-2 cursor-col-resize" : "inset-x-0 -top-1 h-2 cursor-row-resize")}>
      <span className={cn("absolute bg-border transition-colors delay-0 duration-150 group-hover/edge:bg-split-divider group-hover/edge:delay-200 group-focus-visible/edge:bg-split-divider", across ? "inset-y-0 left-1 w-px" : "inset-x-0 top-1 h-px", dragging && "bg-split-divider!")} />
    </div>
  );
}

function PaneView({ pane, first, last, front, split }: { pane: Pane; /** At the top left, and at the top right, of them all. */ first: boolean; last: boolean; front: boolean; split: boolean }) {
  const state = useAppState(), { list: lessons } = useLessons(), { shown: sidebar } = useSidebar(), panel = usePanel(), row = useRef<HTMLDivElement>(null), scene = useScene(), told = !!scene;
  const tab = pane.tabs.find((t) => t.id === pane.active), mateId = tab && isMate(tab) ? tab.mateId : undefined, appId = tab && isApp(tab) ? tab.appId : undefined, can = canOf(state, mateId);
  useLayoutEffect(() => { if (!told) row.current?.querySelector("[aria-selected=true]")?.scrollIntoView({ block: "nearest", inline: "nearest" }); }, [pane.active, pane.tabs.length, told]);
  const arrows = (e: KeyboardEvent) => {
    const by = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0, to = pane.tabs[pane.tabs.findIndex((t) => t.id === pane.active) + by];
    if (by && to) { e.preventDefault(); focus(to.id); row.current?.querySelector<HTMLElement>(`[data-tab="${CSS.escape(to.id)}"]`)?.focus(); }
  };
  let body: ReactNode;
  if (scene?.body) body = scene.body;
  else if (!tab) body = <Home active={front} />;
  else if (isMate(tab)) body = <Chat key={tab.mateId} mateId={tab.mateId} active={front} />;
  else if (isApp(tab)) body = <AppTab key={tab.appId} appId={tab.appId} active={front} />;
  else if (isProject(tab)) body = <Board key={tab.projectId} projectId={tab.projectId} />;
  else if (isLesson(tab)) body = <LessonTab key={tab.lessonId} lessonId={tab.lessonId} />;
  else body = <Activity />;
  const mate = state.mates.find((m) => m.id === mateId), broken = !!mate?.problem, still = mate?.home === "cloud" && isEnded(state);
  const tools = (mateId || appId) && (
    <div className="flex shrink-0 items-center">
      <button type="button" aria-label="Open another beside" title="Open another beside" onClick={() => { focus(pane.id); ask({ what: "switch", where: "beside" }); }} className={tool}><Columns size={14} /></button>
      <button type="button" aria-label="Open another below" title="Open another below" onClick={() => { focus(pane.id); ask({ what: "switch", where: "below" }); }} className={tool}><Rows size={14} /></button>
      {appId && <AppTools appId={appId} />}
      {mateId && !still && <Menu label="More" align="right" className={tool} trigger={<Ellipsis size={16} />} items={[
        ...(broken ? [] : [{ label: "Edit", icon: <Pencil size={16} />, onPick: () => ask({ what: "edit" as const, mateId }) }, { label: "Share", icon: <Share size={16} />, onPick: () => void shareMate(mateId) }]),
        ...(can.notes && !broken ? [{ label: "Notes", icon: <SquarePen size={16} />, onPick: () => openNotes(mateId) }] : []),
        ...(can.clearChat ? [{ label: "Clear chat", icon: <Eraser size={16} />, onPick: () => ask({ what: "clear" as const, mateId }) }] : []),
        "line",
        { label: "Remove", icon: <Trash size={16} />, danger: true, onPick: () => ask({ what: "remove", mateId }) },
      ]} />}
    </div>
  );
  return (
    <section aria-label={tab ? nameOf(tab, state, lessons) : "Empty"} onPointerDownCapture={() => focus(pane.id)} onFocusCapture={() => focus(pane.id)} className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex h-9 shrink-0 items-stretch border-b border-sidebar-border" data-unfocused-split-group={split && !front ? "" : undefined}>
        {first && !sidebar && <Corner over={false} />}
        <div className="drag flex min-w-0 flex-1 items-center pr-1 pl-1.5">
          <div ref={row} role="tablist" aria-label="Open" onKeyDown={arrows} className="flex h-pill min-w-0 items-stretch gap-tab-strip-gap overflow-x-auto [scrollbar-width:none]">
            {pane.tabs.map((t) => <TabView key={t.id} tab={t} on={t.id === pane.active} />)}
          </div>
          <button type="button" aria-label="Open another" title="Open another" onClick={() => { focus(pane.id); ask({ what: "switch" }); }} className="mx-1.5 flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent/50 hover:text-foreground"><Plus size={14} /></button>
          <span className="flex-1" />
          {tools}
          {last && (mateId || appId) && !panel.shown && <button type="button" aria-label="Show the side panel" title="Show the side panel" onClick={togglePanel} className={frameButton}><PanelRight size={16} /></button>}
        </div>
      </div>
      <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
        {body}
      </div>
    </section>
  );
}

const nameOf = (tab: Tab, { mates, apps, projects }: State, lessons?: LessonOf[]) => (isLesson(tab) ? (tab.lessonId ? lessons?.find((l) => l.id === tab.lessonId)?.title ?? "" : "New lesson") : "page" in tab ? PAGES[tab.page].name : isProject(tab) ? projects?.find((p) => p._id === tab.projectId)?.name ?? "" : (isMate(tab) ? mates : apps)?.find((x) => x.id === tab.id)?.name ?? "");

function TabView({ tab, on }: { tab: Tab; on: boolean }) {
  const state = useAppState(), mate = isMate(tab) ? state.mates.find((m) => m.id === tab.mateId) : undefined, app = isApp(tab) ? state.apps?.find((a) => a.id === tab.appId) : undefined, project = isProject(tab) ? state.projects?.find((p) => p._id === tab.projectId) : undefined, name = nameOf(tab, state, useLessons().list), still = app?.where === "cloud" && isEnded(state), offline = !!mate && isOffline(mate, state);
  const I = "page" in tab ? PAGES[tab.page].icon : isLesson(tab) ? Lesson : null, working = (mate?.status === "working" && !offline) || (app?.status === "building" && !still), waiting = (mate?.status === "waiting" && !offline) || (app?.status === "waiting" && !still);
  return (
    <div role="tab" data-tab={tab.id} aria-selected={on} tabIndex={on ? 0 : -1} title={name} onClick={() => focus(tab.id)}
      onMouseDown={(e) => { if (e.button === 1) e.preventDefault(); }} onAuxClick={(e) => { if (e.button === 1) close(tab.id); }}
      onKeyDown={(e) => { if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); focus(tab.id); } }}
      className={cn("group relative flex h-pill max-w-[220px] min-w-[104px] shrink cursor-pointer items-center rounded-md border border-transparent px-2 text-xs select-none focus:outline-none focus-visible:ring-1 focus-visible:ring-ring",
        on ? "bg-pill-active-bg text-foreground [[data-unfocused-split-group]_&]:bg-pill-active-bg-unfocused-group [[data-unfocused-split-group]_&]:text-pill-active-fg-unfocused-group" : "text-muted-foreground hover:bg-pill-hover-bg hover:text-foreground")}>
      {working && <span role="img" aria-label="Working" className="mr-1.5 size-3 shrink-0 animate-spin rounded-full border-[1.75px] border-agent-working/25 border-t-agent-working" />}
      {waiting && <span role="img" aria-label="Needs you" className="mr-1.5 size-2 shrink-0 rounded-full bg-casuro-orange" />}
      {mate ? <Avatar face={mate.face} avatar={mate.avatar} size={14} className="mr-1.5" /> : app ? <AppCover app={app} size={14} className="mr-1.5" /> : project ? <Kanban size={12} className="mr-1.5 shrink-0" /> : I && <I size={12} className="mr-1.5 shrink-0" />}
      {/* At rest the name has the close button's room when it needs it; the button then comes over its faded end. */}
      <span className={cn("flex min-w-0 flex-1", !on && "group-hover:mask-[linear-gradient(to_left,transparent_16px,#000_28px)] group-focus-visible:mask-[linear-gradient(to_left,transparent_16px,#000_28px)]")}>
        <span className={cn("min-w-0 flex-auto truncate", on && "mr-1")}>{name}</span>{!on && <span className="w-5 shrink-[9999]" />}
      </span>
      <button type="button" tabIndex={-1} aria-label={`Close ${name}`} onClick={(e) => { e.stopPropagation(); close(tab.id); }}
        className={cn("z-10 flex size-4 shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:bg-muted hover:text-foreground", on ? "relative" : "pointer-events-none absolute right-2 opacity-0 group-hover:pointer-events-auto group-hover:opacity-100 group-focus-visible:pointer-events-auto group-focus-visible:opacity-100")}><X size={12} /></button>
    </div>
  );
}
