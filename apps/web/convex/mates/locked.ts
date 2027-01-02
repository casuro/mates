import { ConvexError } from "convex/values";
import type { Doc } from "../_generated/dataModel";

// A mate added from a link (links.ts) does what a stranger wrote. Until its
// owner presses Allow on its page (links.ts `allow`, which takes the owner's
// own sign-in and nothing else) it only talks: what it is given to start from
// has no computer, sign-ins, plugins, channels or phone (index.ts seedFor),
// and each way a tool of it has into those asks here again.

/** Whether its owner has yet to allow it. One from a link that says nothing of it is locked; any other mate never is. */
export const isLocked = (mate: Pick<Doc<"mates">, "fromLink" | "allowedAt">): boolean => mate.fromLink !== undefined && mate.allowedAt === undefined;

export function requireAllowed(mate: Pick<Doc<"mates">, "fromLink" | "allowedAt">): void {
  if (isLocked(mate)) throw new ConvexError("This mate was added from a link. Its owner has to press Allow on its page first.");
}
