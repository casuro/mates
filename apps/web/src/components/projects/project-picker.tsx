"use client";

import { CaretDown } from "@phosphor-icons/react/dist/ssr/CaretDown";
import { Tray } from "@phosphor-icons/react/dist/ssr/Tray";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import type { Project } from "@/lib/project-board";

/** Where a card in the default project or an Inbox goes: another project. `from` is the one it is in. */
export function ProjectPicker({ from, projects, disabled, onPick }: { from: string; projects: Project[]; disabled: boolean; onPick: (projectId: string) => void }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          disabled={disabled}
          aria-label="Move to a project"
          className="flex h-8 max-w-full min-w-0 cursor-pointer items-center gap-2 rounded-lg px-2 text-sm text-casuro-dark outline-hidden transition-colors hover:bg-casuro-muted focus-visible:ring-2 focus-visible:ring-casuro-dark/30 disabled:opacity-50 data-[state=open]:bg-casuro-muted"
        >
          <Tray aria-hidden className="size-5 shrink-0 text-muted-foreground" />
          <span className="min-w-0 truncate">{from}</span>
          <CaretDown aria-hidden className="size-3 shrink-0 text-muted-foreground" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" collisionPadding={12} className="max-h-72 w-60 overflow-y-auto">
        {projects.map((project) => (
          <DropdownMenuItem key={project._id} onSelect={() => onPick(project._id)} className="cursor-pointer">
            <span className="min-w-0 truncate">{project.name}</span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
