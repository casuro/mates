"use client";

import type { ReactNode } from "react";
import { PAGE_TITLE } from "@/components/brand/page-type";
import { NotificationBell } from "@/components/ui/notification-bell";
import { Separator } from "@/components/ui/separator";
import { SidebarTrigger } from "@/components/ui/sidebar";
import { cn } from "@/lib/utils";
import { LibraryAdd } from "./library-add";
import { LibraryList } from "./library-list";
import { useLibrary } from "./use-library";

/** The Library as a page: on a phone, where the sidebar is away, and where there are no apps to make. */
export function LibraryFrame({ add, bell, children }: { add: ReactNode; bell?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex min-h-[100dvh] min-w-0 flex-col">
      <header className="sticky top-0 z-10 flex h-12 shrink-0 items-center gap-2 bg-background px-4">
        <SidebarTrigger className="-ml-1" />
        <Separator orientation="vertical" className="mr-2 data-[orientation=vertical]:h-4" />
        <div className="ml-auto flex items-center gap-2">{bell}</div>
      </header>
      <div className="mx-auto w-full max-w-2xl px-4 pt-4 pb-16 sm:px-6">
        <div className="mb-3 flex items-center justify-between px-2">
          <h1 className={cn(PAGE_TITLE, "text-left")}>Library</h1>
          {add}
        </div>
        {children}
      </div>
    </div>
  );
}

export function LibraryPage() {
  const { items, appsEnabled } = useLibrary();
  return (
    <LibraryFrame add={<LibraryAdd apps={appsEnabled === true} />} bell={<NotificationBell />}>
      <LibraryList items={items} pathname="/library" />
    </LibraryFrame>
  );
}
