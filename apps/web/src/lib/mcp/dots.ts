import { fromJsonSchema, ProtocolError, type McpServer, type ServerCapabilities, type ServerContext } from "@modelcontextprotocol/server";
import { api } from "../../../convex/_generated/api";
import { mcpUserId } from "./auth";
import { unavailable, wrongDoor } from "./clients";
import { OUTSIDE_INSTRUCTIONS } from "./outside";
import { convex, DOTS_OFF, registerTaskTools, secret } from "./tasks";
import { PRODUCT_NAME } from "@/lib/site";

// The door for OpenAI's Dots (docs/mcp-server.md, "Outside agents"). ChatGPT
// cannot send a pasted code, so a person signs in with Clerk, as for /mcp,
// and that person's Dots is the agent: the Clerk user id goes to
// convex/mates/dots.ts, and no argument names anybody. It gets the three
// tools in tasks.ts and one event to watch, over MCP Events
// (developers.openai.com/plugins/build/mcp-events).
//
// mcp-handler's own experimental_registerMcpEvents is not used: it makes the
// subscription's id and expiry itself, and here both are Convex's, which
// signs and sends the events.

const EVENT = "task.waiting";

export const DOTS_INSTRUCTIONS =
  `${OUTSIDE_INSTRUCTIONS} To be woken, subscribe to the ${EVENT} event: each one carries the task_id of a task that is waiting.`;

/**
 * MCP Events' errors, numbered as mcp-handler numbers them. OpenAI's page
 * gives only -32015, which is of this set; the draft specification has since
 * moved all of them.
 */
const ERROR = { params: -32602, internal: -32603, notFound: -32011, forbidden: -32012, unsupported: -32014, callback: -32015 } as const;

type SubscribeRefusal = "not_connected" | "switched_off" | "bad_url" | "bad_secret" | "challenge_failed" | "timeout";

const REFUSED: Record<SubscribeRefusal, () => ProtocolError> = {
  not_connected: () => new ProtocolError(ERROR.forbidden, `Dots is not connected in ${PRODUCT_NAME}. Connect it there, under Settings > Agents.`),
  switched_off: () => new ProtocolError(ERROR.forbidden, DOTS_OFF),
  bad_url: () => new ProtocolError(ERROR.params, "delivery.url must be a public https address"),
  bad_secret: () => new ProtocolError(ERROR.params, "delivery.secret must be whsec_ and the base64 of 24 to 64 bytes"),
  challenge_failed: () => new ProtocolError(ERROR.callback, "CallbackEndpointError", { reason: "challenge_failed" }),
  timeout: () => new ProtocolError(ERROR.callback, "CallbackEndpointError", { reason: "timeout" }),
};

const definition = {
  name: EVENT,
  description: "A mate has given you a task.",
  delivery: ["webhook"],
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
  payloadSchema: {
    type: "object",
    properties: { task_id: { type: "string", description: "The task's id, for read_task." } },
    required: ["task_id"],
    additionalProperties: false,
  },
};

const text = { type: "string", minLength: 1, maxLength: 4096 } as const;
type Delivery = { mode: string; url: string; secret: string };

const listParams = fromJsonSchema<{ cursor?: string | null }>({ type: "object", properties: { cursor: { type: ["string", "null"] } } });

const subscribeParams = fromJsonSchema<{ name: string; arguments?: Record<string, unknown> | null; delivery: Delivery; cursor?: string | null; ttlMs?: number | null }>({
  type: "object",
  properties: {
    name: text,
    arguments: { type: ["object", "null"] },
    delivery: { type: "object", properties: { mode: text, url: text, secret: text }, required: ["mode", "url", "secret"] },
    cursor: { type: ["string", "null"] },
    ttlMs: { type: ["integer", "null"], minimum: 1, maximum: Number.MAX_SAFE_INTEGER },
  },
  required: ["name", "delivery"],
});

const unsubscribeParams = fromJsonSchema<{ name: string; arguments?: Record<string, unknown> | null; delivery: Pick<Delivery, "url"> }>({
  type: "object",
  properties: {
    name: text,
    arguments: { type: ["object", "null"] },
    delivery: { type: "object", properties: { url: text }, required: ["url"] },
  },
  required: ["name", "delivery"],
});

/** Null or left out is the same as an empty object. */
const takesNoArguments = (args: Record<string, unknown> | null | undefined) => Object.keys(args ?? {}).length === 0;

/**
 * The SDK (2.6) refuses an events request whose Mcp-Name header is missing.
 * The draft for events asks for that header only since SEP-3415, so a client
 * that does not send it yet is read as before, by the name in its body. A
 * header that is there is still checked against the body.
 */
async function withEventName(req: Request): Promise<Request> {
  if (!req.headers.get("mcp-method")?.startsWith("events/") || req.headers.has("mcp-name")) return req;
  const body = await req.text();
  const headers = new Headers(req.headers);
  try {
    const name: unknown = (JSON.parse(body) as { params?: { name?: unknown } } | null)?.params?.name;
    if (typeof name === "string" && /^[\x21-\x7e]+$/.test(name)) headers.set("mcp-name", name);
  } catch {
    // Not JSON: the handler says so.
  }
  const named = new Request(req.url, { method: req.method, headers, body, signal: req.signal });
  named.auth = req.auth;
  return named;
}

/**
 * After sign-in, tells Convex this person's Dots was here, which the
 * settings page shows, and that this client belongs to this door (clients.ts).
 * Somebody with no Dots connected, or with it switched off, is let through to
 * see what the server offers; every tool and subscription refuses them by
 * itself.
 */
export function withPerson(handler: (req: Request) => Promise<Response>): (req: Request) => Promise<Response> {
  return async (req) => {
    const clientId = req.auth?.clientId;
    if (!clientId) return wrongDoor();
    try {
      const known = await convex().mutation(api.mates.dots.checkPerson, { secret: secret(), clerkUserId: mcpUserId(req.auth), clientId });
      if (!known.ok && known.reason === "wrong_door") return wrongDoor();
    } catch (error) {
      // The name only: Convex's message can repeat the arguments, the server secret among them.
      // eslint-disable-next-line no-console -- an unexpected failure, for the server log
      console.error("[mcp-dots] person check failed", error instanceof Error ? error.name : "unknown");
      return unavailable();
    }
    return await handler(await withEventName(req));
  };
}

/**
 * Runs one events request and writes its one log line: method, person,
 * outcome, never the callback address or its secret.
 */
async function answer<T>(method: string, ctx: ServerContext, run: (who: { secret: string; clerkUserId: string }) => Promise<T>): Promise<T> {
  const started = Date.now();
  const clerkUserId = mcpUserId(ctx.http?.authInfo);
  const log = (outcome: string) =>
    // eslint-disable-next-line no-console -- the one audit line per request (docs/mcp-server.md)
    console.log(`[mcp-dots] ${method} user=${clerkUserId} ${outcome} ${Date.now() - started}ms`);
  try {
    const result = await run({ secret: secret(), clerkUserId });
    log("ok");
    return result;
  } catch (error) {
    if (error instanceof ProtocolError) {
      log(`refused:${error.code}`);
      throw error;
    }
    log("error");
    // eslint-disable-next-line no-console -- an unexpected failure, for the server log
    console.error(`[mcp-dots] ${method} failed`, error instanceof Error ? error.name : "unknown");
    throw new ProtocolError(ERROR.internal, `Something went wrong in ${PRODUCT_NAME}. Try again in a moment.`);
  }
}

export function registerDots(server: McpServer): void {
  registerTaskTools(server, {
    tag: "mcp-dots",
    caller(auth) {
      const clerkUserId = mcpUserId(auth);
      const { readTask, claimTask, finishTask } = api.mates.dots;
      return {
        label: `user=${clerkUserId}`,
        tasks: {
          read: async (taskId) => await convex().mutation(readTask, { secret: secret(), clerkUserId, ...(taskId ? { taskId } : {}) }),
          claim: async (taskId) => await convex().mutation(claimTask, { secret: secret(), clerkUserId, taskId }),
          finish: async (done) => await convex().mutation(finishTask, { secret: secret(), clerkUserId, ...done }),
        },
      };
    },
  });

  // Said in `initialize` and, for protocol 2026-07-28, in `server/discover`.
  // The SDK's type does not know it yet.
  const watching: ServerCapabilities & { events: object } = { events: {} };
  server.server.registerCapabilities(watching);

  server.server.setRequestHandler("events/list", { params: listParams }, (params, ctx) =>
    answer("events/list", ctx, async () => {
      // One page holds everything, so no cursor was ever given out.
      if (params.cursor) throw new ProtocolError(ERROR.params, "Unknown cursor");
      return { events: [definition] };
    }),
  );

  server.server.setRequestHandler("events/subscribe", { params: subscribeParams }, (params, ctx) =>
    answer("events/subscribe", ctx, async (who) => {
      if (params.name !== EVENT) throw new ProtocolError(ERROR.notFound, "There is no such event", { kind: "event" });
      if (!takesNoArguments(params.arguments)) throw new ProtocolError(ERROR.params, `${EVENT} takes no arguments`);
      if (params.delivery.mode !== "webhook") throw new ProtocolError(ERROR.unsupported, "Only webhook delivery is supported", { feature: "deliveryMode" });
      const subscribed = await convex().action(api.mates.dots.subscribe, {
        ...who,
        url: params.delivery.url,
        signingSecret: params.delivery.secret,
        // Left out, a number and null each mean something different.
        ...(params.ttlMs !== undefined ? { ttlMs: params.ttlMs } : {}),
      });
      if (!subscribed.ok) throw REFUSED[subscribed.reason]();
      // No replay: a new subscription is told of the tasks already waiting instead.
      return { id: subscribed.id, refreshBefore: subscribed.refreshBefore, cursor: null, truncated: false };
    }),
  );

  server.server.setRequestHandler("events/unsubscribe", { params: unsubscribeParams }, (params, ctx) =>
    answer("events/unsubscribe", ctx, async (who) => {
      // Nothing was ever subscribed under another name or with arguments, so there is nothing to stop.
      if (params.name === EVENT && takesNoArguments(params.arguments)) {
        await convex().mutation(api.mates.dots.unsubscribe, { ...who, url: params.delivery.url });
      }
      return {};
    }),
  );
}
