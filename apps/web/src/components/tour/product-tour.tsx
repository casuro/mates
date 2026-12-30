"use client";

import { useCallback, useMemo } from "react";
import { usePathname } from "next/navigation";
import { useUser } from "@clerk/nextjs";
import { useMutation, useQuery } from "convex/react";
import { NextStep, NextStepProvider } from "nextstepjs";
import { useTheme } from "next-themes";
import { api } from "../../../convex/_generated/api";
import { useIsAdmin } from "@/hooks/use-is-admin";
import { useAccount } from "@/components/account-provider";
import { buildTourSteps } from "./steps";
import { TourCard } from "./tour-card";
import { announceTourEnded } from "@/components/missions/missions-guide";

/**
 * Mounts the NextStep tour system around the authed app shell. Persists
 * completion on start, skip, and finish so the tour never auto-triggers twice.
 */
export function ProductTour({ children }: { children: React.ReactNode }) {
  const { user } = useUser();
  const { isAdmin } = useIsAdmin();

  const convexUser = useQuery(
    api.core.users.main.getUser,
    user ? { clerkId: user.id } : "skip"
  );
  const markProductTourSeen = useMutation(
    api.core.users.main.markProductTourSeen
  );

  // The tour ends on the person's own Executive Assistant, made for them
  // when they joined (convex/mates/defaults.ts).
  const { accountId: orgId } = useAccount();
  const assistant = useQuery(
    api.mates.index.executiveAssistant,
    orgId ? { organizationId: orgId } : "skip"
  );
  const executiveAssistantPath = assistant ? `/mates/${assistant.mateId}` : null;
  const appsEnabled =
    useQuery(api.microApps.flag.enabled, orgId ? { organizationId: orgId } : "skip") === true;
  const onHome = usePathname() === "/";
  const steps = useMemo(
    () => buildTourSteps({ isAdmin, appsEnabled, executiveAssistantPath, onHome }),
    [isAdmin, appsEnabled, executiveAssistantPath, onHome]
  );

  // Must be stable: NextStep re-runs its onStart effect whenever this
  // callback's identity changes, so an inline function would fire the
  // mutation on every render and cause write conflicts.
  const convexUserId = convexUser?._id;
  const persistSeen = useCallback(() => {
    if (!convexUserId) return;
    markProductTourSeen({}).catch((error) => {
      console.error("Failed to mark product tour as seen:", error);
    });
  }, [convexUserId, markProductTourSeen]);

  // Reaching the tour's last step is a mission (convex/missions): the
  // server pays it once. Skipping is not finishing, so onSkip does not.
  const completeTour = useMutation(api.missions.index.completeTour);
  const finished = useCallback(() => {
    persistSeen();
    announceTourEnded(false);
    if (!orgId) return;
    completeTour({ organizationId: orgId }).catch((error) => {
      console.error("Failed to complete the tour mission:", error);
    });
  }, [persistSeen, completeTour, orgId]);

  const skipped = useCallback(() => {
    persistSeen();
    announceTourEnded(true);
  }, [persistSeen]);

  // The dimming around the spotlight: the brand dark on a light page; on a
  // dark one that is the page's own colour, so it is black and deeper.
  const dark = useTheme().resolvedTheme === "dark";

  return (
    <NextStepProvider>
      <NextStep
        steps={steps}
        cardComponent={TourCard}
        shadowRgb={dark ? "0, 0, 0" : "16, 18, 26"}
        shadowOpacity={dark ? "0.72" : "0.55"}
        onStart={persistSeen}
        onComplete={finished}
        onSkip={skipped}
        disableConsoleLogs
      >
        {children}
      </NextStep>
    </NextStepProvider>
  );
}
