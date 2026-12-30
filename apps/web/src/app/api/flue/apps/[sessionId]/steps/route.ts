import { NextResponse, type NextRequest } from "next/server";
import type { FunctionArgs } from "convex/server";
import { api } from "../../../../../../../convex/_generated/api";
import { convexAsCaller, flueUpstream, proxyError } from "@/lib/flue/proxy";

// The steps an app builder's conversation took, its sub-agents' included,
// for the lanes its chat draws:
// /api/flue/apps/<microAppSessionId>/steps. Flue records them
// (apps/agents/flue/src/steps.ts) under the conversation id, which is the
// session's, so access is the conversation's own: managing the app
// (microApps.apps.proxyTarget). The browser never learns Flue's address
// or token.

export const dynamic = "force-dynamic";

type SessionId = FunctionArgs<typeof api.microApps.apps.proxyTarget>["sessionId"];

export async function GET(_req: NextRequest, { params }: { params: Promise<{ sessionId: string }> }) {
  const { sessionId } = await params;
  const upstream = flueUpstream("builder");
  if (!upstream) return proxyError(503, "flue_not_configured");

  const convex = await convexAsCaller();
  if (!convex) return proxyError(401, "unauthorized");
  let target: { conversationId: string } | null = null;
  try {
    target = await convex.query(api.microApps.apps.proxyTarget, { sessionId: sessionId as SessionId });
  } catch {
    // Malformed id, Apps off, or a failed query: treat as no access.
  }
  if (!target) return proxyError(403, "forbidden");

  try {
    const res = await fetch(`${upstream.url}/runs/${encodeURIComponent(target.conversationId)}/steps`, {
      headers: upstream.token ? { Authorization: `Bearer ${upstream.token}` } : {},
      cache: "no-store",
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return proxyError(502, "steps_unavailable");
    const body = (await res.json()) as { steps?: unknown };
    return NextResponse.json({ steps: Array.isArray(body.steps) ? body.steps : [] }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return proxyError(502, "steps_unavailable");
  }
}
