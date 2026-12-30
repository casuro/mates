// The gateway's session cookie and the return URL checks around sign-in.
//
// Value: `${base64url(json {appId, space, visitor, exp})}.${hex hmac}`, the
// HMAC (SHA-256, key MICRO_APPS_COOKIE_SECRET) taken over the base64url
// part. `exp` is a ms epoch, like every other time here. The
// cookie names its app and space, so a cookie copied from one app's host to
// another, or from an app's live host to its preview, is refused even
// though all are signed with the same key.
//
// Both cookies are `__Host-`: the browser keeps them to the exact host that
// set them, with no Domain, so `<slug>.<APPS_DOMAIN>` and
// `<slug>--preview.<APPS_DOMAIN>` each hold their own and neither can
// overwrite the other's, nor can another app's host set them.

import { base64urlDecodeText, base64urlEncode, base64urlEncodeText, hmacHex, hmacHexVerify } from "./encoding.ts";
import { appHost } from "./host.ts";
import { isVisitor, type Space, type Visitor } from "./types.ts";

export const COOKIE_NAME = "__Host-casuro_session";
export const STATE_COOKIE_NAME = "__Host-casuro_state";
export const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
export const STATE_TTL_MS = 10 * 60 * 1000;

export type Session = { appId: string; space: Space; visitor: Visitor; exp: number };

export async function signSession(session: Session, secret: string): Promise<string> {
  const { id, email, name, role } = session.visitor;
  const payload = base64urlEncodeText(
    JSON.stringify({ appId: session.appId, space: session.space, visitor: { id, email, name, role }, exp: session.exp }),
  );
  return `${payload}.${await hmacHex(secret, payload)}`;
}

// The visitor a cookie names, or null when it is malformed, forged,
// expired, or for another app or space. A cookie from before spaces were
// named counts as none, so its holder signs in again.
export async function readSession(
  value: string | null | undefined,
  input: { appId: string; space: Space; secret: string; now: number },
): Promise<Visitor | null> {
  if (!value || !input.secret) return null;
  const dot = value.lastIndexOf(".");
  if (dot <= 0) return null;
  const payload = value.slice(0, dot);
  const mac = value.slice(dot + 1);
  if (!(await hmacHexVerify(input.secret, payload, mac))) return null;
  const json = base64urlDecodeText(payload);
  if (json === null) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const session = parsed as Record<string, unknown>;
  if (session.appId !== input.appId) return null;
  if (session.space !== input.space) return null;
  if (typeof session.exp !== "number" || session.exp <= input.now) return null;
  if (!isVisitor(session.visitor)) return null;
  const { id, email, name, role } = session.visitor;
  return { id, email, name, role };
}

function splitCookies(header: string): string[] {
  return header.split(";").map((part) => part.trim()).filter(Boolean);
}

function cookieName(part: string): string {
  const eq = part.indexOf("=");
  return (eq === -1 ? part : part.slice(0, eq)).trim();
}

export function getCookie(header: string | null, name: string): string | null {
  if (!header) return null;
  for (const part of splitCookies(header)) {
    const eq = part.indexOf("=");
    if (eq !== -1 && part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim();
  }
  return null;
}

// The Cookie header without `name`, so the app keeps its own cookies but
// never sees the gateway's. Null when nothing is left.
export function removeCookie(header: string | null, name: string): string | null {
  if (!header) return null;
  const kept = splitCookies(header).filter((part) => cookieName(part) !== name);
  return kept.length ? kept.join("; ") : null;
}

// The preview host is framed by the builder page on casuro.ai, which makes
// it third-party there: its cookies must be SameSite=None to be sent at all,
// and Partitioned so the browser keeps them under casuro.ai alone (CHIPS).
// A live app is opened as a site of its own and keeps Lax.
export function cookieAttributes(space: Space): string {
  return space === "preview" ? "Path=/; Secure; HttpOnly; SameSite=None; Partitioned" : "Path=/; Secure; HttpOnly; SameSite=Lax";
}

export function sessionCookie(value: string, space: Space = "live"): string {
  return `${COOKIE_NAME}=${value}; Max-Age=${SESSION_TTL_MS / 1000}; ${cookieAttributes(space)}`;
}

export function clearedSessionCookie(space: Space = "live"): string {
  return `${COOKIE_NAME}=; Max-Age=0; ${cookieAttributes(space)}`;
}

// The sign-in state: 16 random bytes, base64url, so 22 characters.
const STATE = /^[A-Za-z0-9_-]{22}$/;

export function validState(value: string | null | undefined): value is string {
  return typeof value === "string" && STATE.test(value);
}

export function newState(): string {
  return base64urlEncode(crypto.getRandomValues(new Uint8Array(16)));
}

export function stateCookie(value: string, space: Space = "live"): string {
  return `${STATE_COOKIE_NAME}=${value}; Max-Age=${STATE_TTL_MS / 1000}; ${cookieAttributes(space)}`;
}

export function clearedStateCookie(space: Space = "live"): string {
  return `${STATE_COOKIE_NAME}=; Max-Age=0; ${cookieAttributes(space)}`;
}

// `return` must be https://<the space's host>/...; anything else (another
// host, the app's other space, a lookalike, userinfo, a port, a relative or
// protocol-relative URL) sends the visitor to `/` instead.
export function safeReturnUrl(value: string | null, slug: string, appsDomain: string, space: Space = "live"): string {
  if (!value) return "/";
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return "/";
  }
  if (url.protocol !== "https:") return "/";
  if (url.username || url.password || url.port) return "/";
  if (url.hostname !== appHost(slug, appsDomain, space)) return "/";
  return url.href;
}
