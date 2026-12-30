import { NextResponse, type NextRequest } from "next/server";
import { api } from "../../../../convex/_generated/api";
import { convex, secret } from "@/lib/mcp/tasks";
import { callerAddress } from "@/lib/owner-sign-in/address";
import { setSession } from "@/lib/owner-sign-in/cookie";
import { knownDevice, rememberDevice } from "@/lib/owner-sign-in/device";
import { waitMessage } from "@/lib/owner-sign-in/refusals";
import { SESSION_COOKIE, forget, sessionOf, signedIn } from "@/lib/owner-sign-in/session";

// Signing in with an email and its password (convex/ownerSession.ts).
//
//   POST { email, password }   opens a session, as a cookie; with { keep: "token", device }, which the Mac app sends, in the answer instead.
//   GET                 a token for Convex and who it is for, or 401
//   DELETE              ends the session

export const dynamic = "force-dynamic";

const answer = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { "cache-control": "no-store" } });
const sessionFrom = (req: NextRequest) => sessionOf(req.headers.get("authorization"), req.cookies.get(SESSION_COOKIE)?.value);

export async function POST(req: NextRequest) {
  // JSON only: another site's form cannot send it.
  if (!req.headers.get("content-type")?.startsWith("application/json")) return answer({ error: "Send JSON." }, 415);
  const body = (await req.json().catch(() => null)) as { email?: unknown; password?: unknown; keep?: unknown; device?: unknown } | null;
  // One that is missing is refused as a wrong one is, and takes as long.
  const [email, password] = [body?.email, body?.password].map((said) => (typeof said === "string" ? said : ""));
  try {
    const opened = await convex().action(api.ownerSession.open, { secret: secret(), email, password, from: callerAddress(req.headers), known: knownDevice(req, email) ?? undefined, device: typeof body?.device === "string" ? body.device : "Browser" });
    if ("session" in opened) {
      if (body?.keep === "token") return answer({ session: opened.session });
      const response = answer({ ok: true });
      setSession(response, req, opened.session);
      rememberDevice(response, req, email);
      return response;
    }
    if (opened.refused === "wrong") return answer({ error: "That email and password do not match." }, 401);
    const response = answer({ error: waitMessage(opened.waitMs) }, 429);
    response.headers.set("retry-after", String(Math.ceil(opened.waitMs / 1000)));
    return response;
  } catch (error) {
    // The name only: Convex's message can repeat the arguments, the password among them.
    // eslint-disable-next-line no-console -- an unexpected failure, for the server log
    console.error("[session] sign-in failed", error instanceof Error ? error.name : "unknown");
    return answer({ error: "The server could not check the password. Try again." }, 503);
  }
}

export async function GET(req: NextRequest) {
  const session = sessionFrom(req);
  try {
    const signed = session ? await signedIn(session, true) : null;
    if (!signed) return answer({ error: "signed_out" }, 401);
    const response = answer(signed);
    // A cookie in use is kept as long as its session is.
    if (session === req.cookies.get(SESSION_COOKIE)?.value) {
      setSession(response, req, session!);
      // Every page asks this once signed in, whichever way the person came in.
      rememberDevice(response, req, signed.user.email);
    }
    return response;
  } catch {
    return answer({ error: "unavailable" }, 503);
  }
}

export async function DELETE(req: NextRequest) {
  const session = sessionFrom(req);
  if (session) {
    await convex().mutation(api.ownerSession.close, { session }).catch(() => null);
    forget(session);
  }
  const response = answer({ ok: true });
  setSession(response, req, "");
  return response;
}
