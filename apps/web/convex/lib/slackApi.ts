import type { DirectOauth, OauthCredentials, OauthTokens } from "./matePlugins";

// Slack, in plain fetch: its OAuth dialect for the direct sign-in the
// catalog declares (lib/matePlugins `oauthApp.direct`), and the Web API a
// mate calls with the bot token that sign-in holds (mates/slack.ts). No
// server imports, so the catalog can carry the adapter into the browser.

const AUTHORIZE_URL = "https://slack.com/oauth/v2/authorize";
const TOKEN_URL = "https://slack.com/api/oauth.v2.access";
const TIMEOUT_MS = 15_000;

/** Slack answered with an error code (`not_in_channel`, `token_expired`). */
export class SlackApiError extends Error {
  constructor(public code: string, public retryAfter?: number) { super(`Slack: ${code}`); }
}

export async function slackApi(method: string, token: string, args: Record<string, unknown>, fetcher: typeof fetch = fetch): Promise<Record<string, unknown>> {
  // Form-encoded, as Slack has always taken; JSON when an argument is not a
  // string (the streaming methods' chunk arrays).
  const json = Object.values(args).some((value) => typeof value !== "string");
  const response = await fetcher(`https://slack.com/api/${method}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": json ? "application/json; charset=utf-8" : "application/x-www-form-urlencoded" },
    body: json ? JSON.stringify(args) : new URLSearchParams(args as Record<string, string>),
    redirect: "error", signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (response.status === 429) throw new SlackApiError("rate_limited", Number(response.headers.get("retry-after") ?? 1));
  if (!response.ok) throw new SlackApiError(`http_${response.status}`);
  const body = await response.json() as Record<string, unknown>;
  if (body.ok !== true) throw new SlackApiError(typeof body.error === "string" ? body.error : "unknown_error");
  return body;
}

/**
 * oauth.v2.access, for the code exchange and the refresh alike: the app's
 * credentials go as HTTP Basic, which Slack prefers to form fields.
 */
export async function slackToken(form: Record<string, string>, { clientId, clientSecret }: OauthCredentials, fetcher: typeof fetch = fetch, now = Date.now()): Promise<OauthTokens> {
  const response = await fetcher(TOKEN_URL, {
    method: "POST", redirect: "error", headers: {
      Authorization: `Basic ${btoa(`${clientId}:${clientSecret}`)}`,
      "Content-Type": "application/x-www-form-urlencoded",
    }, body: new URLSearchParams(form), signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!response.ok) throw new SlackApiError(`oauth_http_${response.status}`);
  const body = await response.json() as Record<string, unknown>;
  if (body.ok !== true) throw new SlackApiError(typeof body.error === "string" ? body.error : "oauth_failed");
  return slackTokens(body, now);
}

/**
 * A token response in the common shape. The bot token sits at the top
 * level and `team` / `authed_user` say where it was installed and by whom;
 * no user token is asked for, so `authed_user` carries only the id.
 */
export function slackTokens(body: Record<string, unknown>, now: number): OauthTokens {
  if (typeof body.access_token !== "string") throw new SlackApiError("no_bot_token");
  const team = body.team as { id?: unknown } | undefined;
  const user = body.authed_user as { id?: unknown } | undefined;
  const expiresIn = typeof body.expires_in === "number" ? body.expires_in : NaN;
  return {
    accessToken: body.access_token,
    ...(typeof body.refresh_token === "string" ? { refreshToken: body.refresh_token } : {}),
    ...(Number.isFinite(expiresIn) && expiresIn > 0 ? { expiresAt: now + expiresIn * 1000 } : {}),
    ...(typeof body.scope === "string" ? { scope: body.scope } : {}),
    ...(typeof team?.id === "string" && typeof user?.id === "string" ? { account: { teamId: team.id, userId: user.id } } : {}),
  };
}

export const slackOauth: DirectOauth = {
  authorizeUrl({ clientId, redirectUri, state, scopes }) {
    const url = new URL(AUTHORIZE_URL);
    // Comma-separated is what Slack documents for `scope`.
    url.search = new URLSearchParams({ client_id: clientId, redirect_uri: redirectUri, state, scope: scopes.join(",") }).toString();
    return url.toString();
  },
  async exchange({ code, redirectUri }, credentials) {
    const tokens = await slackToken({ code, redirect_uri: redirectUri }, credentials);
    if (!tokens.account) throw new SlackApiError("no_identity");
    return tokens;
  },
  async refresh(refreshToken, credentials) {
    const tokens = await slackToken({ grant_type: "refresh_token", refresh_token: refreshToken }, credentials);
    // Slack rotates the refresh token on every use and sends the new one;
    // keep the old one only if it ever stopped doing so.
    return { ...tokens, refreshToken: tokens.refreshToken ?? refreshToken };
  },
};
