import { NextResponse, type NextRequest } from "next/server";

// Who is let through the front door (src/proxy.ts). Each edition has its own (EDITIONS.md).

/**
 * What a server of one's own answers without a session. Everything else is
 * closed, a page or route added tomorrow included: a line here is the one way
 * to open it, and says why it has to be.
 */
export const OPEN: { path: RegExp; why: string }[] = [
  { path: /^\/sign-in\/?$/, why: "the way in" },
  { path: /^\/sign-up\/?$/, why: "the same page by its other name" },
  { path: /^\/sign-in\/mac\/?$/, why: "the Mac app opens it; signed out, it is the sign-in form, and then asks whether to let the app in" },
  { path: /^\/join\/[^/]+\/?$/, why: "an invitation, for somebody who has no account yet; its token is checked" },
  { path: /^\/new-password\/[^/]+\/?$/, why: "a link for a forgotten password; its token is checked" },
  { path: /^\/api\/session\/?$/, why: "takes the email and password and hands out the session; asked with neither, it answers 401" },
  { path: /^\/api\/session\/first\/?$/, why: "the first start, with the one-time password" },
  { path: /^\/api\/session\/(join|new-password)\/?$/, why: "what those two links' pages send, token and all" },
  { path: /^\/api\/session\/mac\/?$/, why: "the Mac app trades its one-time code for a session; letting it in checks the session itself" },
  { path: /^\/api\/session\/(provider|return)\/?$/, why: "to the team's sign-in provider and back" },
  { path: /^\/lesson\/[^/]+\/?$/, why: "a lesson somebody shared by link, for whoever has it; its token is checked" },
  { path: /^\/api\/lesson\/[^/]+\/?$/, why: "the same lesson for the Mac app, which opens it before anybody signs in; its token is checked" },
  { path: /^\/mate\/[^/]+\/?$/, why: "a mate somebody shared by link, for whoever has it; its token is checked, and adding it is behind the sign-in" },
  { path: /^\/api\/(lesson|mate)\/[^/]+\/picture\/?$/, why: "the picture those two links show in a chat, whose server fetches it; their token is checked" },
  { path: /^\/health\/?$/, why: "a host asks it whether the server is up; it says only that" },
  { path: /^\/\.well-known\/mates\.json$/, why: "the Mac app asks it how to sign in; it holds nothing the sign-in page does not" },
  { path: /^\/mcp\/agents\/?$/, why: "an outside agent's own token opens it (lib/mcp/outside.ts)" },
  { path: /^\/api\/mates\/plugins\/[^/]+\/(connect|callback)\/?$/, why: "checks the session itself: the Mac app opens it in a browser nobody has signed in on, which it sends to sign in, and a popup has to be told why it closes" },
];

const isRoute = (pathname: string) => /^\/(api|trpc|mcp|\.well-known)(\/|$)/.test(pathname);
const refuse = (status: number, error: string) => NextResponse.json({ error }, { status, headers: { "cache-control": "no-store" } });

/** Turns away whoever has no session: a page to the sign-in and back, a route with 401. Null lets the request through. */
export async function turnedAway(auth: () => Promise<{ userId: string | null }>, req: NextRequest): Promise<NextResponse | null> {
  const { pathname } = req.nextUrl;
  if (OPEN.some(({ path }) => path.test(pathname))) return null;
  // Screens with stand-in data (app/dev), in development only.
  if (process.env.NODE_ENV === "development" && pathname.startsWith("/dev/")) return null;
  try {
    if ((await auth()).userId) return null;
  } catch {
    // Whether the session holds could not be asked: closed until it can.
    return isRoute(pathname) ? refuse(503, "unavailable") : new NextResponse("The server is not ready yet. Try again in a moment.", { status: 503, headers: { "cache-control": "no-store", "retry-after": "5" } });
  }
  if (isRoute(pathname)) return refuse(401, "signed_out");
  const signIn = req.nextUrl.clone(), asked = new URLSearchParams(req.nextUrl.search);
  asked.delete("_rsc"); // Next's own, on a page fetched ahead
  const query = asked.toString();
  signIn.pathname = "/sign-in";
  signIn.search = pathname === "/" && !query ? "" : `?${new URLSearchParams({ return_to: query ? `${pathname}?${query}` : pathname })}`;
  // 303: a form that was sent is not sent on to the sign-in page.
  const response = NextResponse.redirect(signIn, 303);
  response.headers.set("cache-control", "no-store");
  return response;
}
