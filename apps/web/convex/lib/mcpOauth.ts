// OAuth for a remote MCP server, the way the MCP authorization spec lays
// it out: the server names its authorization server in protected-resource
// metadata, the authorization server describes itself, the client
// registers itself dynamically (no app to set up by hand), and the code
// flow runs with PKCE as a public client. Plain functions over fetch and
// Web Crypto, so the Convex runtime, Node and the tests all run them.

export interface McpOauthServer {
  /** The MCP endpoint, sent as the OAuth resource so the token is bound to it. */
  resource: string;
  authorizationServer: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  registrationEndpoint?: string;
  scopes: string[];
}

export interface McpTokens {
  accessToken: string;
  refreshToken?: string;
  /** Epoch ms, absent when the server did not say. */
  expiresAt?: number;
  scope?: string;
}

/** A refusal that came with an RFC 6749 error code (`invalid_grant`), kept as `code` so a caller can tell a dead grant from a hiccup. */
export class OauthRequestError extends Error {
  constructor(public code: string, status: number) { super(`${code} (${status})`); }
}

const json = async (response: Response) => {
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as { error?: unknown } | null;
    if (typeof body?.error === "string") throw new OauthRequestError(body.error, response.status);
    throw new Error(`${response.url || "request"} returned ${response.status}`);
  }
  return (await response.json()) as Record<string, unknown>;
};

function requireHttps(...urls: string[]): void {
  if (urls.some((url) => new URL(url).protocol !== "https:")) {
    throw new Error("OAuth endpoints must use HTTPS");
  }
}

/** What the MCP server and its authorization server say about themselves. */
export async function discoverMcpOauth(mcpUrl: string, fetcher: typeof fetch = fetch): Promise<McpOauthServer> {
  const url = new URL(mcpUrl);
  requireHttps(mcpUrl);
  // Path-aware first (RFC 9728), then the origin-wide document.
  const candidates = [
    `${url.origin}/.well-known/oauth-protected-resource${url.pathname === "/" ? "" : url.pathname}`,
    `${url.origin}/.well-known/oauth-protected-resource`,
  ];
  let resource: Record<string, unknown> | null = null;
  for (const candidate of candidates) {
    const response = await fetcher(candidate, { redirect: "error" }).catch(() => null);
    if (response?.ok) { resource = (await response.json()) as Record<string, unknown>; break; }
  }
  if (!resource) throw new Error("The server publishes no OAuth resource metadata");
  const servers = resource.authorization_servers;
  const authorizationServer = Array.isArray(servers) && typeof servers[0] === "string" ? servers[0] : null;
  if (!authorizationServer) throw new Error("The server names no authorization server");
  requireHttps(authorizationServer);
  const issuer = new URL(authorizationServer);
  const metadataUrls = [
    `${issuer.origin}/.well-known/oauth-authorization-server${issuer.pathname === "/" ? "" : issuer.pathname}`,
    `${issuer.origin}/.well-known/openid-configuration`,
  ];
  let metadata: Record<string, unknown> | null = null;
  for (const candidate of metadataUrls) {
    const response = await fetcher(candidate, { redirect: "error" }).catch(() => null);
    if (response?.ok) { metadata = (await response.json()) as Record<string, unknown>; break; }
  }
  if (!metadata || typeof metadata.authorization_endpoint !== "string" || typeof metadata.token_endpoint !== "string") {
    throw new Error("The authorization server publishes no usable metadata");
  }
  requireHttps(
    typeof resource.resource === "string" ? resource.resource : mcpUrl,
    metadata.authorization_endpoint,
    metadata.token_endpoint,
    ...(typeof metadata.registration_endpoint === "string" ? [metadata.registration_endpoint] : []),
  );
  const scopes = Array.isArray(resource.scopes_supported) ? resource.scopes_supported.filter((s): s is string => typeof s === "string")
    : Array.isArray(metadata.scopes_supported) ? metadata.scopes_supported.filter((s): s is string => typeof s === "string") : [];
  return {
    resource: typeof resource.resource === "string" ? resource.resource : mcpUrl,
    authorizationServer,
    authorizationEndpoint: metadata.authorization_endpoint,
    tokenEndpoint: metadata.token_endpoint,
    registrationEndpoint: typeof metadata.registration_endpoint === "string" ? metadata.registration_endpoint : undefined,
    scopes,
  };
}

/** Recheck trusted catalog metadata before a public action uses callback-supplied URLs. */
export async function verifyMcpOauthSource(
  mcpUrl: string,
  pending: Pick<McpOauthServer, "resource" | "authorizationServer" | "tokenEndpoint">,
  fetcher: typeof fetch = fetch,
): Promise<void> {
  const current = await discoverMcpOauth(mcpUrl, fetcher);
  if (current.resource !== pending.resource ||
      current.authorizationServer !== pending.authorizationServer ||
      current.tokenEndpoint !== pending.tokenEndpoint ||
      new URL(current.tokenEndpoint).protocol !== "https:") {
    throw new Error("OAuth server changed or is invalid");
  }
}

/** A public client registered for one redirect URI; the id is all it needs. */
export async function registerMcpClient(server: McpOauthServer, options: { clientName: string; redirectUri: string; clientUri?: string }, fetcher: typeof fetch = fetch): Promise<string> {
  if (!server.registrationEndpoint) throw new Error("The authorization server does not register clients");
  const body = await json(await fetcher(server.registrationEndpoint, {
    method: "POST",
    redirect: "error",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({
      client_name: options.clientName,
      ...(options.clientUri ? { client_uri: options.clientUri } : {}),
      redirect_uris: [options.redirectUri],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
      ...(server.scopes.length ? { scope: server.scopes.join(" ") } : {}),
    }),
  }));
  if (typeof body.client_id !== "string") throw new Error("Registration returned no client id");
  return body.client_id;
}

const base64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

/** A PKCE pair: the verifier stays with us, the challenge goes in the URL. */
export async function pkcePair(): Promise<{ verifier: string; challenge: string }> {
  const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
  return { verifier, challenge: base64url(digest) };
}

export function randomState(): string {
  return base64url(crypto.getRandomValues(new Uint8Array(24)));
}

export function authorizeUrl(server: McpOauthServer, options: { clientId: string; redirectUri: string; state: string; challenge: string; includeResource?: boolean; extraParams?: Record<string, string> }): string {
  const url = new URL(server.authorizationEndpoint);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", options.clientId);
  url.searchParams.set("redirect_uri", options.redirectUri);
  url.searchParams.set("state", options.state);
  url.searchParams.set("code_challenge", options.challenge);
  url.searchParams.set("code_challenge_method", "S256");
  if (options.includeResource !== false) url.searchParams.set("resource", server.resource);
  if (server.scopes.length) url.searchParams.set("scope", server.scopes.join(" "));
  // A registered app's own parameters (lib/matePlugins authorizeParams);
  // none may stand in for the ones above.
  for (const [key, value] of Object.entries(options.extraParams ?? {})) {
    if (!url.searchParams.has(key)) url.searchParams.set(key, value);
  }
  return url.toString();
}

function tokensFrom(body: Record<string, unknown>, now: number): McpTokens {
  if (typeof body.access_token !== "string") throw new Error("The token response carries no access token");
  const expiresIn = typeof body.expires_in === "number" ? body.expires_in : Number(body.expires_in);
  return {
    accessToken: body.access_token,
    ...(typeof body.refresh_token === "string" ? { refreshToken: body.refresh_token } : {}),
    ...(Number.isFinite(expiresIn) && expiresIn > 0 ? { expiresAt: now + expiresIn * 1000 } : {}),
    ...(typeof body.scope === "string" ? { scope: body.scope } : {}),
  };
}

export async function exchangeMcpCode(server: Pick<McpOauthServer, "tokenEndpoint" | "resource">, options: { clientId: string; code: string; verifier: string; redirectUri: string; clientSecret?: string; includeResource?: boolean }, fetcher: typeof fetch = fetch, now = Date.now()): Promise<McpTokens> {
  const body = await json(await fetcher(server.tokenEndpoint, {
    method: "POST",
    redirect: "error",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code: options.code,
      redirect_uri: options.redirectUri,
      client_id: options.clientId,
      // A code GitHub issues while installing its app was made with no
      // PKCE challenge, and is exchanged with no verifier.
      ...(options.verifier ? { code_verifier: options.verifier } : {}),
      ...(options.clientSecret ? { client_secret: options.clientSecret } : {}),
      ...(options.includeResource === false ? {} : { resource: server.resource }),
    }),
  }));
  return tokensFrom(body, now);
}

export async function refreshMcpTokens(server: Pick<McpOauthServer, "tokenEndpoint" | "resource">, options: { clientId: string; refreshToken: string; clientSecret?: string; includeResource?: boolean }, fetcher: typeof fetch = fetch, now = Date.now()): Promise<McpTokens> {
  const body = await json(await fetcher(server.tokenEndpoint, {
    method: "POST",
    redirect: "error",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: options.refreshToken,
      client_id: options.clientId,
      ...(options.clientSecret ? { client_secret: options.clientSecret } : {}),
      ...(options.includeResource === false ? {} : { resource: server.resource }),
    }),
  }));
  const tokens = tokensFrom(body, now);
  // A server that rotates refresh tokens sends a new one; one that does not
  // expects the old one to keep working.
  return { ...tokens, refreshToken: tokens.refreshToken ?? options.refreshToken };
}

/** Refresh this far ahead of expiry, so a token never dies mid-turn. */
export const REFRESH_AHEAD_MS = 2 * 60 * 1000;

export function needsRefresh(tokens: Pick<McpTokens, "expiresAt">, now = Date.now()): boolean {
  return tokens.expiresAt !== undefined && tokens.expiresAt - now < REFRESH_AHEAD_MS;
}
