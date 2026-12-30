// Ported from Orca (MIT, see THIRD_PARTY_NOTICES.md): components/right-sidebar, with activity-bar/activity-bar-buttons.tsx.
import { useCan } from "./cloud";
import { useScene } from "./first/scene";
import { CalendarClock, Folder, Home, Monitor, PanelRight, Phone } from "./icons";
import { attempt, cn, useCovered } from "./lib";
import { usePanel, type PanelName } from "./panes";
import ComputerPanel from "./panels/ComputerPanel";
import HomePanel from "./panels/HomePanel";
import { NotesDialog } from "./panels/NotesDialog";
import PhonePanel from "./panels/PhonePanel";
import RoutinesPanel from "./panels/RoutinesPanel";
import { frameButton } from "./Shell";

const TABS = [{ id: "home", name: "Home", icon: Home }, { id: "computer", name: "Computer", icon: Monitor }, { id: "routines", name: "Routines", icon: CalendarClock }, { id: "phone", name: "Phone", icon: Phone }] satisfies { id: PanelName; name: string; icon: unknown }[];
const pill = "flex h-7 items-center justify-center rounded-md text-xs font-medium transition-colors";
const quiet = "w-7 shrink-0 text-muted-foreground hover:bg-pill-hover-bg hover:text-foreground";

/** The panel at the right, about one mate: a row of icon tabs, the open one with its word. App.tsx gives it its width and its edge. */
export function RightPanel({ mateId }: { mateId: string }) {
  const { name: asked, show, toggle } = usePanel(), covered = useCovered(), can = useCan(mateId), scene = useScene();
  const has = (id: PanelName) => (id === "computer" ? can.browser || can.computer : id === "phone" ? can.phone : true), name = has(asked) ? asked : "home";
  return (
    <aside aria-label="Side panel" className="flex min-h-0 min-w-0 flex-1 flex-col">
      <header className="drag flex h-9 shrink-0 items-center border-b border-sidebar-border">
        <div className="flex min-w-0 flex-1 items-center gap-0.5 pl-2">
          {TABS.filter((t) => has(t.id)).map(({ id, name: title, icon: I }) => {
            const on = name === id;
            return (
              <button key={id} type="button" aria-label={title} title={on ? undefined : title} aria-current={on ? "page" : undefined} onClick={() => show(id)} className={cn(pill, on ? "min-w-0 gap-1.5 bg-tint/7 px-2 text-foreground" : quiet)}>
                <I size={14} className="shrink-0" />{on && <span className="truncate">{title}</span>}
              </button>
            );
          })}
          {can.files && <button type="button" aria-label="Open the folder" title="Open the folder" onClick={() => void attempt(window.api.openFiles(mateId))} className={cn(pill, quiet)}><Folder size={14} /></button>}
        </div>
        <button type="button" aria-label="Hide the side panel" title="Hide the side panel" onClick={toggle} className={cn(frameButton, "mr-2")}>
          <PanelRight size={16} />
        </button>
      </header>
      <div className="flex min-h-0 flex-1 flex-col bg-sidebar text-sidebar-foreground">
        {scene?.panelBody ? scene.panelBody : name === "home" ? <HomePanel key={mateId} mateId={mateId} />
          : name === "computer" ? <ComputerPanel mateId={mateId} covered={covered} />
          : name === "phone" ? <PhonePanel mateId={mateId} />
          : <div className="min-h-0 flex-1 overflow-y-auto py-3 pr-2 pl-3.5"><RoutinesPanel mateId={mateId} /></div>}
      </div>
      <NotesDialog mateId={mateId} />
    </aside>
  );
}
