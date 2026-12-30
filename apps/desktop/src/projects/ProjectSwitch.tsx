import { Archive, ChevronDown, Ellipsis, Pencil } from "../icons";
import { Menu, type MenuItem } from "../kit";
import { swap, useAppState } from "../panes";
import type { Project } from "../types";
import { askProject } from "./data";
import { listed } from "./order";

/** So many are found by their names. */
const MANY = 10;
const noteOf = (p: Project, still: boolean) => [p.visibility === "me" && !p.inbox && "Only me", !still && p.needsYou > 0 && `${p.needsYou} waiting`].filter(Boolean).join(", ");

/** The name of the board's project, which opens the others in its place, and what can be done with it. */
export function ProjectSwitch({ project, still }: { project: Project; still: boolean }) {
  const all = listed(useAppState().projects ?? []), projectId = project._id;
  const items: MenuItem[] = [
    ...all.map((p) => ({ label: p.name, checked: p._id === projectId, ...(noteOf(p, still) ? { note: noteOf(p, still) } : {}), onPick: () => swap(projectId, { projectId: p._id }) })),
    ...(still ? [] : ["line" as const, { label: "New project", onPick: () => askProject({ what: "new", from: projectId }) }]),
  ];
  return (
    <div className="flex min-w-0 flex-1 items-center gap-0.5">
      <h1 className="-ml-1.5 min-w-0">
        <Menu label={`${project.name}, switch project`} items={items} width={240} {...(all.length > MANY ? { find: "Find a project" } : {})} className="flex h-7 min-w-0 items-center gap-1 rounded-md px-1.5 text-[14px] leading-5 font-medium transition-colors hover:bg-tint/8 aria-expanded:bg-tint/8"
          trigger={<><span className="truncate">{project.name}</span><ChevronDown size={14} className="shrink-0 text-muted-foreground" /></>} />
      </h1>
      {!still && !project.inbox && <Menu label={`More for ${project.name}`} trigger={<Ellipsis size={16} />} items={[
        { label: "Rename", icon: <Pencil size={15} />, onPick: () => askProject({ what: "rename", projectId }) },
        ...(project.isDefault ? [] : [{ label: "Archive", icon: <Archive size={15} />, onPick: () => askProject({ what: "archive", projectId }) }]),
      ]} />}
    </div>
  );
}
