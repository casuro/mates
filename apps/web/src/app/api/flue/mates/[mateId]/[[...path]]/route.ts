import type { NextRequest } from "next/server";
import { api } from "../../../../../../../convex/_generated/api";
import type { Id } from "../../../../../../../convex/_generated/dataModel";
import {
  convexAsCaller,
  flueUpstream,
  proxyError,
  proxyFlueConversation,
} from "@/lib/flue/proxy";
import { selectedAccountOf } from "@/lib/org-cookie";

// A mate's Flue conversation, reached through the app's own origin:
// /api/flue/mates/<mateId>[/abort|/attachments/:id]. The conversation id is
// the mates._id, so access is the mate's access (mates.index.getProxyTarget:
// its owner only), which also hands back the seed every send carries.

export const dynamic = "force-dynamic";

async function handle(
  req: NextRequest,
  { params }: { params: Promise<{ mateId: string; path?: string[] }> }
) {
  const { mateId, path = [] } = await params;
  const selectedAccountId = selectedAccountOf(req);
  if (!selectedAccountId) return proxyError(403, "forbidden");
  const upstream = flueUpstream("mate");
  if (!upstream) return proxyError(503, "flue_not_configured");

  const convex = await convexAsCaller();
  if (!convex) return proxyError(401, "unauthorized");

  // A send carries the seed; a read only needs to know the caller owns the
  // mate. Reads are the hot path - one every couple of seconds while a
  // conversation is live - so they take the cheap query.
  let target: { conversationId: string; seed?: unknown; blocked?: string } | null = null;
  try {
    target =
      req.method === "POST"
        ? await convex.query(api.mates.index.getProxyTarget, { mateId: mateId as Id<"mates">, selectedAccountId })
        : await convex.query(api.mates.index.getProxyAccess, { mateId: mateId as Id<"mates">, selectedAccountId });
  } catch {
    // Malformed id or a failed query: treat as no access.
  }
  if (!target) return proxyError(403, "forbidden");
  // Out of credits: the send is refused before it reaches the agent, and
  // the chat shows the same reason from mates.index.spendStanding.
  if (target.blocked) return proxyError(402, target.blocked);

  return proxyFlueConversation(req, {
    upstream,
    agentPath: "/agents/mate",
    conversationId: target.conversationId,
    publicConversationPath: `/api/flue/mates/${mateId}`,
    subpath: path,
    initialData: target.seed,
  });
}

export { handle as GET, handle as POST };
