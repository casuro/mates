"use client";

import AppsPage from "@/app/apps/page";
import { useAppsEnabled } from "@/components/apps/apps-gate";
import { LibraryPage } from "@/components/library/library-page";
import { useIsMobile } from "@/hooks/use-mobile";

// The sidebar's Library. Beside its list, which the sidebar shows, there is
// the box that makes an app; on a phone the sidebar is away, so the list is
// the page. /apps is the box itself, at any width.
export default function Library() {
  const phone = useIsMobile();
  const appsEnabled = useAppsEnabled();
  if (phone || appsEnabled === false) return <LibraryPage />;
  return appsEnabled ? <AppsPage /> : null;
}
