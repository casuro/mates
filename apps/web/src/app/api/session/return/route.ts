import { NextResponse, type NextRequest } from "next/server";
import { api } from "../../../../../convex/_generated/api";
import { appBaseUrl } from "@/lib/mates/mcp-oauth-cookie";
import { convex, secret } from "@/lib/mcp/tasks";
import { setSession } from "@/lib/owner-sign-in/cookie";
import { joinedPath } from "@/lib/owner-sign-in/iphone";
import { NoProvider, beganHere, dropFlow, pageHere, refusedPage, whoCameBack, whyNot, type Person } from "@/lib/owner-sign-in/provider";

// Where the provider sends everybody back: people who sign in, people with an
// invitation, and an admin's test, which signs nobody in.

export const dynamic = "force-dynamic";

const NO_STORE = { "cache-control": "no-store" };

/** The end of a test's window. What came of it is on the page that opened it. */
const testOver = () =>
  new NextResponse(
    `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="color-scheme" content="light dark"><title>Test</title><body style="font:15px system-ui;display:grid;place-items:center;min-height:90vh;margin:0">You can close this window.<script>window.close()</script></body></html>`,
    { headers: { ...NO_STORE, "content-type": "text/html; charset=utf-8" } },
  );

export async function GET(req: NextRequest) {
  const params = req.nextUrl.searchParams;
  const state = params.get("state");
  const back = (code: string, next?: string) => NextResponse.redirect(refusedPage(code, next), { headers: NO_STORE });
  if (!state || !beganHere(req, state)) return back("late");
  const response = await cameBack(req, state, params, back).catch((error: unknown) => {
    // eslint-disable-next-line no-console -- an unexpected failure, for the server log; the name only, since Convex's message can repeat the arguments
    console.error("[session] the way back from the provider failed", error instanceof Error ? error.name : "unknown");
    return back("failed");
  });
  dropFlow(response, req, state);
  return response;
}

async function cameBack(req: NextRequest, state: string, params: URLSearchParams, back: (code: string, next?: string) => NextResponse): Promise<NextResponse> {
  const flow = await convex().action(api.team.provider.take, { secret: secret(), state });
  if (!flow) return back("late");
  const { id, purpose, provider, next, linkId } = flow;
  if (!provider) return back("off", next);

  let person: Person;
  try {
    person = await whoCameBack(provider, { state, nonce: flow.nonce, verifier: flow.verifier }, params);
  } catch (error) {
    if (purpose === "test") {
      await convex().action(api.team.provider.finishTest, { secret: secret(), id, failed: whyNot(error) });
      return testOver();
    }
    // eslint-disable-next-line no-console -- why nobody can sign in, for the server log; the provider's code and nothing it sent
    console.error("[session] the provider's answer was refused", error instanceof Error ? error.name : "unknown", (error as { code?: unknown })?.code ?? "");
    return back(params.get("error") === "access_denied" ? "denied" : error instanceof NoProvider ? "unreachable" : "failed", next);
  }

  if (purpose === "test") {
    await convex().action(api.team.provider.finishTest, { secret: secret(), id, passed: { as: person.email ?? person.name ?? person.subject, issuer: person.issuer } });
    return testOver();
  }
  const entered = await convex().action(api.team.provider.finish, { secret: secret(), person, linkId, device: "Browser" });
  if ("refused" in entered) return back(entered.refused, next);
  const response = NextResponse.redirect(pageHere(next ?? (purpose === "join" ? joinedPath(appBaseUrl()) : "/")), { headers: NO_STORE });
  setSession(response, req, entered.session);
  return response;
}
