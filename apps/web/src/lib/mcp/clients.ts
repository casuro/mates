import { api } from "../../../convex/_generated/api";
import { convex, secret } from "./tasks";
import { PRODUCT_NAME } from "@/lib/site";

// A token does not always say which address it was issued for (auth.ts), so a client
// belongs to the door it used first: one that signed in at /mcp/dots, to do
// tasks, cannot reach the person's mates at /mcp, nor the other way round
// (docs/mcp-server.md, "Dots: /mcp/dots"). An MCP client registers itself
// anew for each server it is given, so nobody needs one client at both.

const KEPT_MS = 5 * 60 * 1000;
const KEPT_MAX = 10_000;

/** What Convex said of a client, so /mcp asks once in a while and not on every request. */
const kept = new Map<string, { task: boolean; until: number }>();

const refuse = (status: number, body: Record<string, string>, headers: Record<string, string> = {}) =>
  Response.json(body, { status, headers: { "cache-control": "no-store", ...headers } });

/** A 403 and not a 401: signing in again as the same client would change nothing. */
export const wrongDoor = () =>
  refuse(403, { error: "wrong_door", error_description: `This sign-in is for another ${PRODUCT_NAME} address. Add this one as a new server.` });

export const unavailable = () => refuse(503, { error: "unavailable" }, { "retry-after": "5" });

async function isTaskClient(clientId: string): Promise<boolean> {
  const known = kept.get(clientId);
  if (known && known.until > Date.now()) return known.task;
  const task = await convex().mutation(api.mates.dots.isTaskClient, { secret: secret(), clientId });
  if (kept.size >= KEPT_MAX) kept.clear();
  kept.set(clientId, { task, until: Date.now() + KEPT_MS });
  return task;
}

/** For /mcp, after sign-in: everyone but a client of /mcp/dots. */
export function withoutTaskClients(handler: (req: Request) => Promise<Response>): (req: Request) => Promise<Response> {
  return async (req) => {
    const clientId = req.auth?.clientId;
    try {
      if (clientId && (await isTaskClient(clientId))) return wrongDoor();
    } catch (error) {
      // The name only: Convex's message can repeat the arguments, the server secret among them.
      // eslint-disable-next-line no-console -- an unexpected failure, for the server log
      console.error("[mcp] client check failed", error instanceof Error ? error.name : "unknown");
      return unavailable();
    }
    return await handler(req);
  };
}
