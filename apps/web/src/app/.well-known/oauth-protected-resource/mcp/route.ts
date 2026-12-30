import { generateProtectedResourceMetadata, getPublicOrigin, metadataCorsOptionsRequestHandler } from "mcp-handler";
import { clerkIssuer } from "@/lib/mcp/auth";
import { PRODUCT_NAME } from "@/lib/site";

// RFC 9728 metadata for /mcp: Clerk is the authorization server an MCP
// client signs in with (docs/mcp-server.md). Public by design.
//
// Claude asks for the scopes listed here, and adds offline_access when
// Clerk offers it, which is what gets it a refresh token; with none listed
// it asks for none, and the person signs in again whenever a token expires.

export const dynamic = "force-dynamic";

export function GET(req: Request): Response {
  const metadata = generateProtectedResourceMetadata({
    authServerUrls: [clerkIssuer()],
    resourceUrl: `${getPublicOrigin(req)}/mcp`,
    additionalMetadata: { scopes_supported: ["profile", "email"], resource_name: PRODUCT_NAME },
  });
  return Response.json(metadata, {
    headers: { "access-control-allow-origin": "*", "cache-control": "max-age=3600" },
  });
}

export const OPTIONS = metadataCorsOptionsRequestHandler();
