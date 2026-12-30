import { createHash } from "node:crypto";
import { auth } from "@clerk/nextjs/server";
import type { AuthInfo } from "@modelcontextprotocol/server";
import { getPublicOrigin } from "mcp-handler";
import { mcpAcceptsClient } from "../studio/client";
import { PRODUCT_NAME } from "@/lib/site";

// Sign-in for Casuro's MCP server (docs/mcp-server.md): Clerk is the OAuth
// authorization server, and /mcp is a protected resource that accepts the
// access tokens it issues. Tokens are opaque, so each request is verified
// with Clerk, and a revoked token stops working at once.

/** Where the MCP endpoint's protected resource metadata is served (RFC 9728). */
export const RESOURCE_METADATA_PATH = "/.well-known/oauth-protected-resource/mcp";

/**
 * The Clerk instance's issuer, read from the publishable key: `pk_test_`
 * or `pk_live_` followed by the base64 of the Frontend API host and a `$`.
 */
export function clerkIssuer(publishableKey = process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY): string {
  const encoded = publishableKey?.match(/^pk_(?:test|live)_(.+)$/)?.[1];
  const host = encoded ? Buffer.from(encoded, "base64").toString("utf8").replace(/\$$/, "") : "";
  if (!/^[a-z0-9.-]+$/i.test(host)) throw new Error("NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY does not name a Clerk instance");
  return `https://${host}`;
}

/** What each token was issued for, which never changes, by the token's hash: Clerk is asked once and not on every request. */
const kept = new Map<string, string[]>();
const KEPT_MAX = 10_000;

const listOf = (aud: unknown) => (Array.isArray(aud) ? aud : [aud]).filter((one): one is string => typeof one === "string" && one !== "");

/**
 * The addresses a token was issued for (RFC 8707): what the client named as
 * `resource` when the person signed in. Clerk adds them where "Include
 * Audience" is on (OAuth applications, Settings); none otherwise. Only for a
 * token Clerk has accepted. @clerk/nextjs does not pass them on, so a JWT is
 * read here, and of an opaque token Clerk is asked:
 * https://clerk.com/docs/guides/configure/auth-strategies/oauth/verify-oauth-tokens
 */
async function audiencesOf(token: string): Promise<string[]> {
  const parts = token.split(".");
  if (parts.length === 3) return listOf((JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8")) as { aud?: unknown }).aud);
  const secret = process.env.CLERK_SECRET_KEY;
  if (!secret) return [];
  const hash = createHash("sha256").update(token).digest("hex");
  const known = kept.get(hash);
  if (known) return known;
  const res = await fetch(`${process.env.CLERK_API_URL || "https://api.clerk.com"}/v1/oauth_applications/access_tokens/verify`, {
    method: "POST",
    headers: { authorization: `Bearer ${secret}`, "content-type": "application/json" },
    body: JSON.stringify({ access_token: token }),
    cache: "no-store",
    signal: AbortSignal.timeout(5000),
  });
  // Thrown, so that the token is refused this time and nothing is remembered.
  if (!res.ok) throw new Error(`Clerk did not say what a token is for: ${res.status}`);
  const audiences = listOf(((await res.json()) as { aud?: unknown }).aud);
  if (kept.size >= KEPT_MAX) kept.clear();
  kept.set(hash, audiences);
  return audiences;
}

/**
 * Whether a token is for this door. One that names addresses must name this
 * one. One that names none was issued before Clerk was told to add them, or to
 * a client that does not say where it is going: it is taken, so that whoever
 * is connected stays so, until MCP_REQUIRE_AUDIENCE is "1" (docs/mcp-server.md).
 */
async function isFor(req: Request, door: Door, token: string): Promise<boolean> {
  const audiences = await audiencesOf(token);
  if (!audiences.length) return process.env.MCP_REQUIRE_AUDIENCE !== "1";
  // The app's own address where it is known: a request can claim to be at any other.
  const origin = process.env.NEXT_PUBLIC_BASE_APP_URL?.replace(/\/+$/, "") || getPublicOrigin(req);
  return audiences.some((one) => one.replace(/\/+$/, "") === `${origin}${door}`);
}

type Door = "/mcp" | "/mcp/dots";

/** For one door: the token's Clerk user, as the MCP SDK's AuthInfo, or undefined when Clerk does not accept the token or it is for somewhere else. */
export const verifyMcpToken = (door: Door) => async (req: Request, token?: string): Promise<AuthInfo | undefined> => {
  if (!token) return undefined;
  const session = await auth({ acceptsToken: "oauth_token" });
  // Studio's token opens Studio's routes only (lib/studio/client.ts).
  if (!session.isAuthenticated || !session.userId || !mcpAcceptsClient(session.clientId)) return undefined;
  if (!(await isFor(req, door, token))) return undefined;
  return {
    token,
    clientId: session.clientId ?? "",
    scopes: session.scopes ?? [],
    extra: { userId: session.userId },
  };
};

/** The Clerk user id a verified request carries. */
export function mcpUserId(authInfo: AuthInfo | undefined): string {
  const userId = authInfo?.extra?.userId;
  if (typeof userId !== "string" || !userId) throw new Error(`This request is not signed in to ${PRODUCT_NAME}.`);
  return userId;
}
