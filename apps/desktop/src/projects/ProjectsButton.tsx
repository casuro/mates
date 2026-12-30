import { signInNow } from "../Account";
import { isEnded } from "../cloud";
import { Kanban } from "../icons";
import { cn } from "../lib";
import { open, useAppState, usePanes } from "../panes";
import { sideButton } from "../SidebarSection";
import { askProject, projectToOpen } from "./data";

/** The way to the projects, at the end of the sidebar's last row. Not there where the server has none of it, nor before anyone signed in. */
export function ProjectsButton() {
  const state = useAppState(), on = !!usePanes().projectId;
  if (!state.projects) return null;
  const go = () => {
    const project = projectToOpen(state);
    if (project) open({ projectId: project._id }); else if (isEnded(state)) signInNow(state); else askProject({ what: "new" });
  };
  return <button type="button" aria-label="Projects" title="Projects" aria-current={on ? "page" : undefined} onClick={go} className={cn(sideButton, "ml-auto", on ? "bg-worktree-sidebar-accent text-worktree-sidebar-accent-foreground" : "text-muted-foreground hover:text-foreground")}><Kanban size={16} /></button>;
}
