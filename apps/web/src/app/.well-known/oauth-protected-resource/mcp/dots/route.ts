import { generateProtectedResourceMetadata, getPublicOrigin, metadataCorsOptionsRequestHandler } from "mcp-handler";
import { clerkIssuer } from "@/lib/mcp/auth";
import { PRODUCT_NAME } from "@/lib/site";

// RFC 9728 metadata for /mcp/dots: Clerk is the authorization server ChatGPT
// signs in with (docs/mcp-server.md, "Outside agents"). Public by design.
//
// ChatGPT asks for the scopes listed here. offline_access is among them,
// unlike for /mcp, because OpenAI's docs do not say that ChatGPT adds it on
// its own as Claude does, and a dot has to keep working after its first
// access token expires.

export const dynamic = "force-dynamic";

export function GET(req: Request): Response {
  const metadata = generateProtectedResourceMetadata({
    authServerUrls: [clerkIssuer()],
    resourceUrl: `${getPublicOrigin(req)}/mcp/dots`,
    additionalMetadata: { scopes_supported: ["profile", "email", "offline_access"], resource_name: `${PRODUCT_NAME} tasks` },
  });
  return Response.json(metadata, {
    headers: { "access-control-allow-origin": "*", "cache-control": "max-age=3600" },
  });
}

export const OPTIONS = metadataCorsOptionsRequestHandler();
