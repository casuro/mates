import { cookies, headers } from "next/headers";
import { NextResponse, type NextFetchEvent, type NextRequest } from "next/server";
import { SESSION_COOKIE, sessionId, sessionOf, signedIn } from "./session";

// What this app uses of "@clerk/nextjs/server", for the edition with
// accounts of its own (tsconfig.edition.json sends the import here).
// Same names, same shapes; the session is ours (session.ts).

type TokenOptions = { template?: string; skipCache?: boolean };
type SessionAuth = {
  isAuthenticated: boolean;
  userId: string | null;
  sessionId: string | null;
  /** Of a client that signed in for itself; there are none here. */
  clientId: string | null;
  scopes: string[] | null;
  getToken: (options?: TokenOptions) => Promise<string | null>;
};

const NOBODY: SessionAuth = { isAuthenticated: false, userId: null, sessionId: null, clientId: null, scopes: null, getToken: async () => null };

const current = async () => sessionOf((await headers()).get("authorization"), (await cookies()).get(SESSION_COOKIE)?.value);

export async function auth(options?: { acceptsToken?: string }): Promise<SessionAuth> {
  if (options?.acceptsToken === "oauth_token") return NOBODY;
  const session = await current();
  const signed = session ? await signedIn(session) : null;
  if (!session || !signed) return NOBODY;
  return {
    ...NOBODY,
    isAuthenticated: true,
    userId: signed.user.id,
    sessionId: sessionId(session),
    getToken: async (asked) => (asked?.skipCache ? ((await signedIn(session, true))?.token ?? null) : signed.token),
  };
}

export async function currentUser() {
  const session = await current();
  const user = session ? (await signedIn(session))?.user : null;
  return user ? { id: user.id, firstName: user.firstName, lastName: user.lastName ?? null, imageUrl: "", primaryEmailAddress: { emailAddress: user.email } } : null;
}

export async function clerkClient() {
  return {
    users: {
      getUser: async (id: string) => {
        const user = await currentUser();
        if (user?.id !== id) throw new Error("There is no such person.");
        return user;
      },
    },
  };
}

// Clients that sign in for themselves, the cloud's invitations, and making an
// organization: this server has one, and people come in by its own links.
// These pages and addresses are not there. An agent's own code still opens
// /mcp/agents.
const CLOSED = [/^\/mcp(\/dots)?\/?$/, /^\/\.well-known\/oauth-/, /^\/(api\/)?auth\/(invitation|organization)(\/|$)/, /^\/sign-in\/sso-callback/];

export function clerkMiddleware(handler: (auth: () => Promise<{ userId: string | null }>, request: NextRequest, event: NextFetchEvent) => Promise<NextResponse>) {
  return async (request: NextRequest, event: NextFetchEvent): Promise<Response> => {
    const { pathname } = request.nextUrl;
    if (CLOSED.some((path) => path.test(pathname))) return NextResponse.json({ error: "not_found" }, { status: 404 });
    const session = sessionOf(request.headers.get("authorization"), request.cookies.get(SESSION_COOKIE)?.value);
    return await handler(async () => ({ userId: (session && (await signedIn(session))?.user.id) || null }), request, event);
  };
}
