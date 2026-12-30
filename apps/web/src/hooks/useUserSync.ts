"use client";

import { useUser } from "@clerk/nextjs";
import { useAction } from "convex/react";
import { api } from "../../convex/_generated/api";
import { useEffect, useRef, useState } from "react";

/**
 * Hook to sync Clerk user with Convex database on every page load. Used once,
 * by AuthenticatedWrapper: a second use is a second sync at the same moment.
 * This ensures that:
 * 1. If user exists by clerkId, do nothing
 * 2. If user exists by email but no clerkId, update with clerkId
 * 3. If user doesn't exist at all, create new record
 */
export function useUserSync() {
  const { user, isLoaded } = useUser();
  const syncUser = useAction(api.core.users.main.syncUserFromClerk);
  const hasSynced = useRef(false);
  const [isSynced, setIsSynced] = useState(false);
  const [isSyncing, setIsSyncing] = useState(false);

  useEffect(() => {
    if (!isLoaded || !user || hasSynced.current) {
      return;
    }

    // Before the call: the effect runs again while it is out (a new user
    // object, React checking effects in development), and one is enough.
    hasSynced.current = true;
    setIsSyncing(true);

    const syncUserData = async () => {
      try {
        // Who is signed in, and their email, come from the session.
        await syncUser({
          firstName: user.firstName,
          lastName: user.lastName,
          imageUrl: user.imageUrl,
        });

        setIsSynced(true);
      } catch (error) {
        // Still mark as synced so the UI is not blocked: a returning user's
        // record already exists, and a blank screen would hide the failure.
        console.error("[useUserSync] user sync failed", error);
        setIsSynced(true);
      } finally {
        setIsSyncing(false);
      }
    };

    syncUserData();
  }, [isLoaded, user, syncUser]);

  return {
    isLoaded,
    isSynced,
    isSyncing,
  };
}
