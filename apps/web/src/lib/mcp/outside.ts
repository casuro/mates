import { createHash } from "node:crypto";
import type { McpServer } from "@modelcontextprotocol/server";
import { api } from "../../../convex/_generated/api";
import { convex, registerTaskTools, secret } from "./tasks";

// The door an outside agent opens with its own token (docs/mcp-server.md,
// "Outside agents"), to the three tools in tasks.ts. The token is hashed here
// and only the hash goes on; Convex finds the agent from it
// (convex/mates/outsideAgents.ts), so no argument an agent chooses can name
// another agent.

/** What connectAgent hands out: `coa_` and 32 random bytes in base64url. */
const TOKEN = /^coa_[A-Za-z0-9_-]{43}$/;

export const OUTSIDE_INSTRUCTIONS =
  "Tasks a mate has given you. When you are woken, call read_task, then claim_task before doing any work, " +
  "do the work, then call finish_task once with the claim_id. " +
  "If you cannot or will not do it, still call finish_task, with the outcome rejected or failed and the reason as the result. " +
  "If nothing woke you and you look for tasks on your own schedule, call read_task without a task_id. " +
  "After finishing a task, call it again and do the next one the same way, until no task is waiting.";

const refuse = (status: number, error: string, headers: Record<string, string> = {}) =>
  Response.json({ error }, { status, headers: { "cache-control": "no-store", ...headers } });

/**
 * No tool list and no tool without a live token: a missing, unknown or
 * switched-off one is a 401 here. The challenge names no OAuth metadata, so
 * a client is not sent to sign in with Clerk, whose tokens this door does
 * not take. Convex being out of reach is a 503: the token may be fine.
 */
export function withAgentToken(handler: (req: Request) => Promise<Response>): (req: Request) => Promise<Response> {
  return async (req) => {
    const token = req.headers.get("authorization")?.match(/^Bearer +(\S+)$/i)?.[1];
    if (!token) return refuse(401, "missing_token", { "www-authenticate": 'Bearer realm="casuro-tasks"' });
    const invalid = () => refuse(401, "invalid_token", { "www-authenticate": 'Bearer realm="casuro-tasks", error="invalid_token"' });
    if (!TOKEN.test(token)) return invalid();
    const tokenHash = createHash("sha256").update(token).digest("hex");
    let agentId: string;
    try {
      const known = await convex().mutation(api.mates.outsideAgents.checkToken, { secret: secret(), tokenHash });
      if (!known.ok) return invalid();
      agentId = known.agentId;
    } catch (error) {
      // The name only: Convex's message can repeat the arguments, the server secret among them.
      // eslint-disable-next-line no-console -- an unexpected failure, for the server log
      console.error("[mcp-agents] token check failed", error instanceof Error ? error.name : "unknown");
      return refuse(503, "unavailable", { "retry-after": "5" });
    }
    // The token itself goes no further than this function.
    req.auth = { token: tokenHash, clientId: agentId, scopes: [], extra: { tokenHash } };
    return await handler(req);
  };
}

export function registerOutsideTools(server: McpServer): void {
  registerTaskTools(server, {
    tag: "mcp-agents",
    caller(auth) {
      const tokenHash = auth?.extra?.tokenHash;
      if (typeof tokenHash !== "string") throw new Error("This request carries no agent token.");
      const { readTask, claimTask, finishTask } = api.mates.outsideAgents;
      return {
        label: `agent=${auth?.clientId}`,
        tasks: {
          read: async (taskId) => await convex().mutation(readTask, { secret: secret(), tokenHash, ...(taskId ? { taskId } : {}) }),
          claim: async (taskId) => await convex().mutation(claimTask, { secret: secret(), tokenHash, taskId }),
          finish: async (done) => await convex().mutation(finishTask, { secret: secret(), tokenHash, ...done }),
        },
      };
    },
  });
}
