"use client";

import { ProtectedPage } from "@/components/access-guard";
import { SidebarInset } from "@/components/ui/sidebar";

// /projects/<id>: one project's board, the list of them being in the mates
// sidebar (SidebarProjects). As tall as the window: the lanes scroll, not
// the page.

export default function ProjectsLayout({ children }: { children: React.ReactNode }) {
  return (
    <SidebarInset className="min-w-0">
      <ProtectedPage>
        <div className="flex h-[100dvh] min-w-0 flex-col">{children}</div>
      </ProtectedPage>
    </SidebarInset>
  );
}
