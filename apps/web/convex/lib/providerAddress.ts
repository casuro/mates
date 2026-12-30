import type { Infer } from "convex/values";
import type { providerKind } from "../editionTables";

type Kind = Infer<typeof providerKind>;

const TENANT = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
/** This machine itself: the only place where a provider without https is spoken to. */
const HERE = /^(localhost|127\.0\.0\.1|\[::1\])$/;

/**
 * The issuer of what an admin typed: a Microsoft tenant, an Okta domain, or an
 * address, also when the address of its settings file was copied. Or what is
 * wrong with it, as the screen shows it.
 */
export function issuerOf(kind: Kind, where: string): { issuer: string } | { why: string } {
  const typed = where.trim();
  if (kind === "google") return { issuer: "https://accounts.google.com" };
  if (kind === "microsoft") return TENANT.test(typed) ? { issuer: `https://login.microsoftonline.com/${typed.toLowerCase()}/v2.0` } : { why: "A tenant ID looks like 00000000-0000-0000-0000-000000000000." };
  const wrong = { why: kind === "okta" ? "Enter your Okta domain, like acme.okta.com." : "Enter an address that begins with https://." };
  let url: URL;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(typed) ? typed : `https://${typed}`);
  } catch {
    return wrong;
  }
  if (url.username || url.password || url.search || url.hash) return wrong;
  if (url.protocol !== "https:" && !(url.protocol === "http:" && HERE.test(url.hostname))) return wrong;
  const issuer = url.href.replace(/\/\.well-known\/openid-configuration\/?$/, "");
  // A last "/" is part of some issuers' names (Auth0), and never of Okta's.
  return { issuer: kind === "okta" || url.pathname === "/" ? issuer.replace(/\/$/, "") : issuer };
}

/** The domain of "Everyone with an email at", or null when it is none. */
export function domainOf(typed: string): string | null {
  const domain = typed.trim().toLowerCase().replace(/^@/, "");
  return domain.length <= 200 && /^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z][a-z0-9-]*[a-z0-9]$/.test(domain) ? domain : null;
}
