"use client";

import * as React from "react";
import { usePathname } from "next/navigation";
import { useSidebar } from "@/components/ui/sidebar";

/**
 * On a phone the sidebar is a sheet over the page. Picking a page from the
 * panel (a mate, a settings page, an app) closes it, so the page is
 * what you see; moving to another section from the icon strip keeps it
 * open, since the next thing wanted is that section's panel.
 */
export function useCloseSheetOnPick(section: string) {
  const pathname = usePathname();
  const { setOpenMobile } = useSidebar();
  const last = React.useRef({ pathname, section });

  React.useEffect(() => {
    const before = last.current;
    last.current = { pathname, section };
    if (before.pathname !== pathname && before.section === section) {
      setOpenMobile(false);
    }
  }, [pathname, section, setOpenMobile]);
}
