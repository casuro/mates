"use client";

import { useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { useMutation, useQuery } from "convex/react";
import { toast } from "sonner";
import { Archive, DotsThree, PencilSimple, Plus } from "@phosphor-icons/react/ssr";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import type { Project } from "@/lib/project-board";
import { SidebarSectionLabel } from "@/components/mates/sidebar-section";
import { SidebarMenu, SidebarMenuAction, SidebarMenuButton, SidebarMenuItem } from "@/components/ui/sidebar";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { LINE } from "@/components/brand/corners";
import { cn } from "@/lib/utils";
import { NewProject } from "./new-project-dialog";
import { said } from "./said";

const MENU_ITEM = "h-7 cursor-pointer gap-2.5 rounded-md px-2 text-[13px] text-casuro-dark";

/** The projects of the mates sidebar: each opens its board, and the + makes one. */
export function SidebarProjects({ organizationId }: { organizationId: Id<"organizations"> }) {
  const router = useRouter();
  const pathname = usePathname();
  const projects = useQuery(api.mates.projects.list, { organizationId })?.projects;
  const create = useMutation(api.mates.projects.create);
  const rename = useMutation(api.mates.projects.rename);
  const archive = useMutation(api.mates.projects.archive);
  const [creating, setCreating] = useState(false);
  const [renaming, setRenaming] = useState<Project | null>(null);

  const putAway = async (project: Project) => {
    const projectId = project._id as Id<"mateProjects">;
    try {
      await archive({ projectId, archived: true });
      if (pathname === `/projects/${project._id}`) router.push("/");
      toast.success(`${project.name} is archived`, {
        action: {
          label: "Undo",
          onClick: () => void archive({ projectId, archived: false }).catch((e: unknown) => toast.error(said(e, "Could not bring it back"))),
        },
      });
    } catch (e) {
      toast.error(said(e, "Could not archive the project"));
    }
  };

  return (
    <div>
      <div className="mt-3 flex items-center justify-between pr-1">
        <SidebarSectionLabel title="Projects" />
        <button
          type="button"
          aria-label="New project"
          title="New project"
          onClick={() => setCreating(true)}
          className={cn(LINE, "flex size-6 cursor-pointer items-center justify-center text-casuro-dark/60 outline-hidden ring-sidebar-ring transition-colors hover:bg-sidebar-accent hover:text-casuro-dark focus-visible:ring-2")}
        >
          <Plus className="size-3.5" />
        </button>
      </div>
      <SidebarMenu className="gap-0.5">
        {projects?.map((project) => {
          const href = `/projects/${project._id}`;
          return (
            <SidebarMenuItem key={project._id}>
              <SidebarMenuButton
                // A card dragged out of the default project or an Inbox is dropped here (use-card-drag.ts).
                data-project-drop={project.inbox ? undefined : project._id}
                onClick={() => router.push(href)}
                isActive={pathname === href}
                title={project.name}
                className="h-7 cursor-pointer gap-2 text-[13px] data-[over]:bg-casuro-dark/10 data-[over]:ring-1 data-[over]:ring-casuro-dark/30 data-[over]:ring-inset"
              >
                <span className="min-w-0 flex-1 truncate">{project.name}</span>
                {project.needsYou > 0 && (
                  <span
                    aria-label={`${project.needsYou} waiting for you`}
                    className={cn(
                      "flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full bg-casuro-yellow px-1 text-[10px] leading-none font-medium text-casuro-night tabular-nums",
                      // On a computer its place is the menu's while that shows.
                      !project.inbox &&
                        "md:-mr-6 md:group-focus-within/menu-item:opacity-0 md:group-hover/menu-item:opacity-0 md:group-has-data-[state=open]/menu-item:opacity-0",
                    )}
                  >
                    {project.needsYou > 99 ? "99+" : project.needsYou}
                  </span>
                )}
              </SidebarMenuButton>
              {!project.inbox && (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <SidebarMenuAction showOnHover aria-label={`${project.name} options`} className="!top-1 cursor-pointer hover:bg-casuro-dark/10">
                      <DotsThree weight="bold" />
                    </SidebarMenuAction>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent side="bottom" align="start" className="w-36 min-w-0">
                    <DropdownMenuItem onSelect={() => setRenaming(project)} className={MENU_ITEM}>
                      <PencilSimple weight="light" className="size-4" />
                      Rename
                    </DropdownMenuItem>
                    {!project.isDefault && (
                      <DropdownMenuItem onSelect={() => void putAway(project)} className={MENU_ITEM}>
                        <Archive weight="light" className="size-4" />
                        Archive
                      </DropdownMenuItem>
                    )}
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
            </SidebarMenuItem>
          );
        })}
      </SidebarMenu>

      <NewProject
        open={creating}
        onClose={() => setCreating(false)}
        onCreate={async (input) => {
          const projectId = await create({ organizationId, ...input });
          router.push(`/projects/${projectId}`);
        }}
      />
      {renaming && (
        <NewProject
          open
          project={renaming}
          onClose={() => setRenaming(null)}
          onCreate={async ({ name }) => {
            await rename({ projectId: renaming._id as Id<"mateProjects">, name });
          }}
        />
      )}
    </div>
  );
}
