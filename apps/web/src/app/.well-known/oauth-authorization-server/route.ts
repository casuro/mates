import { metadataCorsOptionsRequestHandler } from "mcp-handler";
import { clerkIssuer } from "@/lib/mcp/auth";

// Clerk's RFC 8414 authorization server metadata, also served from our own
// origin for MCP clients that predate protected resource metadata and look
// for it here (docs/mcp-server.md). Public by design.

export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  const res = await fetch(`${clerkIssuer()}/.well-known/oauth-authorization-server`, { next: { revalidate: 3600 } });
  if (!res.ok) return Response.json({ error: "authorization_server_unavailable" }, { status: 502 });
  return Response.json(await res.json(), {
    headers: { "access-control-allow-origin": "*", "cache-control": "public, max-age=3600" },
  });
}

export const OPTIONS = metadataCorsOptionsRequestHandler();
