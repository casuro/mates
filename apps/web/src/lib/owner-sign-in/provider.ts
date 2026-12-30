import { createHash } from "node:crypto";
import type { NextRequest, NextResponse } from "next/server";
import * as oidc from "openid-client";
import { appBaseUrl } from "@/lib/mates/mcp-oauth-cookie";

// Talking to the team's own sign-in provider: OpenID Connect's code flow, by
// openid-client. Who is let in is decided in convex/team/provider.ts.

export type Provider = { kind: "google" | "microsoft" | "okta" | "oidc"; issuer: string; clientId: string; secret: string };
/** Who the provider says it is. `email` only when the provider vouches for it; `hosted`: the domain Google runs this account for (its `hd`), which a private account has not. */
export type Person = { issuer: string; subject: string; email?: string; hosted?: string; name?: string };

/** Where the provider sends everybody back; an admin registers it there. */
export const returnAddress = () => `${appBaseUrl()}/api/session/return`;

/** Seconds a provider has for one answer. */
const PATIENCE = 10;

/** A provider that could not be found, or that calls itself something else. */
export class NoProvider extends Error {}

async function found(issuer: string, clientId: string, secret?: string): Promise<oidc.Configuration> {
  const server = new URL(issuer);
  const options: oidc.DiscoveryRequestOptions = {
    timeout: PATIENCE,
    // Its signature is checked too, not only that it came from the provider's address. Only this machine itself is spoken to without https (convex/lib/providerAddress.ts).
    execute: [oidc.enableNonRepudiationChecks, ...(server.protocol === "http:" ? [oidc.allowInsecureRequests] : [])],
  };
  return await oidc.discovery(server, clientId, undefined, secret ? secretBy(secret) : oidc.None(), options);
}

/** In the form, where the provider says it reads it there; else as Basic, the standard's own default. */
const secretBy = (secret: string): oidc.ClientAuth => {
  const [post, basic] = [oidc.ClientSecretPost(secret), oidc.ClientSecretBasic(secret)];
  return (server, client, body, headers) => {
    (server.token_endpoint_auth_methods_supported?.includes("client_secret_post") ? post : basic)(server, client, body, headers);
  };
};

/** The provider's own settings. An address typed without the "/" that ends its name, or with one too many, is found too. */
async function discover(issuer: string, clientId: string, secret?: string): Promise<oidc.Configuration> {
  try {
    return await found(issuer, clientId, secret);
  } catch {
    try {
      return await found(issuer.endsWith("/") ? issuer.slice(0, -1) : `${issuer}/`, clientId, secret);
    } catch {
      throw new NoProvider();
    }
  }
}

/** What one sign-in is known by, made here and used once. */
export const newFlow = () => ({ state: oidc.randomState(), nonce: oidc.randomNonce(), verifier: oidc.randomPKCECodeVerifier() });
export type Flow = ReturnType<typeof newFlow>;

/** The provider's page to send somebody to. `choose`: ask which account, also of somebody signed in there. */
export async function providerPage({ issuer, clientId }: { issuer: string; clientId: string }, { state, nonce, verifier }: Flow, choose = false): Promise<URL> {
  const config = await discover(issuer, clientId);
  return oidc.buildAuthorizationUrl(config, {
    redirect_uri: returnAddress(),
    scope: "openid email profile",
    state,
    nonce,
    code_challenge: await oidc.calculatePKCECodeChallenge(verifier),
    code_challenge_method: "S256",
    ...(choose ? { prompt: "select_account" } : {}),
  });
}

const text = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim() : undefined);
const yes = (value: unknown) => value === true || value === "true" || value === 1 || value === "1";

/** Who came back with these parameters, once the provider's signed answer is checked. */
export async function whoCameBack(provider: Provider, flow: Flow, params: URLSearchParams): Promise<Person> {
  const config = await discover(provider.issuer, provider.clientId, provider.secret);
  const tokens = await oidc.authorizationCodeGrant(config, new URL(`${returnAddress()}?${params}`), {
    expectedState: flow.state,
    expectedNonce: flow.nonce,
    pkceCodeVerifier: flow.verifier,
    idTokenExpected: true,
  });
  const signed = tokens.claims()!;
  const microsoft = provider.kind === "microsoft";
  let claims: Record<string, unknown> = signed;
  // Okta and others leave the email out of the signed answer, and give it when asked.
  if (!microsoft && !text(claims.email) && config.serverMetadata().userinfo_endpoint) {
    claims = { ...(await oidc.fetchUserInfo(config, tokens.access_token, signed.sub)), ...claims };
  }
  // Microsoft's email is whatever somebody's own admin wrote there, unless it says that the domain is theirs.
  const vouched = yes(microsoft ? claims.xms_edov : claims.email_verified);
  return {
    issuer: config.serverMetadata().issuer,
    // Microsoft's `sub` is another one for each client ID; `oid` stays the same person.
    subject: (microsoft && text(claims.oid)) || signed.sub,
    email: vouched ? text(claims.email) : undefined,
    hosted: text(signed.hd),
    name: text(claims.name) ?? text([claims.given_name, claims.family_name].filter(Boolean).join(" ")),
  };
}

/** Why a test did not pass, for the admin who fills in the form. */
export function whyNot(error: unknown): string {
  if (error instanceof NoProvider) return "No sign-in provider was found at that address.";
  if (error instanceof oidc.AuthorizationResponseError) return error.error === "access_denied" ? "The sign-in was stopped before it was done." : `The provider refused: ${error.error}.`;
  if (error instanceof oidc.ResponseBodyError) return error.error === "invalid_client" ? "The client ID and secret do not match." : `The provider refused: ${error.error}.`;
  if (error instanceof oidc.WWWAuthenticateChallengeError) return "The client ID and secret do not match.";
  return "The provider's answer could not be checked.";
}

// Each sign-in on its way has a cookie of its own, so that only the browser it began in can end it.
const cookieOf = (state: string) => `mates_flow_${createHash("sha256").update(state).digest("hex").slice(0, 16)}`;
const cookie = (req: NextRequest, maxAge: number) => ({
  httpOnly: true,
  sameSite: "lax" as const,
  secure: (process.env.NEXT_PUBLIC_BASE_APP_URL ?? req.url).startsWith("https:"),
  path: "/api/session",
  maxAge,
});
export const beganHere = (req: NextRequest, state: string) => req.cookies.has(cookieOf(state));
export const keepFlow = (response: NextResponse, req: NextRequest, state: string) => response.cookies.set(cookieOf(state), "1", cookie(req, 600));
export const dropFlow = (response: NextResponse, req: NextRequest, state: string) => response.cookies.set(cookieOf(state), "", cookie(req, 0));

/** A page of this server, by its public address: behind a proxy the request names another. */
export const pageHere = (path: string) => new URL(path, `${appBaseUrl()}/`);
export function refusedPage(code: string, next?: string): URL {
  const page = pageHere("/sign-in");
  page.searchParams.set("refused", code);
  if (next) page.searchParams.set("return_to", next);
  return page;
}
