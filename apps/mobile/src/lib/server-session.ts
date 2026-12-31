import type { ServerConnection } from "./connection-types";
import { FAR, within, type Fetch } from "./servers";

// Signed in to a server of somebody's own, on its own page (server-auth.ts)
// or with an email and its password (apps/web/src/app/api/session/route.ts),
// as the Mac app is (apps/desktop/electron/cloud/password-session.cjs). The
// password is sent once and never kept. What is kept is the session the
// server answers with: requests to the server carry it as it is, and Convex
// gets a short token the server gives for it. Pure, with fetch and the
// storage handed in; tests/mobile-servers.test.mjs.

const LONG = 20_000;
/** A token is good for a while yet, or another is asked for. */
const SOON = 60_000;
/** Between tries while the server cannot be reached. */
const PAUSES = [1_000, 2_000, 5_000, 15_000];

export type ServerUser = { id: string; firstName: string | null; lastName: string | null; email: string };
type Token = { token: string; expiresAt: number; user: ServerUser };
/** What a sign-in came to: a session, and its first answer. */
export type Opened = { session: string; first: Token };
type Kept = { server: string; session: string; user: ServerUser };
export type SessionStorage = { read(): string | null; write(kept: string | null): Promise<void> };

const isText = (value: unknown): value is string => typeof value === "string";
const userOf = (said: Record<string, unknown>): ServerUser => ({
  id: String(said.id),
  firstName: isText(said.firstName) && said.firstName ? said.firstName : null,
  lastName: isText(said.lastName) && said.lastName ? said.lastName : null,
  email: isText(said.email) ? said.email : "",
});

/** One request to the server, followed nowhere else, and its answer read as JSON. */
function ask(
  fetch: Fetch,
  server: ServerConnection,
  method: string,
  { path = "/api/session", session, body }: { path?: string; session?: string; body?: unknown } = {},
): Promise<{ ok: boolean; status: number; body: Record<string, unknown> | null }> {
  return within(LONG, async (signal) => {
    const res = await fetch(`${server.appUrl}${path}`, {
      method,
      redirect: "error",
      // The session goes in the header alone: no cookie is kept or sent.
      credentials: "omit",
      signal,
      headers: {
        accept: "application/json",
        ...(session ? { authorization: `Bearer ${session}` } : {}),
        ...(body ? { "content-type": "application/json" } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return { ok: res.ok, status: res.status, body: (await res.json().catch(() => null)) as Record<string, unknown> | null };
  });
}

/** The token of a session and who it is for; null when the server says the session is over. Fails when it does not say. */
async function read(fetch: Fetch, server: ServerConnection, session: string): Promise<Token | null> {
  const res = await ask(fetch, server, "GET", { session });
  // Only the server's own word ends it: something in between may answer 401 as well.
  if (res.status === 401 && res.body?.error === "signed_out") return null;
  const user = res.body?.user as Record<string, unknown> | undefined;
  if (!res.ok || !isText(res.body?.token) || typeof res.body.expiresAt !== "number" || !isText(user?.id)) throw new Error(FAR);
  return { token: res.body.token, expiresAt: res.body.expiresAt, user: userOf(user) };
}

/** Sends what opens a session, and fails with what to tell the person. */
async function open(fetch: Fetch, server: ServerConnection, path: string, body: unknown): Promise<Opened> {
  const res = await ask(fetch, server, "POST", { path, body }).catch(() => null);
  if (!res) throw new Error(FAR);
  const said = res.body?.error;
  if (!res.ok || !isText(res.body?.session)) throw new Error(!res.ok && isText(said) && said.length < 200 ? said : FAR);
  const { session } = res.body as { session: string };
  const first = await read(fetch, server, session).catch(() => null);
  if (first) return { session, first };
  // Of no use, so nobody has it.
  await endSession(fetch, server, session);
  throw new Error(FAR);
}

/** Tells the server that a session is over, if it can be reached. */
export async function endSession(fetch: Fetch, server: ServerConnection, session: string): Promise<void> {
  await ask(fetch, server, "DELETE", { session }).catch(() => undefined);
}

export const openWithPassword = (fetch: Fetch, server: ServerConnection, who: { email: string; password: string }, device: string) =>
  open(fetch, server, "/api/session", { email: who.email.trim(), password: who.password, keep: "token", device });

/** With the code its own page sent back, which is worth nothing without the word this phone kept (PKCE). */
export const openWithCode = (fetch: Fetch, server: ServerConnection, code: string, verifier: string, device: string) =>
  open(fetch, server, "/api/session/mac", { code, verifier, device });

/** The server's page for signing a phone in (apps/web/src/app/sign-in/mac). */
export const signInPage = (server: ServerConnection, challenge: string, state: string) =>
  `${server.appUrl}/sign-in/mac?app=iphone&challenge=${encodeURIComponent(challenge)}&state=${encodeURIComponent(state)}`;

/** The code in the address the page came back to; null when it answers another question than this one. */
export function codeFrom(url: string, state: string): string | null {
  const asked = /^[a-z][a-z0-9+.-]*:\/\/signed-in\/?\?([^#]*)/i.exec(url);
  const said = new URLSearchParams(asked?.[1] ?? "");
  return said.get("state") === state ? said.get("code") || null : null;
}

export function createServerSession({
  server,
  storage,
  opened,
  fetch,
  changed = () => undefined,
  now = Date.now,
  pause = (ms: number) => new Promise<void>((done) => setTimeout(done, ms)),
}: {
  server: ServerConnection;
  storage: SessionStorage;
  /** What a sign-in came to, to start with. */
  opened?: Opened;
  fetch: Fetch;
  /** Who is signed in is another, or nobody any more. */
  changed?: () => void;
  now?: () => number;
  pause?: (ms: number) => Promise<void>;
}) {
  let token: Token | null = null;
  let asking: Promise<Token | null> | null = null;
  let kept: Kept | null = null;

  // Not kept, it is still good until the app closes.
  const keep = (next: Kept | null) => {
    kept = next;
    return storage.write(next ? JSON.stringify(next) : null).catch(() => undefined);
  };
  let stored: Promise<void> = Promise.resolve();
  if (opened) {
    stored = keep({ server: server.key, session: opened.session, user: opened.first.user });
    token = opened.first;
  } else {
    try {
      const was = JSON.parse(storage.read() ?? "null") as Kept | null;
      if (was?.server === server.key && was.session && was.user?.id) kept = was;
    } catch {
      // Nobody is signed in.
    }
  }

  const forget = () => {
    void keep(null);
    token = asking = null;
    changed();
  };

  /** Asks the server once, however many wait for the answer. Null when nobody is signed in any more. */
  const renew = (): Promise<Token | null> => {
    const mine = kept;
    if (!mine) return Promise.resolve(null);
    asking ??= read(fetch, server, mine.session)
      .then((next) => {
        if (kept?.session !== mine.session) return null;
        if (!next) {
          forget();
          return null;
        }
        token = next;
        if (JSON.stringify(next.user) !== JSON.stringify(kept.user)) {
          void keep({ ...kept, user: next.user });
          changed();
        }
        return next;
      })
      .finally(() => {
        asking = null;
      });
    return asking;
  };

  return {
    server,
    /** Once what a sign-in came to is kept. */
    stored: () => stored,
    user: () => kept?.user ?? null,
    /** For requests to the server itself. */
    session: () => kept?.session ?? null,
    /**
     * A token for Convex. Out of reach is not signed out: it is tried until
     * the server answers, since Convex takes null for the end. `fresh`: the
     * one it has was refused.
     */
    async token(fresh = false): Promise<string | null> {
      if (!fresh && token && token.expiresAt - SOON > now()) return token.token;
      for (let tries = 0; kept; tries++) {
        try {
          return (await renew())?.token ?? null;
        } catch {
          if (!fresh && token && token.expiresAt > now()) return token.token;
          await pause(PAUSES[Math.min(tries, PAUSES.length - 1)]);
        }
      }
      return null;
    },
    /** Asks the server whether it is still so. Says nothing when it cannot be reached. */
    check: () => renew().then(() => undefined, () => undefined),
    /** The phone forgets at once; the server is told when it can be reached. */
    async signOut() {
      const was = kept;
      if (!was) return;
      forget();
      await endSession(fetch, server, was.session);
    },
  };
}
export type ServerSession = ReturnType<typeof createServerSession>;
