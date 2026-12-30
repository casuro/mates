"use client";

import { ReactNode } from "react";
import { useUserSync } from "@/hooks/useUserSync";
import { AccountProvider } from "@/components/account-provider";
import { AccountOnboarding } from "@/components/auth/account-onboarding";
import { AnalyticsIdentitySync } from "@/components/analytics-provider";
import { FirstStartGate } from "@/components/team/first-start";
import { AccountDialog } from "@/components/team/account-dialog";
import { SessionWatch } from "@/components/team/session-watch";

interface AuthenticatedWrapperProps {
  children: ReactNode;
}

/**
 * Wrapper component that ensures user sync happens on every authenticated page load.
 * This handles the case where candidates are invited by email and then sign up with Clerk.
 * Sync happens in the background without blocking the UI.
 */
export function AuthenticatedWrapper({ children }: AuthenticatedWrapperProps) {
  // Trigger user sync in the background - no loading screen
  const { isSynced } = useUserSync();

  // Always render children immediately
  return <>
    <SessionWatch />
    <AccountOnboarding userSynced={isSynced}>
    <AccountProvider userSynced={isSynced}>
      {isSynced && <AnalyticsIdentitySync />}
      <FirstStartGate>{children}</FirstStartGate>
      <AccountDialog />
    </AccountProvider>
    </AccountOnboarding>
  </>;
}
