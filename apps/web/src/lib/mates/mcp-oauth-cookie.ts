import { PRODUCT_NAME } from "@/lib/site";

// What a sign-in in flight needs to finish, carried in one HTTP-only
// cookie between the redirect out and the callback: the PKCE verifier and
// the state that ties the callback to this browser, plus what discovery
// and registration found so the callback does not repeat them.

export const MCP_OAUTH_COOKIE = "mate_mcp_oauth";
export const MCP_OAUTH_COOKIE_MAX_AGE = 10 * 60;

export interface McpOauthPending {
  state: string;
  userId: string;
  verifier: string;
  pluginId: string;
  organizationId: string;
  clientId: string;
  resource: string;
  authorizationServer: string;
  tokenEndpoint: string;
  redirectUri: string;
  // Started from an app's Connect GitHub button (popup=1): the callback
  // answers the popup's opener instead of redirecting, and adds the plugin
  // to the person's plugins first, since no plugin page did.
  popup?: boolean;
}

export function oauthCookieName(state: string): string {
  return `${MCP_OAUTH_COOKIE}_${state}`;
}

export function validPending(
  pending: Pick<McpOauthPending, "state" | "pluginId" | "userId"> | null,
  userId: string,
  pluginId: string,
  state: string | null,
): boolean {
  return !!pending && !!state && pending.state === state && pending.pluginId === pluginId && pending.userId === userId;
}

export function appBaseUrl(): string {
  return (process.env.NEXT_PUBLIC_BASE_APP_URL || "http://localhost:3000").replace(/\/+$/, "");
}

export function redirectUriFor(pluginId: string): string {
  return `${appBaseUrl()}/api/mates/plugins/${encodeURIComponent(pluginId)}/callback`;
}

/**
 * A connect started by the Mac app (`desktop=1`), which opens it in the
 * person's own browser: nobody is signed in there, or somebody else is, more
 * often than in a popup of our own page. Signed out, they sign in and come
 * back to the same address; as somebody else than the app's `person` (their
 * Clerk id), GitHub would be connected to the wrong account, so it is refused.
 * Null: go on.
 */
export function desktopDetour(url: URL, userId: string | null): { signIn: string } | { error: string } | null {
  if (url.searchParams.get("desktop") !== "1") return null;
  if (!userId) return { signIn: `${appBaseUrl()}/sign-in?return_to=${encodeURIComponent(url.pathname + url.search)}` };
  const person = url.searchParams.get("person");
  return person && person !== userId
    ? { error: `This browser is signed in to ${PRODUCT_NAME} as somebody else. Sign out of ${PRODUCT_NAME} here, then connect again from the app.` }
    : null;
}

/** What a sign-in popup tells the page that opened it. */
export interface PopupResult {
  type: "casuro:github";
  ok: boolean;
  error?: string;
}

/**
 * The small page a sign-in popup ends on: it posts the result to the page
 * that opened it, only if that page is ours, and closes itself.
 */
export function popupPage(result: Omit<PopupResult, "type">): string {
  const message: PopupResult = { type: "casuro:github", ...result };
  // Inside a script element: nothing in the values may close it. The
  // message goes only to a page on this page's own origin, which is where
  // the button that opened the popup lives (not NEXT_PUBLIC_BASE_APP_URL:
  // on another port in development the message was dropped unseen).
  const json = (value: unknown) => JSON.stringify(value).replace(/</g, "\\u003c");
  // A popup closes at once and its opener says what went wrong. A tab the Mac
  // app opened stays, so it says so itself; a code like "access_denied" is
  // for our pages, not for a person.
  const why = !result.ok && result.error?.includes(" ") ? `${result.error.replace(/[&<>]/g, (c) => `&#${c.charCodeAt(0)};`).replace(/\.$/, "")}.` : "";
  return `<!doctype html><html><head><meta charset="utf-8"><title>GitHub</title></head><body>`
    + `<p style="font:14px system-ui,sans-serif;color:#555;padding:24px">${result.ok ? "Connected." : "GitHub did not connect."} ${why ? `${why} ` : ""}You can close this window.</p>`
    + `<script>try{if(window.opener)window.opener.postMessage(${json(message)},location.origin)}finally{window.close()}</script>`
    + `</body></html>`;
}
