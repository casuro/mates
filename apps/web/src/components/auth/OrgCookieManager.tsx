"use client";

import { useEffect } from "react";
import { useUser } from "@clerk/nextjs";
import { setCurrentOrgIdCookie } from "@/lib/org-cookie";

/**
 * OrgCookieManager monitors authentication state and clears the org cookie
 * when the user signs out. This prevents stale organization cookies from
 * causing "Authentication Required" errors for different users on the same browser.
 */
export function OrgCookieManager() {
  const { isSignedIn, isLoaded } = useUser();

  useEffect(() => {
    // Only act when Clerk has fully loaded
    if (!isLoaded) {
      return;
    }

    // If user is not signed in and Clerk has loaded, clear the org cookie
    if (!isSignedIn) {
      console.log("🧹 [OrgCookieManager] User not signed in, clearing org cookie");
      setCurrentOrgIdCookie(null);
    }
  }, [isSignedIn, isLoaded]);

  return null;
}
