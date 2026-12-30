import type { DeliveredMessage } from "@flue/runtime";
import type { MiddlewareHandler } from "hono";

// What an agent's model depends on, made ready before the runtime admits
// the message it is for.
//
// Flue reads useModel once, from the render it does when a submission
// starts, and that render can only see what it is handed: durable state,
// the instance's creation data (recorded once, ignored on later sends) and
// the message itself (a user message is its body and attachments, nothing
// more). useAgentStart is where async work goes, but it runs after that
// render, so a model it loads or routes reached the next submission, not
// this one: an owner who switched a mate's model got one more reply on the
// old one, and Casuro Auto ran every turn on the previous turn's choice.
//
// So whoever hands an agent a message calls its prepare first (the HTTP
// send below, the Telegram and Slack channels before their dispatch). It
// does the async work and keeps the answer here, by instance, for the
// render to prefer over its durable copy. The agent's useAgentStart then
// persists it, so a resumed attempt renders the same.

export interface PreparedTurns<T> {
  get(instanceId: string): T | undefined;
  set(instanceId: string, value: T): void;
  /** Forget a value once it is persisted, unless a newer send has replaced it. */
  settle(instanceId: string, value: T | undefined): void;
}

export function preparedTurns<T>(): PreparedTurns<T> {
  const ready = new Map<string, T>();
  return {
    get: (instanceId) => ready.get(instanceId),
    set: (instanceId, value) => void ready.set(instanceId, value),
    settle: (instanceId, value) => {
      if (value !== undefined && ready.get(instanceId) === value) ready.delete(instanceId);
    },
  };
}

/** The message a send body carries: Flue's flat envelope, `{ kind?, body, attachments?, ... }`. */
export function sentMessage(payload: unknown): DeliveredMessage | null {
  if (typeof payload !== "object" || payload === null) return null;
  const sent = payload as Record<string, unknown>;
  if (typeof sent.body !== "string") return null;
  if (sent.kind === "signal") {
    const attributes =
      typeof sent.attributes === "object" && sent.attributes !== null
        ? Object.fromEntries(Object.entries(sent.attributes).filter((entry): entry is [string, string] => typeof entry[1] === "string"))
        : undefined;
    return { kind: "signal", type: typeof sent.type === "string" ? sent.type : "", body: sent.body, ...(attributes ? { attributes } : {}) };
  }
  return {
    kind: "user",
    body: sent.body,
    ...(Array.isArray(sent.attachments) ? { attachments: sent.attachments as Extract<DeliveredMessage, { kind: "user" }>["attachments"] } : {}),
  };
}

/**
 * Mounted on `POST <agent>/:id` ahead of the agent's router: prepares the
 * turn, then lets the send through untouched. A prepare that fails costs
 * the turn its fresh values, never the message. The whole body is handed
 * on as well, for a prepare that needs the initialData a trusted sender
 * put in it (a mate's channel conversation names its mate there).
 */
export function prepareOnSend(
  prepare: (instanceId: string, message: DeliveredMessage, sent: unknown) => Promise<void>,
): MiddlewareHandler {
  return async (c, next) => {
    const id = c.req.param("id");
    const sent: unknown = await c.req.raw.clone().json().catch(() => null);
    const message = sentMessage(sent);
    if (id && message) {
      await prepare(id, message, sent).catch((error: unknown) =>
        console.warn(`[prepare] ${id}: ${error instanceof Error ? error.message : String(error)}`),
      );
    }
    await next();
  };
}
