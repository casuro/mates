// Which app, and which of its spaces, a request is for, read from its host
// and nothing else.

import type { Space } from "./types.ts";

const SLUG = /^[a-z][a-z0-9-]{1,38}[a-z0-9]$/;

// The preview space's host is `<slug>--preview.<APPS_DOMAIN>`. Slugs may not
// contain `--`, so no slug's live host can be mistaken for another's preview.
export const PREVIEW_SUFFIX = "--preview";

// Names an app may never take, so a slug can never shadow one of ours.
export const RESERVED_SLUGS: ReadonlySet<string> = new Set([
  "www", "api", "app", "apps", "admin", "casuro", "mail", "static", "assets", "cdn", "status", "docs", "help",
]);

export function validSlug(slug: string): boolean {
  return SLUG.test(slug) && !slug.includes("--") && !RESERVED_SLUGS.has(slug);
}

export type AppTarget = { slug: string; space: Space };

function normalizeDomain(appsDomain: string): string {
  return appsDomain.trim().toLowerCase().replace(/^\./, "").replace(/\.$/, "");
}

// "<slug>.<appsDomain>" is the live space and "<slug>--preview.<appsDomain>"
// the preview; anything else, including the bare apps domain, a deeper
// subdomain or another domain, gives null. A port is ignored so the same
// parse works under `wrangler dev`.
export function targetFromHost(host: string | null | undefined, appsDomain: string): AppTarget | null {
  if (!host || !appsDomain) return null;
  const hostname = host.trim().toLowerCase().replace(/:\d+$/, "").replace(/\.$/, "");
  const suffix = `.${normalizeDomain(appsDomain)}`;
  if (!hostname.endsWith(suffix)) return null;
  const label = hostname.slice(0, -suffix.length);
  if (label.includes(".")) return null;
  if (label.endsWith(PREVIEW_SUFFIX)) {
    const slug = label.slice(0, -PREVIEW_SUFFIX.length);
    return validSlug(slug) ? { slug, space: "preview" } : null;
  }
  return validSlug(label) ? { slug: label, space: "live" } : null;
}

// The live slug only; a preview host gives null.
export function slugFromHost(host: string | null | undefined, appsDomain: string): string | null {
  const target = targetFromHost(host, appsDomain);
  return target && target.space === "live" ? target.slug : null;
}

export function appHost(slug: string, appsDomain: string, space: Space = "live"): string {
  return `${slug}${space === "preview" ? PREVIEW_SUFFIX : ""}.${normalizeDomain(appsDomain)}`;
}
