"use client";

import { useEffect, useRef } from "react";
import { usePathname } from "next/navigation";
import { useUser } from "@clerk/nextjs";
import { useQuery } from "convex/react";
import { useNextStep } from "nextstepjs";
import { api } from "../../../convex/_generated/api";
import { useIsAdmin } from "@/hooks/use-is-admin";
import { useSidebar } from "@/components/ui/sidebar";
import { CASURO_TOUR } from "./steps";

const AUTO_START_KEY = "casuro:tour-autostarted";

/**
 * Auto-starts the product tour for first-time users landing on Home (/).
 * Renders nothing. Must be mounted inside NextStepProvider and SidebarProvider.
 */
export function TourAutoStart() {
  const pathname = usePathname();
  const { user, isLoaded } = useUser();
  const { isLoading: isAdminLoading } = useIsAdmin();
  const { startNextStep } = useNextStep();
  const { setOpen } = useSidebar();
  const firedRef = useRef(false);

  const convexUser = useQuery(
    api.core.users.main.getUser,
    isLoaded && user ? { clerkId: user.id } : "skip"
  );

  useEffect(() => {
    if (firedRef.current) return;
    if (pathname !== "/") return;
    // Wait for auth, the Convex user record, and the admin check (the step
    // list depends on it) before deciding.
    if (!isLoaded || !user || convexUser === undefined || isAdminLoading) return;
    if (!convexUser) return;
    // Users who saw the old welcome modal already onboarded - don't force
    // the new tour on them; they can replay it from the sidebar.
    if (convexUser.hasSeenProductTour || convexUser.hasSeenWelcomeModal) return;
    // Persona targets live in the desktop-only sidebar detail panel.
    if (window.innerWidth < 768) return;
    if (sessionStorage.getItem(AUTO_START_KEY)) return;

    firedRef.current = true;
    sessionStorage.setItem(AUTO_START_KEY, "1");

    // Let the page loader and entry animations settle before spotlighting.
    // Intentionally no cleanup: dependency identity changes (e.g. convexUser
    // updating when lastSeenAt syncs) re-run this effect within the delay
    // window and must not cancel the scheduled one-shot start; firedRef
    // guarantees it is only scheduled once.
    setTimeout(() => {
      if (window.location.pathname !== "/") return;
      setOpen(true);
      startNextStep(CASURO_TOUR);
    }, 600);
  }, [
    pathname,
    isLoaded,
    user,
    convexUser,
    isAdminLoading,
    setOpen,
    startNextStep,
  ]);

  return null;
}
