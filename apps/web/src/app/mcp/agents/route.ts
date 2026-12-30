import { createMcpHandler } from "mcp-handler";
import { OUTSIDE_INSTRUCTIONS, registerOutsideTools, withAgentToken } from "@/lib/mcp/outside";

// The door for outside agents (docs/mcp-server.md, "Outside agents"): an
// agent such as Grok Bot reads, claims and finishes the tasks one mate gave
// it, at /mcp/agents. Not /mcp: that one acts as the
// owner. Each agent has its own bearer token, which opens these three tools
// and nothing else, so there is no OAuth here and no metadata to discover.

export const dynamic = "force-dynamic";

const handler = withAgentToken(
  createMcpHandler(registerOutsideTools, {
    serverInfo: { name: "casuro-tasks", version: "1.0.0" },
    instructions: OUTSIDE_INSTRUCTIONS,
  }),
);

export { handler as GET, handler as POST, handler as DELETE };
