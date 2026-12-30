"use client";

import { createContext, useContext, useMemo } from "react";
import { useQuery } from "convex/react";
import { useUser } from "@clerk/nextjs";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { parsePrincipal } from "../../../convex/lib/mateChannels";
import type { Who } from "@/lib/project-board";
import { Face } from "@/components/mates/channel-face";
import { OutsideAgentPicture } from "@/components/mates/outside-agent";

// Who made a card and who does it, as a board draws them: a person's
// picture, a mate's own face, an outside agent's mark, always beside the
// name.

type Look = { color?: string; shape?: string };
const LooksContext = createContext<ReadonlyMap<string, Look>>(new Map());

/** Gives every face on the board its mate's whole look: a card itself names only its character. */
export function MateLooks({ organizationId, children }: { organizationId: Id<"organizations">; children: React.ReactNode }) {
  const mates = useQuery(api.mates.directory.mates, { organizationId });
  const looks = useMemo(() => {
    const found = new Map<string, Look>();
    for (const mate of mates ?? []) {
      const parsed = parsePrincipal(mate.principalId);
      if (parsed?.kind === "agent") found.set(parsed.mateId, mate.look);
    }
    return found;
  }, [mates]);
  return <LooksContext.Provider value={looks}>{children}</LooksContext.Provider>;
}

/** The reader's own id among the people, null until it is known. */
export function useMyId(): string | null {
  const { user } = useUser();
  return useQuery(api.core.users.main.getUser, user ? { clerkId: user.id } : "skip")?._id ?? null;
}

export function WhoFace({ who, size }: { who: Who; size: number }) {
  const look = useContext(LooksContext).get(who.id);
  if (who.kind === "outside") return <OutsideAgentPicture kind={who.agentKind ?? null} size={size} />;
  return (
    <Face
      size={size}
      who={
        who.kind === "mate"
          ? { name: who.name, kind: "agent", you: false, look: look ?? { shape: who.character } }
          : { name: who.name, kind: "user", you: false, imageUrl: who.imageUrl }
      }
    />
  );
}
