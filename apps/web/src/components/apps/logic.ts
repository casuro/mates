import { PRODUCT_NAME } from "@/lib/site";

// Pure rules the Apps pages share, kept apart from React so tests can call
// them directly (tests/micro-apps-pages.test.mjs). The server checks every
// one of these again; here they only stop a form from sending what would be
// refused, and stop the handoff page from sending anyone off the app's host.

/** The apps domain the gateway serves, e.g. "mates-apps.example". Empty when unset. */
export function appsDomain(): string {
  return (process.env.NEXT_PUBLIC_APPS_DOMAIN ?? "").trim().toLowerCase().replace(/^\.+|\.+$/g, "");
}

/** A space of an app: the builder's preview, or the published app. */
export type AppSpace = "live" | "preview";

/**
 * The space the gateway named when it sent the visitor to sign in, or null
 * for anything else. A link without one is from before spaces existed and
 * means the live app.
 */
export function parseSpace(raw: string | null | undefined): AppSpace | null {
  if (raw === null || raw === undefined || raw === "") return "live";
  return raw === "live" || raw === "preview" ? raw : null;
}

/** The app's own host: `<slug>.<domain>`, or `<slug>--preview.<domain>` for its preview. */
export function appHost(slug: string, domain: string, space: AppSpace = "live"): string {
  return space === "preview" ? `${slug}--preview.${domain}` : `${slug}.${domain}`;
}

/** The address an app is opened at, or null while no apps domain is configured. */
export function appAddress(slug: string, domain: string): string | null {
  if (!slug || !domain) return null;
  return `https://${appHost(slug, domain)}`;
}

/**
 * The builder's preview, through the gateway: the sandbox
 * takes no traffic of its own, so the page never frames its address.
 */
export function previewAddress(slug: string, domain: string): string | null {
  if (!slug || !domain) return null;
  return `https://${appHost(slug, domain, "preview")}/`;
}

/**
 * The `return` the gateway sent the visitor here with, if it may be sent
 * back to: https, on exactly the host of the space being signed in to, no
 * credentials, default port. A preview sign-in never returns to the live
 * app or the other way round. Anything else is null, and the caller falls
 * back to the space's root, as the gateway does at its end.
 */
export function safeReturnUrl(
  raw: string | null | undefined,
  slug: string,
  domain: string,
  space: AppSpace = "live",
): string | null {
  if (!raw || !slug || !domain) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "https:") return null;
  if (url.username || url.password) return null;
  if (url.port !== "") return null;
  if (url.hostname.toLowerCase() !== appHost(slug, domain, space).toLowerCase()) return null;
  return url.href;
}

/**
 * Where the handoff page sends the browser: the gateway's callback with the
 * one-time code, plus the page to land on. The callback must itself be on
 * the space's host (it comes from our own server, but a wrong deployment
 * setting should fail here rather than hand a code to another host).
 */
export function handoffRedirect(
  callbackUrl: string,
  returnUrl: string | null,
  slug: string,
  domain: string,
  space: AppSpace = "live",
): string | null {
  if (!slug || !domain) return null;
  let callback: URL;
  try {
    callback = new URL(callbackUrl);
  } catch {
    return null;
  }
  if (callback.protocol !== "https:") return null;
  if (callback.username || callback.password || callback.port !== "") return null;
  if (callback.hostname.toLowerCase() !== appHost(slug, domain, space).toLowerCase()) return null;
  const back = safeReturnUrl(returnUrl, slug, domain, space) ?? `https://${appHost(slug, domain, space)}/`;
  const joiner = callbackUrl.includes("?") ? "&" : "?";
  return `${callbackUrl}${joiner}return=${encodeURIComponent(back)}`;
}

/** Secret names, as microAppSecrets stores them. */
export const SECRET_NAME_PATTERN = /^[A-Z][A-Z0-9_]{0,63}$/;

/** The names the platform sets on every app (and the deploy token it keeps beside them). */
export const PLATFORM_SECRET_NAMES: readonly string[] = [
  "DATABASE_URL",
  "CASURO_APP_ID",
  "CASURO_APP_TOKEN",
  "CASURO_PLATFORM_URL",
  "CASURO_GATEWAY_SECRET",
  "CASURO_SPACE",
  "CASURO_DEV_VISITOR",
  "S3_ENDPOINT",
  "S3_REGION",
  "S3_BUCKET",
  "S3_PREFIX",
  "S3_ACCESS_KEY_ID",
  "S3_SECRET_ACCESS_KEY",
  "S3_SESSION_TOKEN",
  "FLY_DEPLOY_TOKEN",
];

/** What is wrong with a secret's name, in words for the form, or null. */
export function secretNameProblem(name: string): string | null {
  if (!name) return "Give it a name.";
  if (PLATFORM_SECRET_NAMES.includes(name) || name.startsWith("CASURO_")) {
    return `${PRODUCT_NAME} sets this one itself.`;
  }
  if (!/^[A-Z]/.test(name)) return "Start with a capital letter.";
  if (name.length > 64) return "Use at most 64 characters.";
  if (!SECRET_NAME_PATTERN.test(name)) return "Use capital letters, digits and underscores only.";
  return null;
}

/** A name typed in any case, as the secret it would be stored under. */
export function normalizeSecretName(input: string): string {
  return input.trim().toUpperCase().replace(/[\s-]+/g, "_");
}

/** A plausible email address; the server is the judge. */
export function looksLikeEmail(input: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.trim());
}

/** The first seven characters of a commit, as git shows it. */
/**
 * A page's path as the preview's bar shows it: an id-like segment (a UUID,
 * a long token) cut to its first 8 characters, and the query left off, so a
 * deep page reads as /admin/jobs/c761dc08…/pipeline. The full address stays
 * in the bar's tooltip.
 */
export function barPath(path: string): string {
  const [pathname] = path.split(/[?#]/);
  return pathname
    .split("/")
    .map((segment) => (isIdSegment(segment) ? `${segment.slice(0, 8)}…` : segment))
    .join("/");
}

/** A UUID, a hex id or a long token with digits in it; a readable slug ("guest-experience-host") is not. */
function isIdSegment(segment: string): boolean {
  if (/^[0-9a-f-]{12,}$/i.test(segment)) return true;
  return segment.length > 20 && /\d/.test(segment) && !/^[a-z]+(-[a-z]+)+$/i.test(segment);
}

export function shortSha(sha: string | null | undefined): string {
  return sha ? sha.slice(0, 7) : "";
}

/** A thrown Convex error as a sentence for a toast. */
export function errorMessage(error: unknown, fallback: string): string {
  if (error && typeof error === "object" && "data" in error) {
    const data = (error as { data?: unknown }).data;
    if (typeof data === "string" && data) return data;
    if (data && typeof data === "object" && typeof (data as { message?: unknown }).message === "string") {
      return (data as { message: string }).message;
    }
  }
  if (error instanceof Error && error.message) {
    const cleaned = error.message
      .replace(/^\[CONVEX [^\]]*\]\s*/, "")
      .replace(/^\[Request ID: [^\]]*\]\s*/, "")
      .replace(/^.*?(Uncaught )?(Convex)?Error:\s*/, "")
      .split("\n")[0]
      .trim();
    return cleaned || fallback;
  }
  return fallback;
}

/**
 * A name for an app from what it was described as, for the person to keep
 * or change before it is created (the name becomes the app's address, which
 * does not change later). The description's first few words, without its
 * opening ("An app to", "I need a", "Build me"), with a capital.
 */
export function suggestAppName(prompt: string): string {
  const words = prompt
    .replace(/\s+/g, " ")
    .trim()
    .split(/[.!?\n]/)[0]
    .replace(/^(please\s+)?((i|we)\s+(need|want|would like)|build|make|create|give)(\s+(me|us))?\s+/i, "")
    .replace(/^(an?|the)\s+/i, "")
    .replace(/^(app|tool|site|website|page|tracker for|system)\s+(for|to|that|where|which)\s+/i, "")
    .replace(/[^\p{L}\p{N}\s'&-]/gu, "")
    .trim()
    .split(" ")
    .filter(Boolean)
    .slice(0, 5);
  // Not ending on a word that leads nowhere ("Track lunch orders for the").
  while (words.length > 1 && /^(a|an|the|for|to|of|and|with|in|on|by|our|my|that|where)$/i.test(words[words.length - 1])) {
    words.pop();
  }
  const name = words.join(" ").slice(0, 60).trim();
  return name ? name.charAt(0).toUpperCase() + name.slice(1) : "";
}

export interface BuilderSession {
  headCommit?: string | null;
}

/** Whether there is something to publish: the builder has saved a version. */
export function canPublish(session: BuilderSession | null | undefined): boolean {
  return Boolean(session?.headCommit);
}

/** The preview frame's name while the builder is at work, read by the gateway's script (micro-apps/gateway/src/preview.ts). */
export const BUILDING_FRAME = "casuro-building";

/**
 * What the builder page's window shows: the app being built, or its
 * preview and how that is coming up. Before the first saved version the
 * preview shows only while the app's own first page works
 * (microAppSessions.firstPageAt), and anything else is the building.
 */
export function previewStage(
  session: (BuilderSession & { firstPageAt?: number | null }) | null | undefined,
  wake: "waking" | "ready" | "failed",
): "building" | "waking" | "ready" | "failed" {
  if (session?.headCommit) return wake;
  return session?.firstPageAt && wake === "ready" ? "ready" : "building";
}

/**
 * Whether publishing now would change a published app's data model, which
 * its owner confirms first (microApps.releases.release, acceptDataModel):
 * the live version recorded one and the builder's differs from it.
 */
export function dataModelChanges(liveDataModel: string | null | undefined, current: string | null | undefined): boolean {
  if (!liveDataModel || current == null) return false;
  return liveDataModel.trim() !== current.trim();
}

export type ReleaseStatus = "building" | "migrating" | "starting" | "live" | "failed" | "superseded";

export const RELEASE_STATUS_LABELS: Record<ReleaseStatus, string> = {
  building: "Building",
  migrating: "Migrating",
  starting: "Starting",
  live: "Live",
  failed: "Failed",
  superseded: "Replaced",
};

/** Whether a release is still on its way. */
export function releaseInProgress(status: ReleaseStatus): boolean {
  return status === "building" || status === "migrating" || status === "starting";
}

/** The apps last worked on, newest first: what the Apps page shows under its message box. */
export function recentApps<T extends { updatedAt: number }>(apps: T[], count: number): T[] {
  return [...apps].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, count);
}
