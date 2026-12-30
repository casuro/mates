// An app's address is <slug>.<APPS_DOMAIN>, so a slug is a DNS label we
// can also use as a Fly app and Neon project name: lower-case letters,
// digits and hyphens, starting with a letter, 3 to 40 characters. A few
// names are kept back for our own hosts, and "--" never appears: the
// builder's preview of an app lives at <slug>--preview.<APPS_DOMAIN>, so a
// slug with "--" in it could be another app's preview host.

const SLUG = /^[a-z][a-z0-9-]{1,38}[a-z0-9]$/;
const MAX = 40;

export const RESERVED_SLUGS: ReadonlySet<string> = new Set([
  "www", "api", "app", "apps", "admin", "casuro", "mail", "static", "assets", "cdn", "status", "docs", "help",
]);

export function validSlug(s: string): boolean {
  return SLUG.test(s) && !s.includes("--") && !RESERVED_SLUGS.has(s);
}

/**
 * A valid slug made from an app's name. Not necessarily unused: the caller
 * adds a suffix when it is taken (withSuffix).
 */
export function slugFromName(name: string): string {
  let slug = name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (!/^[a-z]/.test(slug)) slug = `app-${slug}`.replace(/-+$/, "");
  slug = trim(slug.replace(/-{2,}/g, "-"), MAX);
  if (slug.length < 3) slug = `${slug}-app`;
  if (RESERVED_SLUGS.has(slug)) slug = `${slug}-app`;
  return slug;
}

/** `base` with "-<n>" on the end, shortened so the result still fits. */
export function withSuffix(base: string, n: number): string {
  const suffix = `-${n}`;
  return `${trim(base, MAX - suffix.length)}${suffix}`;
}

function trim(s: string, max: number): string {
  return s.slice(0, max).replace(/-+$/, "");
}
