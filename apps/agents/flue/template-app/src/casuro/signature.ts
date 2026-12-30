import { createHmac, timingSafeEqual } from "node:crypto";

// The gateway's header to the app, and who the visitor is. Everything here is
// pure (the clock and the environment are passed in) so it can be tested, and
// so proxy.ts and getVisitor() decide the same way.

export type Visitor = {
  id: string;
  email: string;
  name: string | null;
  role: "admin" | "member";
};

export const VISITOR_HEADER = "x-casuro-visitor";
export const TIMESTAMP_HEADER = "x-casuro-timestamp";
export const SIGNATURE_HEADER = "x-casuro-signature";
// Set by proxy.ts once the request is verified, with a proof keyed by the
// gateway secret. Any copy a caller sends is deleted first, and getVisitor()
// trusts the header only with a proof that matches, so a request that somehow
// skipped proxy.ts cannot name its own visitor.
export const VERIFIED_VISITOR_HEADER = "x-casuro-verified-visitor";
export const VERIFIED_PROOF_HEADER = "x-casuro-verified-proof";
export const NO_VISITOR = "none";

// The gateway's clock and the app's may differ a little; a signature older or
// newer than this is refused, so a captured request cannot be replayed later.
export const MAX_SKEW_MS = 60_000;

// What the signature covers besides the visitor: the method and the path, so
// a signed GET cannot be replayed as a POST or against another page within
// the minute it is valid. `pathname` is the request URL's path as the WHATWG
// URL parser gives it (`new URL(url).pathname`), without the query.
export type SignedRequest = { method: string; pathname: string };

// The key is the UTF-8 text of CASURO_GATEWAY_SECRET as given, not its
// base64url-decoded bytes, matching apps/web/micro-apps/gateway.
export function signGatewayRequest(
  secret: string,
  appId: string,
  timestamp: string,
  request: SignedRequest,
  visitorHeader: string,
): string {
  const message = `${appId}.${timestamp}.${request.method.toUpperCase()}.${request.pathname}.${visitorHeader}`;
  return createHmac("sha256", secret).update(message).digest("hex");
}

export function encodeVisitor(visitor: Visitor): string {
  return Buffer.from(JSON.stringify(visitor), "utf8").toString("base64url");
}

export function parseVisitor(value: unknown): Visitor | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  if (typeof v.id !== "string" || !v.id) return null;
  if (typeof v.email !== "string") return null;
  if (v.name !== null && typeof v.name !== "string") return null;
  if (v.role !== "admin" && v.role !== "member") return null;
  return { id: v.id, email: v.email, name: v.name, role: v.role };
}

export function decodeVisitor(header: string): Visitor | null {
  try {
    return parseVisitor(JSON.parse(Buffer.from(header, "base64url").toString("utf8")));
  } catch {
    return null;
  }
}

function safeEqualHex(a: string, b: string): boolean {
  if (!/^[0-9a-f]+$/i.test(a) || a.length !== b.length) return false;
  return timingSafeEqual(Buffer.from(a.toLowerCase(), "hex"), Buffer.from(b.toLowerCase(), "hex"));
}

export type Verdict = { ok: true; visitor: Visitor | null } | { ok: false; reason: string };

type HeaderReader = { get(name: string): string | null };

export type GatewayEnv = {
  CASURO_APP_ID?: string;
  CASURO_GATEWAY_SECRET?: string;
  CASURO_SPACE?: string;
  CASURO_DEV_VISITOR?: string;
};

// Decides who a request comes from. A Casuro machine or sandbox always has
// CASURO_GATEWAY_SECRET, and then every request must carry a signature that
// verifies. Only without it, which is local development and never anything
// Casuro runs, does a request without a signature get CASURO_DEV_VISITOR.
export function verifyGatewayHeaders(
  headers: HeaderReader,
  env: GatewayEnv,
  now: number,
  request: SignedRequest,
): Verdict {
  const signature = headers.get(SIGNATURE_HEADER);
  const secret = env.CASURO_GATEWAY_SECRET;
  if (!secret) {
    if (signature) return { ok: false, reason: "app is not configured" };
    return { ok: true, visitor: devVisitor(env.CASURO_DEV_VISITOR) };
  }
  if (!signature) return { ok: false, reason: "missing signature" };
  const appId = env.CASURO_APP_ID;
  if (!appId) return { ok: false, reason: "app is not configured" };

  const timestamp = headers.get(TIMESTAMP_HEADER) ?? "";
  if (!/^\d{1,16}$/.test(timestamp)) return { ok: false, reason: "bad timestamp" };
  if (Math.abs(now - Number(timestamp)) > MAX_SKEW_MS) return { ok: false, reason: "stale timestamp" };

  const visitorHeader = headers.get(VISITOR_HEADER) ?? "";
  const expected = signGatewayRequest(secret, appId, timestamp, request, visitorHeader);
  if (!safeEqualHex(signature, expected)) return { ok: false, reason: "bad signature" };

  if (!visitorHeader) return { ok: true, visitor: null };
  const visitor = decodeVisitor(visitorHeader);
  if (!visitor) return { ok: false, reason: "bad visitor" };
  return { ok: true, visitor };
}

// How far ahead of this machine's clock a request may be before the clock is
// taken to be behind.
const CLOCK_BEHIND_MS = 5_000;

// Whether this machine's clock is behind: the gateway signed the request
// later than it is here. A machine woken from a suspend can keep the time it
// was suspended at for a second or two. Only a request the gateway really
// signed says so; anyone else's timestamp means nothing.
export function clockIsBehind(headers: HeaderReader, env: GatewayEnv, now: number, request: SignedRequest): boolean {
  const timestamp = Number(headers.get(TIMESTAMP_HEADER));
  if (!env.CASURO_GATEWAY_SECRET || !(timestamp > now + CLOCK_BEHIND_MS)) return false;
  return verifyGatewayHeaders(headers, env, timestamp, request).ok;
}

// The header value proxy.ts passes on for a verified visitor (or no one).
export function verifiedValue(visitor: Visitor | null): string {
  return visitor ? encodeVisitor(visitor) : NO_VISITOR;
}

// Ties the verified header to this app's gateway secret and to the gateway's
// timestamp of the request it came from. Only proxy.ts, holding the secret,
// can make one; it never leaves the app's own process.
export function verifiedProof(secret: string, appId: string, timestamp: string, value: string): string {
  return createHmac("sha256", secret).update(`verified.${appId}.${timestamp}.${value}`).digest("hex");
}

// The headers proxy.ts adds to a request it has verified, after deleting every
// x-casuro- header the request came with.
export function verifiedHeaders(env: GatewayEnv, timestamp: string, visitor: Visitor | null): Record<string, string> {
  const value = verifiedValue(visitor);
  const out: Record<string, string> = { [VERIFIED_VISITOR_HEADER]: value };
  if (env.CASURO_GATEWAY_SECRET && env.CASURO_APP_ID) {
    out[TIMESTAMP_HEADER] = timestamp;
    out[VERIFIED_PROOF_HEADER] = verifiedProof(env.CASURO_GATEWAY_SECRET, env.CASURO_APP_ID, timestamp, value);
  }
  return out;
}

// Who the visitor is, as server code (getVisitor) sees it. Pages and actions
// cannot know the request's method and path, so they cannot check the
// gateway's signature themselves; they trust the verified header only when
// its proof matches, which means proxy.ts checked the signature for this
// request. Anything else is no one. Without a gateway secret (local
// development) it is the dev visitor, as in proxy.ts.
export function trustedVisitor(headers: HeaderReader, env: GatewayEnv): Visitor | null {
  const secret = env.CASURO_GATEWAY_SECRET;
  if (!secret) {
    if (headers.get(SIGNATURE_HEADER)) return null;
    return devVisitor(env.CASURO_DEV_VISITOR);
  }
  const appId = env.CASURO_APP_ID;
  const value = headers.get(VERIFIED_VISITOR_HEADER);
  const proof = headers.get(VERIFIED_PROOF_HEADER);
  const timestamp = headers.get(TIMESTAMP_HEADER);
  if (!appId || value === null || !proof || !timestamp) return null;
  if (!safeEqualHex(proof, verifiedProof(secret, appId, timestamp, value))) return null;
  return value === NO_VISITOR ? null : decodeVisitor(value);
}

function devVisitor(json: string | undefined): Visitor | null {
  if (!json) return null;
  try {
    return parseVisitor(JSON.parse(json));
  } catch {
    return null;
  }
}
