// Where an app's requests go, asked of the platform and remembered for 30 s
// per slug and space, so a page with forty assets costs one lookup and a pause takes
// effect within half a minute.

import { PREVIEW_SUFFIX } from "./host.ts";
import type { AppStatus, Env, Route, Space, Visibility } from "./types.ts";
import { parseWebhooks } from "./webhooks.ts";

// E2B refuses a sandbox that takes no public traffic unless this header
// carries the sandbox's token. Only the gateway may send it.
export const TRAFFIC_TOKEN_HEADER = "e2b-traffic-access-token";

export const ROUTE_TTL_MS = 30_000;

// `missing` is the platform's 404 (no such app). `error` is anything else
// and is never cached, so a platform outage heals on the next request.
export type RouteResult = { kind: "found"; route: Route } | { kind: "missing" } | { kind: "error"; status: number };

export interface RouteCache {
  get(slug: string): Promise<RouteResult | undefined>;
  put(slug: string, result: RouteResult): Promise<void>;
  // Forget an entry that turned out stale: its machine was gone.
  delete(slug: string): Promise<void>;
}

const STATUSES: readonly AppStatus[] = ["draft", "live", "paused", "deleted"];
const VISIBILITIES: readonly Visibility[] = ["private", "public"];

// A route for the space that was asked for, or null. A preview answer must
// say it is the preview's; an answer without `space` is the live one, as the
// platform gave before preview went through the gateway.
export function parseRoute(value: unknown, space: Space = "live"): Route | null {
  if (!value || typeof value !== "object") return null;
  const r = value as Record<string, unknown>;
  if (typeof r.appId !== "string" || !r.appId) return null;
  const answered = r.space === undefined || r.space === null ? "live" : r.space;
  if (answered !== space) return null;
  if (!STATUSES.includes(r.status as AppStatus)) return null;
  if (!VISIBILITIES.includes(r.visibility as Visibility)) return null;
  // origin and gatewaySecret matter only for a live app; a paused or draft
  // app may not have a machine yet.
  if (r.origin !== undefined && r.origin !== null && typeof r.origin !== "string") return null;
  if (r.gatewaySecret !== undefined && r.gatewaySecret !== null && typeof r.gatewaySecret !== "string") return null;
  const trafficHeaders = trafficHeadersFrom(r);
  if (trafficHeaders === undefined) return null;
  return {
    appId: r.appId,
    space,
    name: typeof r.name === "string" && r.name.trim() ? r.name : "",
    status: r.status as AppStatus,
    // A preview is only ever for the app's managers, whatever the answer says.
    visibility: space === "preview" ? "private" : (r.visibility as Visibility),
    takenDown: space === "live" && r.takenDown === true,
    origin: typeof r.origin === "string" ? r.origin : "",
    gatewaySecret: typeof r.gatewaySecret === "string" ? r.gatewaySecret : "",
    trafficHeaders: space === "preview" ? trafficHeaders : null,
    releaseNumber: typeof r.releaseNumber === "number" ? r.releaseNumber : null,
    jobPaths: Array.isArray(r.jobPaths)
      ? r.jobPaths.filter((p): p is string => typeof p === "string" && p.startsWith("/")).slice(0, MAX_JOB_PATHS)
      : [],
    webhooks: parseWebhooks(r.webhooks),
  };
}

// The headers for a preview's address, null for none, undefined when the
// answer makes no sense. A platform from before there was a choice of
// sandbox provider sends E2B's token alone.
function trafficHeadersFrom(r: Record<string, unknown>): Record<string, string> | null | undefined {
  const { trafficHeaders: headers, trafficToken: token } = r;
  if (headers !== undefined && headers !== null) {
    if (typeof headers !== "object" || Array.isArray(headers)) return undefined;
    return Object.values(headers).every((value) => typeof value === "string") ? (headers as Record<string, string>) : undefined;
  }
  if (token === undefined || token === null || token === "") return null;
  return typeof token === "string" ? { [TRAFFIC_TOKEN_HEADER]: token } : undefined;
}

// The platform declares at most ten an app; a few more are kept in case it allows more.
const MAX_JOB_PATHS = 20;

export async function fetchRoute(slug: string, env: Env, space: Space = "live"): Promise<RouteResult> {
  const query = `slug=${encodeURIComponent(slug)}${space === "preview" ? "&space=preview" : ""}`;
  const url = `${env.CASURO_PLATFORM_URL.replace(/\/+$/, "")}/api/micro-apps/route?${query}`;
  let response: Response;
  try {
    response = await fetch(url, {
      headers: { authorization: `Bearer ${env.MICRO_APPS_GATEWAY_SECRET}`, accept: "application/json" },
    });
  } catch {
    return { kind: "error", status: 0 };
  }
  if (response.status === 404) return { kind: "missing" };
  if (!response.ok) return { kind: "error", status: response.status };
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    return { kind: "error", status: response.status };
  }
  const route = parseRoute(body, space);
  return route ? { kind: "found", route } : { kind: "error", status: response.status };
}

// The cache key for a slug's space. Slugs never contain `--`, so the
// preview's key can never be another app's live key.
export function routeCacheKey(slug: string, space: Space): string {
  return space === "preview" ? `${slug}${PREVIEW_SUFFIX}` : slug;
}

export async function lookupRoute(
  slug: string,
  env: Env,
  cache: RouteCache | null,
  defer?: (promise: Promise<unknown>) => void,
  space: Space = "live",
): Promise<RouteResult> {
  const key = routeCacheKey(slug, space);
  if (cache) {
    const hit = await cache.get(key).catch(() => undefined);
    // An entry written before routes named their space is not trusted.
    if (hit && (hit.kind !== "found" || hit.route.space === space)) return hit;
  }
  const result = await fetchRoute(slug, env, space);
  if (cache && result.kind !== "error") {
    const put = cache.put(key, result).catch(() => undefined);
    if (defer) defer(put);
    else await put;
  }
  return result;
}

// The Cache API, keyed by a synthetic URL that holds the route's key (the
// slug, or `<slug>--preview`). Each entry carries the space's gatewaySecret,
// so it is only ever read back for the key it was written under; the Cache API is not reachable from outside this Worker.
export function cacheApiRouteCache(cache: Cache, ttlMs = ROUTE_TTL_MS): RouteCache {
  const key = (slug: string) => new Request(`https://route-cache.casuro.internal/route/${encodeURIComponent(slug)}`);
  return {
    async get(slug) {
      const response = await cache.match(key(slug));
      if (!response) return undefined;
      const stored = (await response.json()) as { slug?: string; result?: RouteResult };
      return stored.slug === slug ? stored.result : undefined;
    },
    async put(slug, result) {
      const response = new Response(JSON.stringify({ slug, result }), {
        headers: { "content-type": "application/json", "cache-control": `max-age=${Math.floor(ttlMs / 1000)}` },
      });
      await cache.put(key(slug), response);
    },
    async delete(slug) {
      await cache.delete(key(slug));
    },
  };
}

// For runtimes without the Cache API (tests) and as a per-isolate stand-in.
export function memoryRouteCache(ttlMs = ROUTE_TTL_MS, now: () => number = Date.now): RouteCache {
  const entries = new Map<string, { result: RouteResult; expires: number }>();
  return {
    async get(slug) {
      const entry = entries.get(slug);
      if (!entry) return undefined;
      if (entry.expires <= now()) {
        entries.delete(slug);
        return undefined;
      }
      return entry.result;
    },
    async put(slug, result) {
      entries.set(slug, { result, expires: now() + ttlMs });
    },
    async delete(slug) {
      entries.delete(slug);
    },
  };
}

export function defaultRouteCache(): RouteCache {
  const store = (globalThis as { caches?: { default?: Cache } }).caches?.default;
  return store ? cacheApiRouteCache(store) : memoryRouteCache();
}
