import type { ReactNode } from "react";
import { SidebarInset } from "@/components/ui/sidebar";

export default function LibraryLayout({ children }: { children: ReactNode }) {
  return <SidebarInset className="min-w-0">{children}</SidebarInset>;
}
