"use client";

import { useQuery } from "convex/react";
import { api } from "../../convex/_generated/api";
import { useAccount } from "@/components/account-provider";

/**
 * Returns whether the current user has admin or owner role in the current org.
 * `isLoading` is true while the query is in flight.
 */
export function useIsAdmin(): { isAdmin: boolean; isLoading: boolean } {
  const { accountId } = useAccount();

  const result = useQuery(
    api.core.auth.index.isOrgAdmin,
    accountId ? { organizationId: accountId } : "skip"
  );

  if (result === undefined) {
    return { isAdmin: false, isLoading: true };
  }

  return { isAdmin: result, isLoading: false };
}
