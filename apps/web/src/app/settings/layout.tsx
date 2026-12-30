"use client";

import { useEffect } from "react";
import { usePathname, useRouter } from "next/navigation";
import { SidebarInset } from "@/components/ui/sidebar";
import { useAccount } from "@/components/account-provider";
import { useIsAdmin } from "@/hooks/use-is-admin";
import { SETTINGS_HOME, canOpenSettingsPage, settingsPageForPath } from "@/lib/settings-pages";

// Settings is open to everyone in an account; which pages a person may open
// depends on their role (lib/settings-pages.ts).
// This sends a person away from a page that is not theirs; the server
// refuses its data either way.
export default function SettingsLayout({ children }: { children: React.ReactNode }) {
  const pathname = usePathname() || SETTINGS_HOME;
  const router = useRouter();
  const { accountKind } = useAccount();
  const { isAdmin, isLoading } = useIsAdmin();

  const def = settingsPageForPath(pathname);
  // An admin-only page waits for the role; the rest need no answer.
  const waiting = accountKind === "unknown" || (isLoading && (def?.adminOnly ?? true));
  const allowed = !!def && !waiting && canOpenSettingsPage(def, { isAdmin });

  useEffect(() => {
    if (!waiting && !allowed) router.replace(SETTINGS_HOME);
  }, [waiting, allowed, router]);

  return <SidebarInset>{allowed ? children : null}</SidebarInset>;
}
