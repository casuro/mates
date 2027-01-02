import { useEffect, useRef, useState, type ReactNode } from "react";
import { Bell, CalendarClock, Kanban, Lesson, Plus } from "./icons";
import { AppCover } from "./apps";
import { askApp } from "./apps/ask";
import { Avatar } from "./Avatar";
import { isEnded } from "./cloud";
import { Dialog } from "./kit";
import { connecting } from "./outside";
import { attempt, cn, useRoutines } from "./lib";
import { askProject } from "./projects/data";
import { useLessons } from "./lessons/data";
import { ask, open, showPanel, type Where } from "./panes";
import type { State } from "./types";

/** Everything that can be opened, by its name. `where`: beside or below what is in front. Without it, routines are listed too. */
export function QuickSwitch({ state, where, onClose }: { state: State; where?: Where; onClose: () => void }) {
  const [text, setText] = useState(""), [at, setAt] = useState(0), list = useRef<HTMLDivElement>(null), { mates, apps, projects } = state, { list: lessons } = useLessons();
  const theirs = useRoutines(where ? [] : mates.map((m) => m.id)), title = where === "beside" ? "Open beside" : where === "below" ? "Open below" : "Go to";
  const all: { id: string; name: string; of?: string; icon: ReactNode; go: () => void }[] = [
    ...mates.map((m) => ({ id: m.id, name: m.name, icon: <Avatar face={m.face} avatar={m.avatar} size={18} />, go: () => open({ mateId: m.id }, where) })),
    // Someone else's app is only used, where it lives.
    ...(apps ?? []).filter((a) => a.mine || (a.url && !where)).map((a) => ({ id: a.id, name: a.name, of: "App", icon: <AppCover app={a} size={18} />, go: () => { if (a.mine) open({ appId: a.id }, where); else void attempt(window.api.openLink(a.url!)); } })),
    ...(lessons ?? []).map((l) => ({ id: `lesson:${l.id}`, name: l.title, of: "Lesson", icon: <Lesson size={16} />, go: () => open({ lessonId: l.id }, where) })),
    ...(projects ?? []).map((p) => ({ id: p._id, name: p.name, of: "Project", icon: <Kanban size={16} />, go: () => open({ projectId: p._id }, where) })),
    { id: "activity", name: "Activity", icon: <Bell size={16} />, go: () => open({ page: "activity" }, where) },
    { id: "new", name: "New mate", icon: <Plus size={16} />, go: () => ask({ what: "new", where }) },
    ...(where ? [] : connecting(state, 18).map(({ kind, label, icon, go }) => ({ id: `connect-${kind}`, name: label, icon, go }))),
    ...(projects && !where && !isEnded(state) ? [{ id: "new-project", name: "New project", icon: <Plus size={16} />, go: () => askProject({ what: "new" }) }] : []),
    ...(apps && !where ? [{ id: "new-app", name: "New app", icon: <Plus size={16} />, go: () => askApp({ what: "new" }) }] : []),
    ...(lessons ? [{ id: "new-lesson", name: "New lesson", icon: <Plus size={16} />, go: () => open({ lessonId: "" }, where) }] : []),
    ...(where ? [] : mates.flatMap((m) => (theirs[m.id] ?? []).map((r) => ({ id: r.id, name: r.name, of: m.name, icon: <CalendarClock size={15} />, go: () => showPanel("routines", m.id) })))),
  ];
  const found = all.filter((x) => x.name.toLowerCase().includes(text.trim().toLowerCase())), on = Math.min(at, found.length - 1);
  useEffect(() => { void list.current?.children[on]?.scrollIntoView({ block: "nearest" }); }, [on]);
  const go = (i: number) => { const x = found[i]; if (x) { onClose(); x.go(); } };
  return (
    <Dialog title={title} bare onClose={onClose}>
      <input data-focus role="combobox" aria-expanded aria-controls="go-to" aria-activedescendant={found[on] && `go-${found[on].id}`} aria-label={title} placeholder={title} value={text} onChange={(e) => { setText(e.target.value); setAt(0); }}
        onKeyDown={(e) => {
          const by = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
          if (by && found.length) { e.preventDefault(); setAt((on + by + found.length) % found.length); }
          if (e.key === "Enter" && !e.nativeEvent.isComposing) { e.preventDefault(); go(on); }
        }}
        className="plain-focus h-9 w-full border-b border-line bg-transparent px-3" />
      <div ref={list} id="go-to" role="listbox" aria-label={title} className="max-h-[308px] overflow-y-auto p-1">
        {found.map((x, i) => (
          <div key={x.id} id={`go-${x.id}`} role="option" aria-selected={i === on} onMouseMove={() => setAt(i)} onClick={() => go(i)} className={cn("flex h-7 items-center gap-2 rounded-md px-2", i === on && "bg-tint/14")}>
            <span className="flex w-[18px] shrink-0 justify-center">{x.icon}</span><span className="min-w-0 truncate">{x.name}</span>{x.of && <span className="ml-auto max-w-24 shrink-0 truncate pl-2 text-xs text-muted-foreground">{x.of}</span>}
          </div>
        ))}
      </div>
    </Dialog>
  );
}
