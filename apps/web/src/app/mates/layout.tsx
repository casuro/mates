"use client";

import { SidebarInset } from "@/components/ui/sidebar";

export default function MatesLayout({ children }: { children: React.ReactNode }) {
  return <SidebarInset>{children}</SidebarInset>;
}
