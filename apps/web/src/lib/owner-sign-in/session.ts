import { createHash } from "node:crypto";
import type { FunctionReturnType } from "convex/server";
import { api } from "../../../convex/_generated/api";
import { convex } from "@/lib/mcp/tasks";

// The server's side of a session (convex/ownerSession.ts): where a
// request carries it, and the token it is exchanged for. For the server only:
// node:crypto keeps it out of a page.

export const SESSION_COOKIE = "mates_session";
const SESSION = /^[0-9a-f]{64}$/;

/** How long an answer is believed: a session signed out elsewhere, or somebody removed, is seen here within it. Convex itself looks at the seat every time. */
const BELIEVED_MS = 5_000;
const KEPT_MAX = 1000;

export type Signed = NonNullable<FunctionReturnType<typeof api.ownerSession.token>>;
const kept = new Map<string, { signed: Promise<Signed | null>; until: number }>();

/** The name a session goes by in memory and in the rest of the app, which is never the session itself. */
export const sessionId = (session: string) => createHash("sha256").update(session).digest("hex");

/** The session of a request: the Mac app's in a header, a browser's in its cookie. */
export function sessionOf(authorization: string | null | undefined, cookie: string | null | undefined): string | null {
  const session = /^Bearer (.+)$/i.exec(authorization ?? "")?.[1] ?? cookie ?? "";
  return SESSION.test(session) ? session : null;
}

/** A token good for an hour, and who it is for; null when the session is over. `fresh`: made now. */
export async function signedIn(session: string, fresh = false): Promise<Signed | null> {
  const id = sessionId(session);
  const known = kept.get(id);
  if (!fresh && known && known.until > Date.now()) return await known.signed;
  const signed = convex().action(api.ownerSession.token, { session });
  if (kept.size >= KEPT_MAX) kept.clear();
  kept.set(id, { signed, until: Date.now() + BELIEVED_MS });
  signed.catch(() => kept.delete(id));
  return await signed;
}

export const forget = (session: string) => void kept.delete(sessionId(session));
