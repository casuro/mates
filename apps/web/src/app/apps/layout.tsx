"use client";

import { usePathname } from "next/navigation";
import { SidebarInset } from "@/components/ui/sidebar";
import { AppsGate } from "@/components/apps/apps-gate";

// Every Apps page sits beside the sidebar, but for the sign-in handoff
// (/apps/open/<slug>), which stands alone (components/sidebar-root.tsx) and
// is not gated on the workspace the person is in: the app they are opening
// may belong to another one, and issueHandoff decides.
export default function AppsLayout({ children }: { children: React.ReactNode }) {
  const pathname = usePathname() || "/apps";
  const handoff = pathname.startsWith("/apps/open/");
  if (handoff) return <>{children}</>;
  return (
    <SidebarInset className="min-w-0">
      <AppsGate>{children}</AppsGate>
    </SidebarInset>
  );
}
