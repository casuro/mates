import { NextResponse, type NextRequest } from "next/server";
import { api } from "../../../../../../../convex/_generated/api";
import type { Id } from "../../../../../../../convex/_generated/dataModel";
import { convexAsCaller, flueUpstream, proxyError } from "@/lib/flue/proxy";
import { selectedAccountOf } from "@/lib/org-cookie";

// The steps a mate's conversation took, its helpers' included, for the
// lanes its chat draws: /api/flue/mates/<mateId>/steps.
// Flue records them (apps/agents/flue/src/steps.ts) under the conversation
// id, which is the mates._id, so access is the mate's access, the same
// check the conversation itself gets (mates.index.getProxyAccess: its
// owner only). The browser never learns Flue's address or token.

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest, { params }: { params: Promise<{ mateId: string }> }) {
  const { mateId } = await params;
  const selectedAccountId = selectedAccountOf(req);
  if (!selectedAccountId) return proxyError(403, "forbidden");
  const upstream = flueUpstream("mate");
  if (!upstream) return proxyError(503, "flue_not_configured");

  const convex = await convexAsCaller();
  if (!convex) return proxyError(401, "unauthorized");

  let target: { conversationId: string } | null = null;
  try {
    target = await convex.query(api.mates.index.getProxyAccess, {
      mateId: mateId as Id<"mates">,
      selectedAccountId,
    });
  } catch {
    // Malformed id or a failed query: treat as no access.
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
