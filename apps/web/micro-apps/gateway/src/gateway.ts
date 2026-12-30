// The request handler: find the app and space from the host, decide who the
// visitor is, and either answer here or pass the request to the space's
// origin with the signed header. See README.md for the flow and the
// contracts for the shapes.

import {
  COOKIE_NAME,
  SESSION_TTL_MS,
  STATE_COOKIE_NAME,
  clearedSessionCookie,
  clearedStateCookie,
  getCookie,
  newState,
  readSession,
  removeCookie,
  safeReturnUrl,
  sessionCookie,
  signSession,
  stateCookie,
  validState,
} from "./cookie.ts";
import { appHost, targetFromHost } from "./host.ts";
import {
  aboutPage,
  crossSiteWritePage,
  notFoundPage,
  humanCheckPage,
  pausedPage,
  previewAsleepPage,
  reportPage,
  reportSentPage,
  takenDownPage,
  tooManyRequestsPage,
  signInFailedPage,
  signedOutPage,
  unavailablePage,
} from "./pages.ts";
import {
  HUMAN_COOKIE_NAME,
  HUMAN_PATH,
  decoratePublicPage,
  humanCheckOn,
  humanCookie,
  isHuman,
  verifyTurnstile,
  withinLimit,
} from "./public.ts";
import { decoratePreviewPage } from "./preview.ts";
import { isJobPath, jobHeaders, jobRefused, stripJobHeaders, verifyClock, type Job } from "./jobs.ts";
import { defaultRouteCache, lookupRoute, routeCacheKey, TRAFFIC_TOKEN_HEADER, type RouteCache } from "./routing.ts";
import { gatewayHeaders, stripCasuroHeaders } from "./signature.ts";
import { isWebhookCall, webhookWithinLimit } from "./webhooks.ts";
import { isVisitor, type Env, type Route, type Space, type Visitor } from "./types.ts";

export const CALLBACK_PATH = "/_casuro/callback";
export const SIGNOUT_PATH = "/_casuro/signout";
export const ABOUT_PATH = "/_casuro/about";
export const HEALTH_PATH = "/_casuro/health";
export const REPORT_PATH = "/_casuro/report";
export const SIGNIN_PATH = "/_casuro/sign-in";

type Context = { waitUntil(promise: Promise<unknown>): void };

export type GatewayOptions = {
  // null turns caching off; undefined uses the Cache API when present.
  routeCache?: RouteCache | null;
  now?: () => number;
};

function redirect(location: string, cookies: string[] = []): Response {
  const headers = new Headers({ location, "cache-control": "no-store" });
  for (const cookie of cookies) headers.append("set-cookie", cookie);
  return new Response(null, { status: 302, headers });
}

export function openUrl(env: Env, slug: string, space: Space, returnUrl: string, state: string): string {
  const query = new URLSearchParams({ return: returnUrl, space, state });
  return `${env.CASURO_WEB_URL.replace(/\/+$/, "")}/apps/open/${slug}?${query.toString()}`;
}

const isWebSocket = (request: Request) => (request.headers.get("upgrade") ?? "").trim().toLowerCase() === "websocket";

const WRITE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

// Every app shares one site until the apps domain is on the Public Suffix
// List, so SameSite does not stop one app's page from posting to another
// app with its visitor's cookie. A write is taken only from the app's own
// pages: by Sec-Fetch-Site when the browser sends it, else by Origin. A
// request with neither is not a browser's cross-site request.
export function isCrossSiteWrite(request: Request, ownOrigin: string): boolean {
  if (isWebSocket(request)) {
    // A GET, which no CORS covers: another app's page could open one as this
    // visitor and read it. A browser always says from which page.
    const from = request.headers.get("origin");
    return from !== null && from.trim().toLowerCase() !== ownOrigin.toLowerCase();
  }
  if (!WRITE_METHODS.has(request.method.toUpperCase())) return false;
  const site = request.headers.get("sec-fetch-site");
  if (site !== null) return site.trim().toLowerCase() !== "same-origin";
  const origin = request.headers.get("origin");
  if (origin !== null) return origin.trim().toLowerCase() !== ownOrigin.toLowerCase();
  return false;
}

// Sends the visitor to casuro.ai to sign in, binding the attempt to this
// browser with the state cookie. A state already held is reused, so two
// tabs signing in at once do not undo each other.
function signIn(request: Request, env: Env, slug: string, space: Space, returnUrl: string): Response {
  const held = getCookie(request.headers.get("cookie"), STATE_COOKIE_NAME);
  const state = validState(held) ? held : newState();
  return redirect(openUrl(env, slug, space, returnUrl, state), [stateCookie(state, space)]);
}

async function redeemHandoff(
  env: Env,
  input: { slug: string; space: Space; code: string; state: string },
): Promise<Visitor | null> {
  let response: Response;
  try {
    response = await fetch(`${env.CASURO_PLATFORM_URL.replace(/\/+$/, "")}/api/micro-apps/handoff.redeem`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${env.MICRO_APPS_GATEWAY_SECRET}`,
        "content-type": "application/json",
        accept: "application/json",
      },
      body: JSON.stringify({ slug: input.slug, space: input.space, code: input.code, state: input.state }),
    });
  } catch {
    return null;
  }
  if (!response.ok) return null;
  try {
    const body = (await response.json()) as { visitor?: unknown };
    return isVisitor(body.visitor) ? body.visitor : null;
  } catch {
    return null;
  }
}

async function callback(request: Request, env: Env, slug: string, route: Route, now: number): Promise<Response> {
  const space = route.space;
  const url = new URL(request.url);
  const returnUrl = safeReturnUrl(url.searchParams.get("return"), slug, env.APPS_DOMAIN, space);
  // Retrying goes through the app's host, so the gateway sets a fresh state.
  const retry = returnUrl === "/" ? `https://${appHost(slug, env.APPS_DOMAIN, space)}/` : returnUrl;
  // The state is used once, whatever the outcome.
  const clearState = clearedStateCookie(space);
  const code = url.searchParams.get("code");
  const state = getCookie(request.headers.get("cookie"), STATE_COOKIE_NAME);
  // Without this browser's state the code may have been started by someone
  // else; the platform is not asked.
  if (!code || !validState(state)) return signInFailedPage(retry, { "set-cookie": clearState });
  const visitor = await redeemHandoff(env, { slug, space, code, state });
  if (!visitor) return signInFailedPage(retry, { "set-cookie": clearState });
  const value = await signSession(
    { appId: route.appId, space, visitor, exp: now + SESSION_TTL_MS },
    env.MICRO_APPS_COOKIE_SECRET,
  );
  return redirect(returnUrl, [sessionCookie(value, space), clearState]);
}

const cookieNames = (header: string) => header.split(";").map((part) => (part.split("=")[0] ?? "").trim());

const GATEWAY_COOKIES = new Set([COOKIE_NAME.toLowerCase(), STATE_COOKIE_NAME.toLowerCase()]);

// Cookies an app sets stay on its own host: a Domain attribute would let
// one app plant cookies on every other app under the apps domain. The
// gateway's own cookie names are never the app's to set or clear. On the
// preview host, framed by casuro.ai, the app's cookies get the same
// third-party attributes as the gateway's, or the browser would drop them.
function rewriteSetCookie(value: string, space: Space, pass: string | null): string | null {
  const parts = value.split(";");
  const name = (parts[0] ?? "").split("=")[0]?.trim() ?? "";
  if (GATEWAY_COOKIES.has(name.toLowerCase())) return null;
  // What opens the sandbox's address is never a visitor's to hold.
  if (pass && cookieNames(pass).includes(name)) return null;
  const kept = parts.filter((part, i) => {
    if (i === 0) return true;
    if (/^\s*domain\s*=/i.test(part)) return false;
    if (space === "preview" && /^\s*(samesite\s*=.*|secure|partitioned)\s*$/i.test(part)) return false;
    return true;
  });
  if (space === "preview") kept.push(" Secure", " SameSite=None", " Partitioned");
  return kept.join(";");
}

function responseHeaders(upstream: Response, originHost: string, publicHost: string, space: Space, pass: string | null): Headers {
  const headers = new Headers(upstream.headers);
  const cookies = upstream.headers.getSetCookie();
  headers.delete("set-cookie");
  for (const cookie of cookies) {
    const kept = rewriteSetCookie(cookie, space, pass);
    if (kept !== null) headers.append("set-cookie", kept);
  }
  // And nothing of a preview is kept by the browser either (see forward):
  // without this, Cloudflare gives a cacheable file hours of browser cache,
  // and hot reload shows new markup under old styles.
  if (space === "preview") {
    headers.set("cache-control", "no-store");
    headers.delete("expires");
    // No Clear-Site-Data here. It once emptied copies kept from before
    // previews were no-store, but Chrome takes five to ten seconds to clear
    // a site's cache and holds the page until it has, on every page load.
  }
  // A redirect the app writes with its machine's own address points the
  // visitor at the app's public host instead; the machine is not theirs to reach.
  const location = headers.get("location");
  if (location) {
    try {
      const target = new URL(location);
      if (target.host === originHost) {
        target.protocol = "https:";
        target.host = publicHost;
        headers.set("location", target.href);
      }
    } catch {
      // A relative Location is already on the app's host.
    }
  }
  return headers;
}

// The app's answer, or null when the machine behind its origin is gone or
// not answering. `job` is set for Casuro's clock: the app is told which run
// this is (src/jobs.ts).
async function forward(request: Request, route: Route, visitor: Visitor | null, now: number, job: Job | null = null): Promise<Response | null> {
  const incoming = new URL(request.url);
  let target: URL;
  try {
    target = new URL(route.origin);
  } catch {
    return unavailablePage();
  }
  // Set, not resolved: a path like //elsewhere.com/x must stay on the origin.
  target.pathname = incoming.pathname;
  target.search = incoming.search;

  const headers = new Headers(request.headers);
  stripCasuroHeaders(headers);
  stripJobHeaders(headers);
  headers.delete(TRAFFIC_TOKEN_HEADER);
  headers.delete("host");
  // Casuro's own cookies never reach the app.
  const cookie = [COOKIE_NAME, STATE_COOKIE_NAME, HUMAN_COOKIE_NAME].reduce<string | null>(removeCookie, headers.get("cookie"));
  if (cookie) headers.set("cookie", cookie);
  else headers.delete("cookie");
  headers.set("x-forwarded-host", incoming.host);
  headers.set("x-forwarded-proto", incoming.protocol.replace(/:$/, ""));
  // What the preview's address asks for. Some providers take it as a cookie,
  // which goes beside the app's own, in place of any of the same name.
  let passCookie: string | null = null;
  for (const [name, value] of Object.entries(route.trafficHeaders ?? {})) {
    if (name.toLowerCase() === "cookie") passCookie = value;
    else headers.set(name, value);
  }
  if (passCookie) {
    const own = cookieNames(passCookie).reduce<string | null>(removeCookie, cookie);
    headers.set("cookie", [passCookie, own].filter(Boolean).join("; "));
  }
  // A preview is `next dev`, which refuses its own dev resources (the
  // live-update socket above all) to any page whose origin is not localhost
  // or on its allowedDevOrigins. Refused, the page never hydrates: every
  // click is a full page load and no edit shows without a reload. The
  // gateway has already let this visitor in, so for those paths a request
  // from the preview's own pages goes on as a local one. Any other origin
  // is left as it is, and Next.js refuses it.
  if (route.space === "preview" && isDevResource(incoming.pathname) && headers.get("origin") === incoming.origin) {
    headers.set("origin", DEV_SERVER_ORIGIN);
  }
  // An address opened by a cookie refuses a write or a WebSocket that comes
  // with another site's Origin (docs.boat.dev/hosting), and ours is one to
  // it. With none it lets them through, and so does Next.js, for a Server
  // Action too: a write or a socket from another site was refused before this
  // (isCrossSiteWrite). `next dev`'s own resources lose it only for the
  // preview's own pages: any other origin stays, and is refused.
  const origin = headers.get("origin");
  if (passCookie && origin !== null && (!isDevResource(incoming.pathname) || origin === DEV_SERVER_ORIGIN)) {
    headers.delete("origin");
  }
  // The path signed is the one the app will parse from the forwarded URL.
  const signed = await gatewayHeaders({
    appId: route.appId,
    gatewaySecret: route.gatewaySecret,
    method: request.method,
    pathname: new URL(target.href).pathname,
    visitor,
    now,
  });
  for (const [name, value] of Object.entries(signed)) if (value !== undefined) headers.set(name, value);
  if (job) {
    const marked = await jobHeaders({
      appId: route.appId,
      gatewaySecret: route.gatewaySecret,
      method: request.method,
      pathname: new URL(target.href).pathname,
      job,
      now,
    });
    for (const [name, value] of Object.entries(marked)) headers.set(name, value);
  }

  const hasBody = request.method !== "GET" && request.method !== "HEAD";
  // `cache` is in the runtime (compatibility date 2024-11-11 on) but not in these types.
  const init: RequestInit & { duplex?: "half"; cache?: "no-store" } = {
    method: request.method,
    headers,
    body: hasBody ? request.body : null,
    redirect: "manual",
  };
  if (hasBody) init.duplex = "half";
  // A preview is a dev server: its stylesheets and scripts keep their names
  // while their contents change with every edit, and Cloudflare would keep
  // serving the first copy it saw of a .css or .js file for hours. Nothing
  // of a preview is read from, or written to, Cloudflare's cache.
  // Not for a WebSocket upgrade (the dev server's live-update socket): a
  // fetch with a cache mode is not an upgrade, and the socket never opens.
  if (route.space === "preview" && !isWebSocket(request)) init.cache = "no-store";

  let upstream: Response;
  try {
    upstream = await fetch(target.href, init);
  } catch {
    return null;
  }
  // The host's own proxy answers 502 or 504 when the machine behind it is
  // gone or not answering (the provider's for a stopped builder sandbox, Fly's for a
  // machine that failed to start). Passed through, Cloudflare puts its own
  // error page in place of it, which the builder's frame refuses to show.
  if (upstream.status === 502 || upstream.status === 504) {
    await upstream.body?.cancel();
    return null;
  }
  // A WebSocket upgrade carries its socket on the response itself and
  // cannot be rebuilt.
  if (upstream.status === 101) return upstream;
  return new Response(upstream.body, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers: responseHeaders(upstream, target.host, incoming.host, route.space, passCookie),
  });
}

// What `next dev` serves only to its own pages (Next.js "allowedDevOrigins").
const DEV_SERVER_ORIGIN = "http://localhost:3000";
function isDevResource(pathname: string): boolean {
  return pathname.startsWith("/_next/") || pathname.startsWith("/__nextjs");
}

/** The report form, and what it sends: passed to the platform, limited like an anonymous change. */
async function report(request: Request, env: Env, slug: string, route: Route): Promise<Response> {
  if (request.method === "GET" || request.method === "HEAD") return reportPage(route.name || slug);
  if (request.method !== "POST") return new Response(null, { status: 405, headers: { allow: "GET, POST" } });
  if (!(await withinLimit(env.ANON_CHANGES, route, request.headers.get("cf-connecting-ip")))) return tooManyRequestsPage();
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return reportPage(route.name || slug);
  }
  const field = (name: string) => {
    const value = form.get(name);
    return typeof value === "string" ? value : "";
  };
  try {
    await fetch(`${env.CASURO_PLATFORM_URL.replace(/\/+$/, "")}/api/micro-apps/report`, {
      method: "POST",
      headers: { authorization: `Bearer ${env.MICRO_APPS_GATEWAY_SECRET}`, "content-type": "application/json" },
      body: JSON.stringify({ slug, reason: field("reason"), details: field("details"), contact: field("contact") }),
    });
  } catch {
    return unavailablePage();
  }
  return reportSentPage();
}

/** The page's human check reporting in: a cookie when Turnstile says it was a person. */
async function human(request: Request, env: Env, route: Route, ip: string | null, now: number): Promise<Response> {
  if (!(await withinLimit(env.ANON_CHANGES, route, ip))) return tooManyRequestsPage();
  let token = "";
  try {
    const body = (await request.json()) as { token?: unknown };
    token = typeof body.token === "string" ? body.token : "";
  } catch {
    // Below.
  }
  if (!(await verifyTurnstile(env, token, ip))) return new Response(null, { status: 403 });
  return new Response(null, {
    status: 204,
    headers: { "set-cookie": await humanCookie(route.appId, env.MICRO_APPS_COOKIE_SECRET, now), "cache-control": "no-store" },
  });
}

export function createGateway(options: GatewayOptions = {}) {
  const now = options.now ?? Date.now;
  let cache: RouteCache | null | undefined = options.routeCache;

  async function handle(request: Request, env: Env, ctx?: Context): Promise<Response> {
    const url = new URL(request.url);
    const target = targetFromHost(url.host, env.APPS_DOMAIN);
    if (!target) return notFoundPage();
    const { slug, space } = target;
    if (isCrossSiteWrite(request, url.origin)) return crossSiteWritePage();

    if (cache === undefined) cache = defaultRouteCache();
    const result = await lookupRoute(slug, env, cache, ctx ? (p) => ctx.waitUntil(p) : undefined, space);
    if (result.kind === "error") return unavailablePage();
    if (result.kind === "missing") return notFoundPage();
    const route = result.route;
    if (route.status === "draft" || route.status === "deleted") return notFoundPage();

    const home = `https://${appHost(slug, env.APPS_DOMAIN, space)}/`;
    const path = url.pathname;
    if (path === ABOUT_PATH) return aboutPage(route.name || slug, route.releaseNumber);
    if (path === SIGNOUT_PATH) {
      // Signing in again starts at the app, so the gateway sets the state.
      return signedOutPage(home, { "set-cookie": clearedSessionCookie(space) });
    }
    if (path === REPORT_PATH && space === "live") return report(request, env, slug, route);
    if (route.takenDown) return takenDownPage(route.name || slug);
    if (route.status === "paused") return pausedPage(slug);
    if (route.status !== "live") return notFoundPage();
    // Casuro's clock calling a job route: no visitor, no sign-in, no human
    // check, and the app is told which run it is. Anyone else is refused
    // a declared job path, signed in or not.
    const job = await verifyClock(request, env.MICRO_APPS_GATEWAY_SECRET, now());
    if (job) {
      if (!route.origin || !route.gatewaySecret) return unavailablePage();
      const answer = await forward(request, route, null, now(), job);
      if (answer) return answer;
      if (cache) await cache.delete(routeCacheKey(slug, space)).catch(() => undefined);
      return space === "preview" ? previewAsleepPage() : unavailablePage();
    }
    if (isJobPath(path, route.jobPaths)) return jobRefused();
    if (path === CALLBACK_PATH) return callback(request, env, slug, route, now());
    // A public app's members sign in from a link the app shows them; a
    // private app sends everyone not signed in here anyway.
    if (path === SIGNIN_PATH) {
      const back = url.searchParams.get("return");
      const target = back?.startsWith("/") && !back.startsWith("//") ? `${home}${back.slice(1)}` : home;
      return signIn(request, env, slug, space, safeReturnUrl(target, slug, env.APPS_DOMAIN, space) === "/" ? home : target);
    }

    // A call from an outside service to a route the app declared for it
    // (./webhooks.ts): no sign-in, no human check, not counted against the
    // anonymous limits, no visitor named, and the app's answer as it gave
    // it. Pausing, taking down and deleting have already refused it above.
    if (isWebhookCall(request, path, route)) {
      if (!(await webhookWithinLimit(env, route))) return tooManyRequestsPage();
      if (!route.origin || !route.gatewaySecret) return unavailablePage();
      const answer = await forward(request, route, null, now());
      if (answer) return answer;
      // Not sent again: a sender retries a call it saw fail.
      if (cache) await cache.delete(routeCacheKey(slug, space)).catch(() => undefined);
      return space === "preview" ? previewAsleepPage() : unavailablePage();
    }

    const time = now();
    const visitor = await readSession(getCookie(request.headers.get("cookie"), COOKIE_NAME), {
      appId: route.appId,
      space,
      secret: env.MICRO_APPS_COOKIE_SECRET,
      now: time,
    });
    // The health check is answered by the app without a signature check, so
    // the platform can probe a private app without signing in.
    const isHealth = path === HEALTH_PATH && (request.method === "GET" || request.method === "HEAD");
    if (route.visibility === "private" && !visitor && !isHealth) {
      return signIn(request, env, slug, space, url.href);
    }

    // Anonymous visitors of a public app: limited, and their changes taken
    // only from a person (./public.ts).
    const anonymous = route.visibility === "public" && space === "live" && !visitor;
    const ip = request.headers.get("cf-connecting-ip");
    let checkHuman: string | null = null;
    if (anonymous && !isHealth) {
      if (!(await withinLimit(env.ANON_REQUESTS, route, ip))) return tooManyRequestsPage();
      const reads = request.method === "GET" || request.method === "HEAD";
      if (path === HUMAN_PATH && request.method === "POST") return human(request, env, route, ip, time);
      const known = await isHuman(getCookie(request.headers.get("cookie"), HUMAN_COOKIE_NAME), route.appId, env.MICRO_APPS_COOKIE_SECRET, time);
      if (!reads) {
        if (!(await withinLimit(env.ANON_CHANGES, route, ip))) return tooManyRequestsPage();
        if (humanCheckOn(env) && !known) return humanCheckPage();
      }
      if (humanCheckOn(env) && !known) checkHuman = env.TURNSTILE_SITE_KEY ?? null;
    }
    const finish = (response: Response) =>
      space === "preview"
        ? decoratePreviewPage(response, env.CASURO_WEB_URL)
        : route.visibility === "public"
          ? decoratePublicPage(response, { checkHuman })
          : response;

    if (!route.origin || !route.gatewaySecret) return unavailablePage();
    const answer = await forward(request, route, visitor, time);
    if (answer) return finish(answer);

    // The machine is gone. The cached route may name one since replaced
    // (a preview's sandbox is replaced when its builder page wakes it), so
    // it is forgotten and, for a request that can be sent twice, looked up
    // and tried once more.
    if (cache) {
      await cache.delete(routeCacheKey(slug, space)).catch(() => undefined);
      if (request.method === "GET" || request.method === "HEAD") {
        const fresh = await lookupRoute(slug, env, cache, ctx ? (p) => ctx.waitUntil(p) : undefined, space);
        const next = fresh.kind === "found" ? fresh.route : null;
        if (
          next &&
          next.appId === route.appId &&
          next.status === "live" &&
          next.origin &&
          next.gatewaySecret &&
          next.origin !== route.origin
        ) {
          const retried = await forward(request, next, visitor, time);
          if (retried) return finish(retried);
        }
      }
    }
    return space === "preview" ? previewAsleepPage() : unavailablePage();
  }

  return { fetch: handle };
}
