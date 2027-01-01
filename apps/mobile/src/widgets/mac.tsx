import { useMemo } from "react";
import { useRouter } from "expo-router";
import { useConnection } from "@/lib/connection";
import { faceOf } from "@/mac/face";
import { useMacPart } from "@/mac/provider";
import { useWidgetFeed } from "./feed";
import { useMateLinks } from "./links";
import type { Source } from "./snapshot";

/** Draws nothing: tells the widgets of the mates on the person's Mac, and opens what they link to. */
export function MacWidgets() {
  const router = useRouter();
  const { connection } = useConnection();
  const state = useMacPart((now) => now.state);
  const here = useMacPart((now) => now.here);

  const known = useMemo<Source[] | null>(
    () =>
      state &&
      state.mates.map((mate) => ({
        id: mate.id,
        name: mate.name,
        shape: faceOf(mate),
        at: mate.last?.at ?? null,
        needs: mate.status === "waiting" || state.needs.some((need) => need.mateId === mate.id) ? "open" : null,
        workingAt: mate.status === "working" ? "now" : null,
      })),
    [state],
  );
  // While the Mac is away, who waits or works there is not known, and what the widgets have runs out by itself.
  useWidgetFeed("mac", connection?.kind === "mac" ? connection.key : "", here ? known : null);
  useMateLinks(known, "/on-mac/mate", (mateId) =>
    // A copy further down comes up, and is not opened a second time.
    router.push({ pathname: "/on-mac/mate/[mateId]", params: { mateId } }, { dangerouslySingular: true }),
  );
  return null;
}
