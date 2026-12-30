import type { NextRequest } from "next/server";
import type { FunctionArgs } from "convex/server";
import { api } from "../../../../../../../convex/_generated/api";
import type { Id } from "../../../../../../../convex/_generated/dataModel";
import {
  convexAsCaller,
  flueUpstream,
  proxyError,
  proxyFlueConversation,
} from "@/lib/flue/proxy";

// An app builder's Flue conversation, reached through the app's own origin:
// /api/flue/apps/<microAppSessionId>[/abort|/attachments/:id].
// The conversation belongs to the
// app's builder session, so access is managing that app:
// microApps.apps.proxyTarget answers null for anyone else, and hands back
// what seeds the conversation's first turn.

export const dynamic = "force-dynamic";

type SessionId = FunctionArgs<typeof api.microApps.apps.proxyTarget>["sessionId"];

async function handle(
  req: NextRequest,
  { params }: { params: Promise<{ sessionId: string; path?: string[] }> }
) {
  const { sessionId, path = [] } = await params;
  const upstream = flueUpstream("builder");
  if (!upstream) return proxyError(503, "flue_not_configured");

  const convex = await convexAsCaller();
  if (!convex) return proxyError(401, "unauthorized");

  let target: { conversationId: string; seed: unknown; busyWith?: string } | null = null;
  try {
    target = await convex.query(api.microApps.apps.proxyTarget, {
      sessionId: sessionId as SessionId,
    });
  } catch {
    // Malformed id, Apps off, or a failed query: treat as no access.
  }
  if (!target) return proxyError(403, "forbidden");
  // A new message while someone's Mac is building the app; stopping and reading go on.
  if (target.busyWith && req.method === "POST" && path.length === 0) {
    return proxyError(409, `${target.busyWith} is working on this app. Try again when it is done.`);
  }

  // From a mate on someone's Mac, in a turn they did not start themself
  // (apps/desktop app-tools.cjs): the builder is held to that.
  const unprompted =
    req.method === "POST" && path.length === 0 && ((await req.clone().json().catch(() => null)) as { unprompted?: unknown } | null)?.unprompted === true;
  if (unprompted) await convex.mutation(api.microApps.apps.unpromptedLeaving, { sessionId: sessionId as Id<"microAppSessions"> });

  return proxyFlueConversation(req, {
    upstream,
    agentPath: "/agents/micro-app-builder",
    conversationId: target.conversationId,
    publicConversationPath: `/api/flue/apps/${sessionId}`,
    subpath: path,
    initialData: target.seed,
    // Several people share one app's builder: record who sent this
    // message, as the caller, so the chat can put a name to it.
    onSendAdmitted: async (submissionId) => {
      await convex.mutation(api.microApps.apps.recordSender, {
        sessionId: sessionId as Id<"microAppSessions">,
        submissionId,
        ...(unprompted ? { unprompted } : {}),
      });
    },
  });
}

export { handle as GET, handle as POST };
