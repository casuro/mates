// Shapes shared by the gateway's modules. The platform (apps/web/convex/microApps)
// and the starter app read the same ones, so change them together.

export interface Env {
  // The apps domain, without a leading dot: an app lives at <slug>.<APPS_DOMAIN>.
  APPS_DOMAIN: string;
  // Casuro's web app, where a visitor signs in (https://casuro.ai).
  CASURO_WEB_URL: string;
  // The Convex site URL that serves /api/micro-apps/*.
  CASURO_PLATFORM_URL: string;
  // Secret: the bearer the platform expects from the gateway.
  MICRO_APPS_GATEWAY_SECRET: string;
  // Secret: signs the gateway's session cookie. Never leaves the gateway.
  MICRO_APPS_COOKIE_SECRET: string;
  // Cloudflare Turnstile, the check that an anonymous change on a public app
  // comes from a person. Without both, public apps take anonymous changes
  // unchecked (local development only).
  TURNSTILE_SITE_KEY?: string;
  TURNSTILE_SECRET?: string;
  // Workers rate limiting bindings (wrangler.jsonc "ratelimits"), per app
  // and visitor address, for anonymous visitors of public apps.
  ANON_REQUESTS?: RateLimiter;
  ANON_CHANGES?: RateLimiter;
  // Calls to an app's declared webhook routes, per app and space, whoever
  // sends them (src/webhooks.ts).
  WEBHOOKS?: RateLimiter;
}

export interface RateLimiter {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

export type Role = "admin" | "member";

export type Visitor = {
  id: string;
  email: string;
  name: string | null;
  role: Role;
};

export type AppStatus = "draft" | "live" | "paused" | "deleted";
// `live` is the launched app's machine; `preview` the builder's sandbox,
// open only to the app's managers.
export type Space = "live" | "preview";
export type Visibility = "private" | "public";

// The platform's answer to GET /api/micro-apps/route?slug=[&space=preview].
export type Route = {
  appId: string;
  space: Space;
  // The app's name, for Casuro's own pages; the slug when the platform
  // did not send one.
  name: string;
  status: AppStatus;
  visibility: Visibility;
  // Taken down by Casuro: every visitor gets a page saying so.
  takenDown: boolean;
  origin: string;
  gatewaySecret: string;
  // The headers a preview sandbox's address asks for, which takes no public
  // traffic without them; null for a live machine.
  trafficHeaders: Record<string, string> | null;
  releaseNumber: number | null;
  // The app's job routes (src/jobs.ts): only Casuro's clock may call them.
  jobPaths: string[];
  // The exact paths an outside service may POST to with no sign-in (the
  // app's casuro.json "webhooks"; see src/webhooks.ts).
  webhooks: string[];
};

export function isVisitor(value: unknown): value is Visitor {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.id === "string" &&
    v.id.length > 0 &&
    typeof v.email === "string" &&
    (v.name === null || typeof v.name === "string") &&
    (v.role === "admin" || v.role === "member")
  );
}
