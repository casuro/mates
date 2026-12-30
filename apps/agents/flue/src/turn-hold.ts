import { anyApi } from "convex/server";
import { convexClient, glueSecret } from "./glue";

// The cloud builder's side of "one builder turn per app at a time"
// (convex microApps/turnClaim.ts): taken as a reply starts, before a model
// runs, renewed while it goes on and given up as it ends. A turn that could
// not reach Casuro goes ahead: the claim only spares two builders each
// other's work, and a save is checked against the newest version anyway.

const RENEW_MS = 60_000;

export class AppBusyError extends Error {
  constructor(by: string) {
    super(`${by} is working on this app. Send your message again when it is done.`);
  }
}

type Claim = { ok: true; head: string | null } | { ok: false; by: string };

const renewals = new Map<string, ReturnType<typeof setInterval>>();
// One request after another per session, so giving up one reply's claim
// never lands after the next reply took it.
const queues = new Map<string, Promise<unknown>>();

// Why a session's reply was refused: Flue tells only that a hook failed, so
// whoever asked (a mate, app-turns.ts) is told from here.
const refusals = new Map<string, string>();

/** Why the reply that just failed was refused, told once; undefined when it failed of something else. */
export function takeRefusal(sessionId: string): string | undefined {
  const why = refusals.get(sessionId);
  refusals.delete(sessionId);
  return why;
}

function inOrder<T>(sessionId: string, work: () => Promise<T>): Promise<T> {
  const done = (queues.get(sessionId) ?? Promise.resolve()).then(work, work);
  const settled = done.catch(() => undefined);
  queues.set(sessionId, settled);
  void settled.then(() => {
    if (queues.get(sessionId) === settled) queues.delete(sessionId);
  });
  return done;
}

const claim = async (sessionId: string) =>
  (await convexClient().mutation(anyApi.microApps.builder.claimTurn, { secret: glueSecret(), sessionId })) as Claim | null;

/** Whether a reply of this session's builder is under way in this process. */
export const turnHeld = (sessionId: string): boolean => renewals.has(sessionId);

/** Takes the app's turn; throws AppBusyError when it is being worked on elsewhere. The newest saved version, or undefined when Casuro could not say. */
export async function holdTurn(sessionId: string): Promise<string | null | undefined> {
  const taken = await inOrder(sessionId, () => claim(sessionId)).catch((error: unknown) => {
    console.warn(`[apps] ${sessionId} turn not claimed:`, error instanceof Error ? error.message : error);
    return null;
  });
  if (taken && !taken.ok) {
    const busy = new AppBusyError(taken.by);
    refusals.set(sessionId, busy.message);
    throw busy;
  }
  refusals.delete(sessionId);
  if (!renewals.has(sessionId)) {
    const timer = setInterval(() => void inOrder(sessionId, () => claim(sessionId)).catch(() => undefined), RENEW_MS);
    timer.unref?.();
    renewals.set(sessionId, timer);
  }
  return taken?.head;
}

/**
 * A reply ended. With `continues` its work goes on in a message on its way:
 * the claim is left to that one to renew, or to run out.
 */
export function endTurn(sessionId: string, { continues = false }: { continues?: boolean } = {}): Promise<void> {
  const timer = renewals.get(sessionId);
  if (!timer) return Promise.resolve();
  clearInterval(timer);
  renewals.delete(sessionId);
  if (continues) return Promise.resolve();
  return inOrder(sessionId, async () => {
    await convexClient().mutation(anyApi.microApps.builder.releaseTurn, { secret: glueSecret(), sessionId });
  }).catch((error: unknown) => {
    // It runs out by itself.
    console.warn(`[apps] ${sessionId} turn not given up:`, error instanceof Error ? error.message : error);
  });
}
