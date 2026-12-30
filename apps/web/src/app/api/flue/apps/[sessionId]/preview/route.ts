import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import type { FunctionArgs } from "convex/server";
import { api } from "../../../../../../../convex/_generated/api";
import { convexAsCaller, flueUpstream, proxyError } from "@/lib/flue/proxy";

// POST /api/flue/apps/<microAppSessionId>/preview: the builder page's beat,
// sent when it opens, every few minutes while it is in view, and when it
// comes back into view. Flue reconnects to the builder's sandbox and gives
// it another full lifetime, or makes a new one from the last commit, and
// answers once the preview serves: { state: "running" | "started" |
// "design" }. Only an app's managers may wake it, as with the conversation.

export const dynamic = "force-dynamic";
// A fresh sandbox restores the app, installs and starts next dev.
export const maxDuration = 300;

type SessionId = FunctionArgs<typeof api.microApps.apps.proxyTarget>["sessionId"];

export async function POST(_req: NextRequest, { params }: { params: Promise<{ sessionId: string }> }) {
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

  const headers: Record<string, string> = { "content-type": "application/json" };
  if (upstream.token) headers.authorization = `Bearer ${upstream.token}`;
  let res: Response;
  try {
    res = await fetch(`${upstream.url}/jobs/micro-app-preview`, {
      method: "POST",
      headers,
      body: JSON.stringify({ sessionId: target.conversationId }),
      cache: "no-store",
    });
  } catch {
    return proxyError(502, "flue_unreachable");
  }
  const body = (await res.json().catch(() => null)) as { state?: string; error?: string } | null;
  if (!res.ok || !body?.state) return proxyError(502, body?.error ?? "preview_not_started");
  return NextResponse.json({ state: body.state }, { headers: { "cache-control": "no-store" } });
}
