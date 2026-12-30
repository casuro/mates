import { createMcpHandler, withMcpAuth } from "mcp-handler";
import { RESOURCE_METADATA_PATH, verifyMcpToken } from "@/lib/mcp/auth";
import { withoutTaskClients } from "@/lib/mcp/clients";
import { MCP_INSTRUCTIONS, registerMateTools } from "@/lib/mcp/server";

// Casuro's MCP server (docs/mcp-server.md): a person's own mates, from
// Claude Code or any other MCP client, at /mcp on this app's address.
// Streamable HTTP and stateless; every request carries a Clerk OAuth
// token, verified before any tool runs.

export const dynamic = "force-dynamic";

const handler = createMcpHandler(registerMateTools, {
  serverInfo: { name: "casuro", version: "1.0.0" },
  instructions: MCP_INSTRUCTIONS,
});

const authed = withMcpAuth(withoutTaskClients(handler), verifyMcpToken("/mcp"), {
  required: true,
  resourceMetadataPath: RESOURCE_METADATA_PATH,
});

export { authed as GET, authed as POST, authed as DELETE };
