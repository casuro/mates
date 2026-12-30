import { auth } from "@clerk/nextjs/server";
import { NextResponse, type NextRequest } from "next/server";
import { authorizeUrl, discoverMcpOauth, pkcePair, randomState, registerMcpClient, type McpOauthServer } from "../../../../../../../convex/lib/mcpOauth";
import { pluginById, type PluginDefinition } from "../../../../../../../convex/lib/matePlugins";
import { MCP_OAUTH_COOKIE_MAX_AGE, appBaseUrl, desktopDetour, oauthCookieName, popupPage, redirectUriFor, type McpOauthPending } from "../../../../../../lib/mates/mcp-oauth-cookie";

export const dynamic = "force-dynamic";

/**
 * Start signing the owner in to a plugin: for an MCP server, find its
 * authorization server, register us as a public client there, and send
 * the owner off with a PKCE challenge; for a product's own app (`signIn:
 * "app"`), straight to the page its adapter names, with no discovery and
 * no PKCE. The callback beside this finishes either.
 *
 * Two more for an app's Connect GitHub button:
 * `popup=1`, the callback answers the page that
 * opened the popup instead of redirecting; `install=1`, the person goes to
 * the GitHub App's install page, which signs them in as it installs
 * ("Request user authorization during installation") and comes back to
 * the same callback with a code issued without our PKCE challenge.
 *
 * And two for the Mac app, which opens the same in the person's browser:
 * `desktop=1` and `person` (desktopDetour).
 */
export async function GET(req: NextRequest, { params }: { params: Promise<{ pluginId: string }> }) {
  const { pluginId } = await params;
  const popup = req.nextUrl.searchParams.get("popup") === "1";
  const install = req.nextUrl.searchParams.get("install") === "1";
  // A popup has no page to go back to: it tells its opener and closes.
  const fail = (error: string) =>
    popup
      ? new NextResponse(popupPage({ ok: false, error }), { headers: { "Content-Type": "text/html; charset=utf-8" } })
      : NextResponse.redirect(`${appBaseUrl()}/?plugin=${encodeURIComponent(pluginId)}&error=${encodeURIComponent(error)}`);
  const { userId } = await auth();
  const detour = desktopDetour(req.nextUrl, userId);
  if (detour) return "signIn" in detour ? NextResponse.redirect(detour.signIn) : fail(detour.error);
  if (!userId) return popup ? fail("not_signed_in") : NextResponse.redirect(`${appBaseUrl()}/sign-in`);
  const organizationId = req.nextUrl.searchParams.get("organizationId") ?? "";
  const plugin = pluginById(pluginId);
  if (!plugin?.signIn || !organizationId) return fail("unknown_plugin");
  // Only GitHub signs in by installing its app.
  if (install && plugin.id !== "github") return fail("unknown_plugin");

  try {
    const start: Start = { userId, organizationId, redirectUri: redirectUriFor(pluginId), state: randomState(), ...(popup ? { popup } : {}) };
    const started = plugin.signIn === "app" ? await startApp(plugin, start) : await startMcp(plugin, start);
    const { authorization, pending } = install ? startInstall(started) : started;
    const response = NextResponse.redirect(authorization);
    response.cookies.set(oauthCookieName(start.state), JSON.stringify(pending), {
      httpOnly: true, sameSite: "lax", secure: appBaseUrl().startsWith("https"), path: "/api/mates/plugins", maxAge: MCP_OAUTH_COOKIE_MAX_AGE,
    });
    return response;
  } catch (cause) {
    return fail(cause instanceof Error ? cause.message : "could not start sign-in");
  }
}

type Start = Pick<McpOauthPending, "userId" | "organizationId" | "redirectUri" | "state" | "popup">;
type Started = { authorization: string; pending: McpOauthPending };

async function startMcp(plugin: PluginDefinition, start: Start): Promise<Started> {
  if (!plugin.mcp) throw new Error(`${plugin.name} has no MCP server`);
  const server: McpOauthServer = await discoverMcpOauth(plugin.mcp);
  // A registered app (lib/matePlugins oauthApp) brings its own client;
  // every other server registers one for us.
  const app = plugin.oauthApp;
  const clientId = app
    ? process.env[app.clientIdEnv]?.trim()
    : await registerMcpClient(server, { clientName: "Mates", clientUri: appBaseUrl(), redirectUri: start.redirectUri });
  if (!clientId) throw new Error(`${plugin.name} is not configured for this workspace`);
  const { verifier, challenge } = await pkcePair();
  return {
    authorization: authorizeUrl(
      app ? { ...server, scopes: app.scopes } : server,
      { clientId, redirectUri: start.redirectUri, state: start.state, challenge, includeResource: app?.sendResource ?? true, extraParams: app?.authorizeParams },
    ),
    pending: {
      ...start, verifier, pluginId: plugin.id, clientId,
      resource: server.resource, authorizationServer: server.authorizationServer, tokenEndpoint: server.tokenEndpoint,
    },
  };
}

async function startApp(plugin: PluginDefinition, start: Start): Promise<Started> {
  const app = plugin.oauthApp;
  if (!app?.direct || !app.resource) throw new Error(`${plugin.name} has no app to sign in to`);
  const clientId = process.env[app.clientIdEnv]?.trim();
  if (!clientId) throw new Error(`${plugin.name} is not configured for this workspace`);
  const authorization = app.direct.authorizeUrl({ clientId, redirectUri: start.redirectUri, state: start.state, scopes: app.scopes });
  return {
    authorization,
    // The endpoints come from the catalog, which completeOAuth checks them
    // against again (lib/oauthApps), so none of this is taken on trust.
    pending: {
      ...start, verifier: "", pluginId: plugin.id, clientId,
      resource: app.resource, authorizationServer: new URL(authorization).origin, tokenEndpoint: app.tokenEndpoint,
    },
  };
}

/**
 * A GitHub sign-in made by installing the app: the same endpoints and
 * client as the sign-in (so completeOAuth checks them as it always does),
 * but the person goes to the install page, with our state, which GitHub
 * hands back to the callback. GitHub issues that code with no PKCE
 * challenge, so there is no verifier to keep; the exchange leaves it out.
 */
function startInstall(started: Started): Started {
  const slug = process.env.GITHUB_MATE_APP_SLUG?.trim();
  if (!slug) throw new Error("GitHub is not configured for this workspace");
  const url = new URL(`https://github.com/apps/${encodeURIComponent(slug)}/installations/new`);
  url.searchParams.set("state", started.pending.state);
  return { authorization: url.toString(), pending: { ...started.pending, verifier: "" } };
}
