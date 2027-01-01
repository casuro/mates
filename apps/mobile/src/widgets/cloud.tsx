import { useMemo } from "react";
import { useRouter } from "expo-router";
import { useQuery } from "convex/react";
import { useApprovals } from "@/components/approvals/use-approvals";
import { useOwnServer } from "@/lib/connection";
import { api } from "@/lib/convex";
import { useAccount } from "@/lib/session";
import { useWidgetFeed } from "./feed";
import { useMateLinks } from "./links";
import type { Source } from "./snapshot";
import { useSeenWorking } from "./working";

/** Draws nothing: tells the widgets of the mates on Mates Cloud or a server, and opens what they link to. */
export function CloudWidgets() {
  const router = useRouter();
  const account = useAccount();
  const own = useOwnServer();
  const mates = useQuery(api.mates.index.list, { organizationId: account._id });
  const approvals = useApprovals();
  const working = useSeenWorking();

  const known = useMemo<Source[] | null>(
    () =>
      mates && approvals
        ? mates.map((mate) => {
            const seen = working.get(mate._id);
            return {
              id: mate._id,
              name: mate.name,
              shape: mate.shape,
              at: mate.lastMessageAt ?? null,
              needs: Math.max(0, ...approvals.filter((one) => one.mateId === mate._id).map((one) => one.expiresAt)),
              workingAt: seen === null ? "now" : seen,
            };
          })
        : null,
    [mates, approvals, working],
  );
  useWidgetFeed(own ? "server" : "cloud", account._id, known);
  useMateLinks(known, "/mate", (mateId) =>
    // A copy further down comes up, and is not opened a second time.
    router.push({ pathname: "/mate/[mateId]", params: { mateId } }, { dangerouslySingular: true }),
  );
  return null;
}
