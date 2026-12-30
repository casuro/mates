import { createMcpHandler, withMcpAuth } from "mcp-handler";
import { RESOURCE_METADATA_PATH, verifyMcpToken } from "@/lib/mcp/auth";
import { DOTS_INSTRUCTIONS, registerDots, withPerson } from "@/lib/mcp/dots";

// The door for OpenAI's Dots (docs/mcp-server.md, "Outside agents"), at
// /mcp/dots: the same three task tools as
// /mcp/agents, and the event that wakes a dot. A person signs in with Clerk
// as for /mcp, but none of their mates are reachable here.

export const dynamic = "force-dynamic";

const handler = createMcpHandler(registerDots, {
  serverInfo: { name: "casuro-tasks", version: "1.0.0" },
  instructions: DOTS_INSTRUCTIONS,
});

const authed = withMcpAuth(withPerson(handler), verifyMcpToken("/mcp/dots"), {
  required: true,
  resourceMetadataPath: `${RESOURCE_METADATA_PATH}/dots`,
});

export { authed as GET, authed as POST, authed as DELETE };
