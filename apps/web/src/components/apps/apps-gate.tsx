"use client";

import type { ReactNode } from "react";
import { useQuery } from "convex/react";
import { api } from "../../../convex/_generated/api";
import { useAccount } from "@/components/account-provider";
import { Skeleton } from "@/components/ui/skeleton";

// Apps is on only for the organizations named in MICRO_APPS_ORGS.
// The pages wait for the answer
// and say so plainly when it is off; every function refuses either way.

export function useAppsEnabled(): boolean | undefined {
  const { accountId } = useAccount();
  const enabled = useQuery(api.microApps.flag.enabled, accountId ? { organizationId: accountId } : "skip");
  if (!accountId) return undefined;
  return enabled as boolean | undefined;
}

export function AppsGate({ children }: { children: ReactNode }) {
  const enabled = useAppsEnabled();
  if (enabled === undefined) {
    return (
      <div className="space-y-3 p-6">
        <Skeleton className="h-6 w-40" />
        <Skeleton className="h-24 w-full max-w-[960px]" />
      </div>
    );
  }
  if (!enabled) {
    return (
      <div className="flex flex-1 items-center justify-center p-8 text-center text-sm text-muted-foreground">
        Apps is not on for this workspace yet.
      </div>
    );
  }
  return <>{children}</>;
}
