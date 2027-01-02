"use client";

import type { ReactNode } from "react";
import { usePathname } from "next/navigation";
import { SidebarGroup, SidebarGroupContent } from "@/components/ui/sidebar";
import { LibraryAdd } from "./library-add";
import { LibraryList } from "./library-list";
import { useLibrary } from "./use-library";

/** Its name and its "+", as tall as the page's own header; it stays put while the list scrolls. */
export function LibraryPanelHeader({ children }: { children: ReactNode }) {
  return (
    <div className="sticky top-0 z-10 flex h-12 shrink-0 items-center justify-between bg-sidebar pr-2.5 pl-3.5">
      <div className="font-display text-[19px] leading-none font-medium tracking-[-0.01em] text-foreground">Library</div>
      {children}
    </div>
  );
}

/** The second sidebar column on the Library's pages: every app and lesson. */
export function LibrarySidebarPanel() {
  const pathname = usePathname() || "/library";
  const { items, appsEnabled } = useLibrary();
  return (
    <>
      <LibraryPanelHeader>
        <LibraryAdd apps={appsEnabled === true} />
      </LibraryPanelHeader>
      <SidebarGroup className="px-1.5 py-1">
        <SidebarGroupContent>
          <LibraryList items={items} pathname={pathname} />
        </SidebarGroupContent>
      </SidebarGroup>
    </>
  );
}
