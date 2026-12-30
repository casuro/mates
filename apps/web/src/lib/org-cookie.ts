import type { NextRequest } from "next/server";

export const ORG_COOKIE_KEY = "convex_org_id";

// Where a client with no cookie jar names its selected account: the iPhone
// app sends it with every request.
export const ACCOUNT_HEADER = "x-casuro-account";

// The account a request was made in: the browser's cookie, or the header
// when there is no cookie. Either is only a claim - whatever reads it must
// check the caller's membership, as the Flue proxy's access queries do.
export function selectedAccountOf(req: NextRequest): string | undefined {
  return req.cookies.get(ORG_COOKIE_KEY)?.value || req.headers.get(ACCOUNT_HEADER)?.trim() || undefined;
}

export function getCurrentOrgIdFromCookie(): string | null {
  if (typeof document === "undefined") return null;
  const match = document.cookie
    .split("; ")
    .find((row) => row.startsWith(`${ORG_COOKIE_KEY}=`));
  return match ? decodeURIComponent(match.split("=")[1]) : null;
}

export function setCurrentOrgIdCookie(orgId: string | null, maxAgeDays = 30) {
  if (typeof document === "undefined") return;
  if (!orgId) {
    document.cookie = `${ORG_COOKIE_KEY}=; Max-Age=0; Path=/`;
  } else {
    const maxAge = maxAgeDays * 24 * 60 * 60;
    document.cookie = `${ORG_COOKIE_KEY}=${encodeURIComponent(orgId)}; Max-Age=${maxAge}; Path=/`;
  }

  // Dispatch custom event to notify components of organization change
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent("organizationChanged", { detail: { orgId } }));
  }
}
