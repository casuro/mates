"use client";

import { useEffect, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { useQuery } from "convex/react";
import { Books, CaretRight, FolderSimple } from "@phosphor-icons/react/ssr";
import { api } from "../../../convex/_generated/api";
import { useAccount } from "@/components/account-provider";
import {
  SidebarGroup,
  SidebarGroupContent,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
} from "@/components/ui/sidebar";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { AppCover } from "./app-cover";
import { PlaybooksModal } from "./playbooks-modal";
import type { AppStatus, AppSummary } from "./types";
import { LINE } from "@/components/brand/corners";

// The second sidebar column on the Apps pages. Two things: Playbooks, which
// opens the library over the page, and Your apps, which folds open to every
// app of the workspace, the one open marked, each a small picture of its
// first page beside its name and state.

const STATUS_WORD: Record<AppStatus, string> = { draft: "Draft", live: "Live", paused: "Paused", deleted: "Deleted" };
const APPS_OPEN_KEY = "casuro.apps.sidebar.apps";
const ROW = "h-8 cursor-pointer gap-2 px-2 text-[13px] text-casuro-dark";

// Whether Your apps is folded open: the person's own choice, kept in their
// browser. Open until they fold it.
function useAppsOpen() {
  const [open, setOpen] = useState(true);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- read once after mount: the server cannot know a browser's choice
    setOpen(window.localStorage.getItem(APPS_OPEN_KEY) !== "0");
  }, []);
  const toggle = () =>
    setOpen((was) => {
      window.localStorage.setItem(APPS_OPEN_KEY, was ? "0" : "1");
      return !was;
    });
  return [open, toggle] as const;
}

export function AppsSidebarPanel() {
  const router = useRouter();
  const pathname = usePathname();
  const { accountId } = useAccount();
  const apps = useQuery(api.microApps.apps.list, accountId ? { organizationId: accountId } : "skip") as
    | AppSummary[]
    | undefined;
  const [appsOpen, toggleApps] = useAppsOpen();
  const [library, setLibrary] = useState(false);

  return (
    <SidebarGroup className="px-1.5 py-1">
      <SidebarGroupContent>
        <SidebarMenu className="gap-0.5">
          <SidebarMenuItem>
            <SidebarMenuButton onClick={() => setLibrary(true)} className={ROW}>
              <Books className="size-4 shrink-0" />
              <span className="truncate">Playbooks</span>
            </SidebarMenuButton>
          </SidebarMenuItem>
          <SidebarMenuItem>
            <SidebarMenuButton onClick={toggleApps} aria-expanded={appsOpen} className={ROW}>
              <FolderSimple className="size-4 shrink-0" />
              <span className="min-w-0 flex-1 truncate">Your apps</span>
              <CaretRight className={cn("size-3 shrink-0 text-casuro-dark/45 transition-transform duration-150", appsOpen && "rotate-90")} />
            </SidebarMenuButton>
          </SidebarMenuItem>
          {!appsOpen
            ? null
            : apps === undefined
              ? [0, 1, 2].map((i) => (
                  <SidebarMenuItem key={i} className="flex h-12 items-center gap-2.5 px-2">
                    <Skeleton className={cn(LINE, "aspect-[1200/630] w-14 shrink-0")} />
                    <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                      <Skeleton className="h-2.5 w-4/5" />
                      <Skeleton className="h-2 w-2/5" />
                    </div>
                  </SidebarMenuItem>
                ))
              : apps.length === 0
                ? (
                    <SidebarMenuItem className="px-2 py-1.5 text-[12px] text-casuro-dark/45">No apps yet</SidebarMenuItem>
                  )
                : apps.map((app) => {
                    const href = `/apps/${app._id}`;
                    return (
                      <SidebarMenuItem key={app._id}>
                        <SidebarMenuButton
                          onClick={() => router.push(href)}
                          isActive={pathname === href || pathname.startsWith(`${href}/`)}
                          title={app.name}
                          className="h-12 cursor-pointer gap-2.5 px-2"
                        >
                          <AppCover url={app.coverUrl} name={app.name} className={cn(LINE, "w-14 shrink-0 text-[8px]")} />
                          <span className="flex min-w-0 flex-1 flex-col">
                            <span className="truncate text-[13px] leading-[18px] text-casuro-dark">{app.name}</span>
                            <span className="truncate text-[11px] leading-4 text-casuro-dark/55">
                              {STATUS_WORD[app.status]}
                              {app.liveReleaseNumber ? ` · v${app.liveReleaseNumber}` : ""}
                            </span>
                          </span>
                        </SidebarMenuButton>
                      </SidebarMenuItem>
                    );
                  })}
        </SidebarMenu>
      </SidebarGroupContent>
      <PlaybooksModal open={library} onOpenChange={setLibrary} />
    </SidebarGroup>
  );
}
