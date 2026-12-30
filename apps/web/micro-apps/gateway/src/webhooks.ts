// An app's webhook routes:
// the exact paths its casuro.json declares for an outside service to call.
// A POST to one is let through with no sign-in, no human check and no
// visitor, under its own limit per app, with its body and the sender's
// headers as they came. The app checks the sender itself, with a secret it
// holds. Anything else to that path, and every other path, is as before.

import type { Env, Route } from "./types.ts";

// Mirrors convex microApps/webhooks.ts: one exact path under /api/, no
// `.` or `..` segment, no empty one, no trailing slash.
const WEBHOOK_PATH = /^\/api(\/[A-Za-z0-9_-][A-Za-z0-9._-]*)+$/;
const MAX_WEBHOOK_PATH = 120;
const MAX_WEBHOOKS = 10;

/** The platform's list, as the gateway keeps it: only valid paths, each once, at most ten. */
export function parseWebhooks(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const path of value) {
    if (out.length === MAX_WEBHOOKS) break;
    if (typeof path !== "string" || path.length > MAX_WEBHOOK_PATH || !WEBHOOK_PATH.test(path)) continue;
    if (!out.includes(path)) out.push(path);
  }
  return out;
}

/**
 * Whether this request is a call to one of the app's webhook routes: a
 * POST whose path, as the URL parser gives it, is exactly a declared one.
 * A signed-in person's POST there is one too, and reaches the app with no
 * visitor like any other: the route is written for the sender, not a person.
 */
export function isWebhookCall(request: Request, pathname: string, route: Route): boolean {
  return request.method.toUpperCase() === "POST" && route.webhooks.includes(pathname);
}

/** False when the app's webhook routes have gone over their limit in this space; true without a limiter. */
export async function webhookWithinLimit(env: Env, route: Route): Promise<boolean> {
  if (!env.WEBHOOKS) return true;
  try {
    const { success } = await env.WEBHOOKS.limit({ key: `${route.appId}:${route.space}` });
    return success;
  } catch {
    // A limiter that fails lets the call through rather than losing it.
    return true;
  }
}
