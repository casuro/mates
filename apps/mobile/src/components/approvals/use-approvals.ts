import { useEffect, useState } from "react";
import { useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "@/lib/convex";
import { useAccount } from "@/lib/session";
import { approvalsHere } from "./request";

export type Request = FunctionReturnType<typeof api.mates.approvals.pendingForOwner>[number];

/** Everything the person's mates wait on them for, newest first; undefined while it loads. */
export function useApprovals(): Request[] | undefined {
  const account = useAccount();
  return useQuery(api.mates.approvals.pendingForOwner, { organizationId: account._id });
}

/** How many requests one mate waits on its owner for. */
export function useWaiting(mateId: string): number {
  return approvalsHere(useApprovals(), mateId).length;
}

/** The time, for "20 h left". */
export function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}
