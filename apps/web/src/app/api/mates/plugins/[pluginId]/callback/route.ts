import { auth } from "@clerk/nextjs/server";
import { ConvexHttpClient } from "convex/browser";
import { anyApi } from "convex/server";
import { NextResponse, type NextRequest } from "next/server";
import { appBaseUrl, oauthCookieName, popupPage, validPending, type McpOauthPending } from "../../../../../../lib/mates/mcp-oauth-cookie";

export const dynamic = "force-dynamic";

/**
 * The authorization server sends the owner back here with a code. The
 * state must match the cookie set on the way out; the code and the PKCE
 * verifier go to Convex, which exchanges them and keeps the tokens.
 *
 * GitHub's install page comes back here too (connect's `install=1`), with
 * the code and the installation; the installation is not taken from the
 * query, since anyone can write one there: the app asks GitHub which
 * installations the person has (microApps/github.ts). A sign-in started
 * from a popup (`popup` in the cookie) ends on a page that tells its
 * opener, and adds the plugin first, as the plugin page would have.
 */
export async function GET(req: NextRequest, { params }: { params: Promise<{ pluginId: string }> }) {
  const { pluginId } = await params;
  const state = req.nextUrl.searchParams.get("state");
  const cookieName = state ? oauthCookieName(state) : null;
  // Every way out clears this sign-in's cookie: it is spent, succeeded or not.
  const raw = cookieName ? req.cookies.get(cookieName)?.value : undefined;
  let pending: McpOauthPending | null = null;
  try { pending = raw ? (JSON.parse(raw) as McpOauthPending) : null; } catch { pending = null; }
  const popup = pending?.popup === true;
  const spent = <T extends NextResponse>(response: T) => {
    if (cookieName) response.cookies.set(cookieName, "", { path: "/api/mates/plugins", maxAge: 0 });
    return response;
  };
  const leave = (to: string) => spent(NextResponse.redirect(to));
  const answer = (result: { ok: boolean; error?: string }) =>
    spent(new NextResponse(popupPage(result), { headers: { "Content-Type": "text/html; charset=utf-8" } }));
  const back = (query: string) => leave(`${appBaseUrl()}/?plugin=${encodeURIComponent(pluginId)}&${query}`);
  const { userId, getToken } = await auth();
  const token = userId ? (await getToken({ template: "convex" })) ?? (await getToken()) : null;
  if (!token) return popup ? answer({ ok: false, error: "not_signed_in" }) : leave(`${appBaseUrl()}/sign-in`);

  const code = req.nextUrl.searchParams.get("code");
  const denied = req.nextUrl.searchParams.get("error");
  if (denied) return popup ? answer({ ok: false, error: denied }) : back(`error=${encodeURIComponent(denied)}`);
  if (!pending || !code || !validPending(pending, userId!, pluginId, state)) {
    return popup ? answer({ ok: false, error: "state_mismatch" }) : back("error=state_mismatch");
  }

  const convex = new ConvexHttpClient(process.env.NEXT_PUBLIC_CONVEX_URL!);
  convex.setAuth(token);
  try {
    // Connecting from an app adds GitHub to the person's plugins, the same
    // connection their mates use; store needs the row. Kept if already there.
    if (popup) await convex.mutation(anyApi.mates.plugins.add, { organizationId: pending.organizationId, pluginId });
    await convex.action(anyApi.mates.pluginConnections.completeOAuth, {
      organizationId: pending.organizationId, pluginId, code, codeVerifier: pending.verifier, redirectUri: pending.redirectUri,
      clientId: pending.clientId, resource: pending.resource, authorizationServer: pending.authorizationServer, tokenEndpoint: pending.tokenEndpoint,
    });
  } catch (cause) {
    const reason = cause instanceof Error ? cause.message.replace(/^.*Error: /, "") : "sign-in failed";
    return popup ? answer({ ok: false, error: reason }) : back(`error=${encodeURIComponent(reason)}`);
  }
  return popup ? answer({ ok: true }) : back("connected=1");
}
