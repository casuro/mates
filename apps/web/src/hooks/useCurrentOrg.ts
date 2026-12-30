"use client";

import { useSyncExternalStore } from "react";
import { getCurrentOrgIdFromCookie } from "@/lib/org-cookie";

/** The cookie as last read: when the page came up, and when this app changed it. Not on every render, or another server's tab would switch this one. */
let read: string | null = null;

function subscribe(changed: () => void) {
  const again = () => {
    read = getCurrentOrgIdFromCookie();
    changed();
  };
  read = getCurrentOrgIdFromCookie();
  window.addEventListener("storage", again);
  window.addEventListener("organizationChanged", again); // lib/org-cookie.ts
  return () => {
    window.removeEventListener("storage", again);
    window.removeEventListener("organizationChanged", again);
  };
}

/**
 * The account the cookie names, which is only a claim: every port of a host
 * shares its cookies, so it can be another server's. Only what has the server
 * check it reads this (AccountProvider, AccountOnboarding); everything else
 * takes the confirmed account from useAccount.
 */
export function useCurrentOrgId() {
  return useSyncExternalStore(subscribe, () => read, () => null);
}
