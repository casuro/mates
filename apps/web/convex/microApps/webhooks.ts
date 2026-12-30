// The routes of an app that an outside service calls (Ashby, Stripe, a
// voice service): declared in its casuro.json "webhooks", sent with each
// saved version, and handed to the gateway with the app's route, which lets
// a POST to exactly one of them through with no sign-in and no visitor.
// The app checks the
// sender itself.

import type { Doc } from "../_generated/dataModel";

// One exact path under /api/: segments of letters, digits, `-`, `_` and
// `.`, none starting with a dot, so no `.` or `..` segment, no empty one and
// no trailing slash. Mirrors apps/agents/flue src/sandboxes/app-project.ts.
const WEBHOOK_PATH = /^\/api(\/[A-Za-z0-9_-][A-Za-z0-9._-]*)+$/;
export const MAX_WEBHOOK_PATH = 120;
export const MAX_WEBHOOKS = 10;

export function isWebhookPath(path: string): boolean {
  return path.length <= MAX_WEBHOOK_PATH && WEBHOOK_PATH.test(path);
}

/** The declared routes as kept: valid, each once, at most ten, in their order. Never trusts the builder's host to have done it. */
export function cleanWebhooks(list: readonly string[]): string[] {
  const out: string[] = [];
  for (const path of list) {
    if (out.length === MAX_WEBHOOKS) break;
    if (isWebhookPath(path) && !out.includes(path)) out.push(path);
  }
  return out;
}

/**
 * The routes the gateway opens for a space. Live opens what its live
 * version declared, never a later draft's, so a path the published code
 * still serves behind sign-in is not opened early. The preview opens what
 * the latest saved version declared. Nothing is opened on an app taken
 * down, in either space.
 */
export function openWebhooks(
  app: Pick<Doc<"microApps">, "webhooks" | "takenDown">,
  space: "live" | "preview",
  live: Pick<Doc<"microAppReleases">, "webhooks"> | null,
): string[] {
  if (app.takenDown) return [];
  return cleanWebhooks(space === "live" ? (live?.webhooks ?? []) : (app.webhooks ?? []));
}
