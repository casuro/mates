// Which OAuth client a Clerk access token was issued to. Studio, Casuro's
// Mac app, signs in as one registered Clerk application, and MCP
// clients register their own (docs/mcp-server.md), so the client id tells
// the two apart: a token issued to Studio opens only Studio's routes, and a
// token issued to Claude Code or any other MCP client opens only /mcp. A
// stolen token then reaches no more than the app it was issued for.
// No imports, so the tests can load it without Clerk.

/** Studio's registered Clerk client id, or undefined while it is not set. */
export function studioClientId(): string | undefined {
  return process.env.STUDIO_OAUTH_CLIENT_ID?.trim() || undefined;
}

/**
 * Whether Studio's routes take a token issued to this client. Until
 * STUDIO_OAUTH_CLIENT_ID is set, any client Clerk accepts is taken, as
 * before the check existed.
 */
export function studioAcceptsClient(clientId: string | null | undefined): boolean {
  const studio = studioClientId();
  return !studio || clientId === studio;
}

/** Whether /mcp takes a token issued to this client: anyone's but Studio's. */
export function mcpAcceptsClient(clientId: string | null | undefined): boolean {
  const studio = studioClientId();
  return !studio || clientId !== studio;
}
