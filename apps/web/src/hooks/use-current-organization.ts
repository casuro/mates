"use client";

import { useQuery } from "convex/react";
import { api } from "../../convex/_generated/api";
import { useAccount } from "@/components/account-provider";

/**
 * The selected account (components/account-provider.tsx) as Convex has it.
 * Replaces Clerk's `useOrganization()` (Path B). Same interface so callers
 * can swap with minimal churn:
 *
 *   const { organization, isLoaded } = useCurrentOrganization();
 *
 * `organization` is the Convex `organizations` row, not Clerk's shape — so
 * fields are `name`, `slug`, `imageUrl`, etc. as defined in the schema.
 */
export function useCurrentOrganization() {
  const { accountId } = useAccount();

  const organization = useQuery(
    api.core.organizations.main.getOrganizationById,
    accountId ? { id: accountId } : "skip",
  );

  return {
    organization: organization ?? null,
    isLoaded: organization !== undefined,
  };
}
