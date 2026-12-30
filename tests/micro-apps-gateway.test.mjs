// The Apps gateway (apps/web/micro-apps/gateway): host routing, status pages, sign-in to a
// private app, the preview space, cross-site writes, and the signed header
// the app receives. The Worker's fetch
// handler is called directly with a mocked global fetch standing in for
// the platform and the app's machine.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import worker from "../apps/web/micro-apps/gateway/src/index.ts";
import { createGateway } from "../apps/web/micro-apps/gateway/src/gateway.ts";
import {
  COOKIE_NAME,
  STATE_COOKIE_NAME,
  signSession,
  readSession,
  safeReturnUrl,
} from "../apps/web/micro-apps/gateway/src/cookie.ts";
import { slugFromHost, targetFromHost, validSlug } from "../apps/web/micro-apps/gateway/src/host.ts";
import { memoryRouteCache } from "../apps/web/micro-apps/gateway/src/routing.ts";
import { verifyGatewayHeaders } from "../apps/web/micro-apps/gateway/src/signature.ts";

const env = {
  APPS_DOMAIN: "apps-run.example",
  CASURO_WEB_URL: "https://casuro.ai",
  CASURO_PLATFORM_URL: "https://platform.convex.site",
  MICRO_APPS_GATEWAY_SECRET: "gateway-bearer",
  MICRO_APPS_COOKIE_SECRET: "cookie-secret",
};

const NOW = 1_800_000_000_000;
const ORIGIN = "https://notes-app.fly.dev";
const PREVIEW_ORIGIN = "https://3000-sbx123.e2b.app";
const WOKEN_ORIGIN = "https://3000-sbx456.e2b.app"; // a preview's replacement sandbox
const STATE = "AAAAAAAAAAAAAAAAAAAAAA"; // 16 zero bytes, base64url
const visitor = { id: "user_1", email: "ada@example.com", name: "Ada", role: "member" };

function route(over = {}) {
  return {
    appId: "app_notes",
    status: "live",
    visibility: "private",
    origin: ORIGIN,
    gatewaySecret: "app-gateway-secret",
    releaseNumber: 3,
    ...over,
  };
}

function previewRoute(over = {}) {
  return {
    appId: "app_notes",
    name: "Notes",
    space: "preview",
    status: "live",
    visibility: "private",
    origin: PREVIEW_ORIGIN,
    gatewaySecret: "preview-gateway-secret",
    trafficToken: "e2b-traffic-token",
    releaseNumber: null,
    ...over,
  };
}

let routes; // slug -> route or undefined (404)
let calls; // every request the mock saw
let appResponse; // what the app's machine answers
let previewRoutes; // slug -> preview route or undefined (404)
let redeem; // code -> { visitor, space, state }
let reports; // what the gateway passed on from /_casuro/report

const realFetch = globalThis.fetch;

beforeEach(() => {
  routes = { notes: route() };
  previewRoutes = { notes: previewRoute() };
  calls = [];
  reports = [];
  appResponse = () => new Response("hello from the app", { status: 200 });
  redeem = { "good-code": { visitor, space: "live", state: STATE } };
  globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    const body = request.method === "GET" || request.method === "HEAD" ? null : await request.text();
    calls.push({ request, url, body });
    if (url.origin === env.CASURO_PLATFORM_URL) {
      if (request.headers.get("authorization") !== `Bearer ${env.MICRO_APPS_GATEWAY_SECRET}`) {
        return new Response("unauthorized", { status: 401 });
      }
      if (url.pathname === "/api/micro-apps/route") {
        const space = url.searchParams.get("space");
        const table = space === "preview" ? previewRoutes : routes;
        const r = table[url.searchParams.get("slug")];
        return r ? Response.json(r) : new Response("not found", { status: 404 });
      }
      if (url.pathname === "/api/micro-apps/report") {
        reports.push(JSON.parse(body));
        return new Response(null, { status: 204 });
      }
      if (url.pathname === "/api/micro-apps/handoff.redeem") {
        // As the platform does: the code works once, for its app and space,
        // and only with the state it was issued with.
        const { slug, space, code, state } = JSON.parse(body);
        const issued = slug === "notes" ? redeem[code] : undefined;
        if (!issued || issued.space !== space || !state || issued.state !== state) {
          return new Response("bad code", { status: 400 });
        }
        delete redeem[code];
        return Response.json({ visitor: issued.visitor });
      }
    }
    if (url.href === "https://challenges.cloudflare.com/turnstile/v0/siteverify") {
      const form = new URLSearchParams(body);
      return Response.json({ success: form.get("response") === "a-real-person" || body.includes("a-real-person") });
    }
    if (url.origin === ORIGIN || url.origin === PREVIEW_ORIGIN || url.origin === WOKEN_ORIGIN) return appResponse(request);
    throw new Error(`unexpected fetch ${request.url}`);
  };
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

const gateway = () => createGateway({ routeCache: null, now: () => NOW });

function get(url, headers = {}, init = {}) {
  return new Request(url, { headers, redirect: "manual", ...init });
}

async function cookieFor(appId, v = visitor, exp = NOW + 60_000, space = "live") {
  return `${COOKIE_NAME}=${await signSession({ appId, space, visitor: v, exp }, env.MICRO_APPS_COOKIE_SECRET)}`;
}

const appCalls = () =>
  calls.filter((c) => c.url.origin === ORIGIN || c.url.origin === PREVIEW_ORIGIN || c.url.origin === WOKEN_ORIGIN);

// The app's side of the signature, written out with node's HMAC the way the starter
// computes it, not with the gateway's own helper.
function appSignature(secret, appId, timestamp, method, url, visitorHeader) {
  const pathname = new URL(url).pathname;
  return createHmac("sha256", secret)
    .update(`${appId}.${timestamp}.${method.toUpperCase()}.${pathname}.${visitorHeader ?? ""}`)
    .digest("hex");
}

const stateCookie = `${STATE_COOKIE_NAME}=${STATE}`;

describe("host", () => {
  test("only <slug>.<APPS_DOMAIN> is an app", () => {
    expect(slugFromHost("notes.apps-run.example", "apps-run.example")).toBe("notes");
    expect(slugFromHost("NOTES.apps-run.example:443", "apps-run.example")).toBe("notes");
    expect(slugFromHost("apps-run.example", "apps-run.example")).toBeNull();
    expect(slugFromHost("a.notes.apps-run.example", "apps-run.example")).toBeNull();
    expect(slugFromHost("notes.apps-run.example.evil.com", "apps-run.example")).toBeNull();
    expect(slugFromHost("www.apps-run.example", "apps-run.example")).toBeNull();
    expect(slugFromHost("n.apps-run.example", "apps-run.example")).toBeNull();
    expect(slugFromHost("notes-.apps-run.example", "apps-run.example")).toBeNull();
  });

  test("an unknown host is 404 without asking the platform", async () => {
    const res = await worker.fetch(get("https://notes.example.com/"), env, { waitUntil() {} });
    expect(res.status).toBe(404);
    expect(calls).toHaveLength(0);
  });

  test("an unknown slug is 404", async () => {
    const res = await gateway().fetch(get("https://missing.apps-run.example/"), env);
    expect(res.status).toBe(404);
  });
});

describe("status", () => {
  for (const status of ["draft", "deleted"]) {
    test(`${status} is 404`, async () => {
      routes.notes = route({ status });
      const res = await gateway().fetch(get("https://notes.apps-run.example/", { cookie: await cookieFor("app_notes") }), env);
      expect(res.status).toBe(404);
      expect(appCalls()).toHaveLength(0);
    });
  }

  test("paused shows the paused page", async () => {
    routes.notes = route({ status: "paused" });
    const res = await gateway().fetch(get("https://notes.apps-run.example/x", { cookie: await cookieFor("app_notes") }), env);
    expect(res.status).toBe(503);
    expect(await res.text()).toContain("This app is paused");
    expect(appCalls()).toHaveLength(0);
  });

  test("/_casuro/about names the app without a cookie", async () => {
    const res = await gateway().fetch(get("https://notes.apps-run.example/_casuro/about"), env);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain("notes");
  });

  test("the route lookup is cached per slug", async () => {
    const g = createGateway({ routeCache: memoryRouteCache(30_000, () => NOW), now: () => NOW });
    const cookie = await cookieFor("app_notes");
    await g.fetch(get("https://notes.apps-run.example/a", { cookie }), env);
    await g.fetch(get("https://notes.apps-run.example/b", { cookie }), env);
    expect(calls.filter((c) => c.url.pathname === "/api/micro-apps/route")).toHaveLength(1);
  });
});

describe("signing in to a private app", () => {
  test("no cookie redirects to the open page with the original URL", async () => {
    const res = await gateway().fetch(get("https://notes.apps-run.example/notes/7?tab=a"), env);
    expect(res.status).toBe(302);
    const location = new URL(res.headers.get("location"));
    expect(location.origin + location.pathname).toBe("https://casuro.ai/apps/open/notes");
    expect(location.searchParams.get("return")).toBe("https://notes.apps-run.example/notes/7?tab=a");
    expect(location.searchParams.get("space")).toBe("live");
    // The state on the open URL is the one set in this browser's cookie.
    const state = location.searchParams.get("state");
    expect(state).toMatch(/^[A-Za-z0-9_-]{22}$/);
    const setState = res.headers.getSetCookie().find((c) => c.startsWith(`${STATE_COOKIE_NAME}=`));
    expect(setState.split(";")[0]).toBe(`${STATE_COOKIE_NAME}=${state}`);
    for (const attr of ["HttpOnly", "Secure", "Path=/", "Max-Age=600", "SameSite=Lax"]) expect(setState).toContain(attr);
    expect(setState).not.toContain("Domain");
    expect(appCalls()).toHaveLength(0);
  });

  test("a good code sets the cookie and returns to the page", async () => {
    const back = encodeURIComponent("https://notes.apps-run.example/notes/7?tab=a");
    const res = await gateway().fetch(
      get(`https://notes.apps-run.example/_casuro/callback?code=good-code&return=${back}`, { cookie: stateCookie }),
      env,
    );
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("https://notes.apps-run.example/notes/7?tab=a");
    const setCookie = res.headers.getSetCookie().find((c) => c.startsWith(`${COOKIE_NAME}=`));
    expect(setCookie).toBeDefined();
    expect(setCookie).not.toContain("Partitioned");
    for (const attr of ["HttpOnly", "Secure", "SameSite=Lax", "Path=/", "Max-Age=43200"]) expect(setCookie).toContain(attr);
    const value = setCookie.split(";")[0].slice(COOKIE_NAME.length + 1);
    const read = await readSession(value, { appId: "app_notes", space: "live", secret: env.MICRO_APPS_COOKIE_SECRET, now: NOW });
    expect(read).toEqual(visitor);
    // 12 hours, then refused.
    expect(
      await readSession(value, { appId: "app_notes", space: "live", secret: env.MICRO_APPS_COOKIE_SECRET, now: NOW + 12 * 3600_000 }),
    ).toBeNull();
    // A live cookie is no use on the preview.
    expect(await readSession(value, { appId: "app_notes", space: "preview", secret: env.MICRO_APPS_COOKIE_SECRET, now: NOW })).toBeNull();

    const redeemCall = calls.find((c) => c.url.pathname === "/api/micro-apps/handoff.redeem");
    expect(redeemCall.request.method).toBe("POST");
    expect(JSON.parse(redeemCall.body)).toEqual({ slug: "notes", space: "live", code: "good-code", state: STATE });
    // The state is used once: cleared with the same attributes it was set with.
    const cleared = res.headers.getSetCookie().find((c) => c.startsWith(`${STATE_COOKIE_NAME}=`));
    expect(cleared).toContain("Max-Age=0");
    expect(cleared).toContain("SameSite=Lax");
  });

  test("a used or bad code sets no cookie", async () => {
    const res = await gateway().fetch(get("https://notes.apps-run.example/_casuro/callback?code=nope&return=%2F", { cookie: stateCookie }), env);
    expect(res.status).toBe(400);
    expect(res.headers.getSetCookie().some((c) => c.startsWith(`${COOKIE_NAME}=`))).toBe(false);
  });

  test("open-redirect attempts in return go to /", async () => {
    const attempts = [
      "https://evil.com/",
      "//evil.com/",
      "/\\evil.com",
      "http://notes.apps-run.example/",
      "https://notes.apps-run.example.evil.com/",
      "https://other.apps-run.example/",
      "https://notes.apps-run.example@evil.com/",
      "https://evil.com@notes.apps-run.example/",
      "https://notes.apps-run.example:8443/",
      "javascript:alert(1)",
    ];
    for (const attempt of attempts) {
      redeem["good-code"] = { visitor, space: "live", state: STATE };
      const res = await gateway().fetch(
        get(`https://notes.apps-run.example/_casuro/callback?code=good-code&return=${encodeURIComponent(attempt)}`, {
          cookie: stateCookie,
        }),
        env,
      );
      expect(res.status).toBe(302);
      expect(res.headers.get("location")).toBe("/");
    }
    expect(safeReturnUrl("https://notes.apps-run.example/ok", "notes", "apps-run.example")).toBe("https://notes.apps-run.example/ok");
    // Each space returns only to its own host.
    expect(safeReturnUrl("https://notes--preview.apps-run.example/ok", "notes", "apps-run.example")).toBe("/");
    expect(safeReturnUrl("https://notes.apps-run.example/ok", "notes", "apps-run.example", "preview")).toBe("/");
    expect(safeReturnUrl("https://notes--preview.apps-run.example/ok", "notes", "apps-run.example", "preview")).toBe(
      "https://notes--preview.apps-run.example/ok",
    );
  });

  test("a cookie for another app is refused", async () => {
    const res = await gateway().fetch(get("https://notes.apps-run.example/", { cookie: await cookieFor("app_other") }), env);
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toStartWith("https://casuro.ai/apps/open/notes?");
    expect(appCalls()).toHaveLength(0);
  });

  test("an expired or forged cookie is refused", async () => {
    for (const cookie of [
      await cookieFor("app_notes", visitor, NOW - 1),
      (await cookieFor("app_notes")).replace(/.$/, (c) => (c === "0" ? "1" : "0")),
    ]) {
      const res = await gateway().fetch(get("https://notes.apps-run.example/", { cookie }), env);
      expect(res.status).toBe(302);
    }
  });

  test("signout clears the cookie", async () => {
    const res = await gateway().fetch(get("https://notes.apps-run.example/_casuro/signout"), env);
    expect(res.headers.get("set-cookie")).toContain(`${COOKIE_NAME}=; Max-Age=0`);
  });
});

describe("forwarding", () => {
  test("forged x-casuro-* headers are stripped and the signature verifies", async () => {
    const res = await gateway().fetch(
      get("https://notes.apps-run.example/api/items?x=1", {
        cookie: `theme=dark; ${await cookieFor("app_notes")}; app_session=abc`,
        "x-casuro-visitor": "forged",
        "X-Casuro-Signature": "forged",
        "x-casuro-anything": "forged",
      }),
      env,
    );
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("hello from the app");
    const [{ request, url }] = appCalls();
    expect(url.href).toBe(`${ORIGIN}/api/items?x=1`);
    expect(request.headers.get("x-casuro-anything")).toBeNull();
    expect(request.headers.get("x-forwarded-host")).toBe("notes.apps-run.example");

    const visitorHeader = request.headers.get("x-casuro-visitor");
    const timestamp = request.headers.get("x-casuro-timestamp");
    const signature = request.headers.get("x-casuro-signature");
    expect(timestamp).toBe(String(NOW));
    const decoded = JSON.parse(Buffer.from(visitorHeader, "base64url").toString("utf8"));
    expect(decoded).toEqual(visitor);
    expect(visitorHeader).not.toContain("=");
    // The signature's formula, computed the way an app would: method and path signed.
    const expected = createHmac("sha256", "app-gateway-secret")
      .update(`app_notes.${timestamp}.GET./api/items.${visitorHeader}`)
      .digest("hex");
    expect(signature).toBe(expected);
    expect(appSignature("app-gateway-secret", "app_notes", timestamp, "GET", request.url, visitorHeader)).toBe(signature);

    // The gateway's cookie never reaches the app; the app's own do.
    expect(request.headers.get("cookie")).toBe("theme=dark; app_session=abc");
  });

  test("the gateway cookie alone leaves no Cookie header", async () => {
    await gateway().fetch(get("https://notes.apps-run.example/", { cookie: await cookieFor("app_notes") }), env);
    expect(appCalls()[0].request.headers.get("cookie")).toBeNull();
  });

  test("method and body are kept; redirects pass through; the app cannot set the gateway cookie", async () => {
    appResponse = () =>
      new Response(null, {
        status: 303,
        headers: [
          ["location", `${ORIGIN}/done?ok=1`],
          ["set-cookie", `${COOKIE_NAME}=; Max-Age=0; Path=/; Secure`],
          ["set-cookie", "app_session=xyz; Path=/; Domain=apps-run.example; HttpOnly"],
        ],
      });
    const res = await gateway().fetch(
      get("https://notes.apps-run.example/items", {
        cookie: await cookieFor("app_notes"),
        "content-type": "application/json",
        "sec-fetch-site": "same-origin",
      }, {
        method: "POST",
        body: JSON.stringify({ title: "a" }),
      }),
      env,
    );
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("https://notes.apps-run.example/done?ok=1");
    expect(res.headers.getSetCookie()).toEqual(["app_session=xyz; Path=/; HttpOnly"]);
    const [{ request, body }] = appCalls();
    expect(request.method).toBe("POST");
    expect(body).toBe('{"title":"a"}');
  });

  test("a path that looks like another host stays on the origin", async () => {
    await gateway().fetch(get("https://notes.apps-run.example//evil.com/x", { cookie: await cookieFor("app_notes") }), env);
    expect(appCalls()[0].url.host).toBe("notes-app.fly.dev");
  });

  test("/_casuro/health passes through without a cookie, with no visitor", async () => {
    const res = await gateway().fetch(get("https://notes.apps-run.example/_casuro/health"), env);
    expect(res.status).toBe(200);
    const [{ request }] = appCalls();
    expect(request.headers.get("x-casuro-visitor")).toBeNull();
    const expected = createHmac("sha256", "app-gateway-secret").update(`app_notes.${NOW}.GET./_casuro/health.`).digest("hex");
    expect(request.headers.get("x-casuro-signature")).toBe(expected);
  });

  test("a public app needs no cookie, and a cookie still names the visitor", async () => {
    routes.notes = route({ visibility: "public" });
    await gateway().fetch(get("https://notes.apps-run.example/"), env);
    await gateway().fetch(get("https://notes.apps-run.example/", { cookie: await cookieFor("app_notes") }), env);
    const [anon, named] = appCalls();
    expect(anon.request.headers.get("x-casuro-visitor")).toBeNull();
    expect(named.request.headers.get("x-casuro-visitor")).not.toBeNull();
  });

  test("an app that does not answer gets the gateway's page", async () => {
    appResponse = () => {
      throw new Error("connection refused");
    };
    const res = await gateway().fetch(get("https://notes.apps-run.example/", { cookie: await cookieFor("app_notes") }), env);
    expect(res.status).toBe(502);
  });

  test("a 502 or 504 from the app's host becomes the gateway's own page", async () => {
    for (const status of [502, 504]) {
      appResponse = () =>
        new Response('{"message":"The sandbox was not found","code":502}', {
          status,
          headers: { "content-type": "application/json", "x-frame-options": "DENY" },
        });
      const res = await gateway().fetch(get("https://notes.apps-run.example/", { cookie: await cookieFor("app_notes") }), env);
      expect(res.status).toBe(502);
      expect(res.headers.get("content-type")).toContain("text/html");
      expect(res.headers.get("x-frame-options")).toBeNull();
      expect(await res.text()).toContain("This app is not answering");
    }
  });

  test("the app's other errors pass through", async () => {
    appResponse = () => new Response("down for maintenance", { status: 503 });
    const res = await gateway().fetch(get("https://notes.apps-run.example/", { cookie: await cookieFor("app_notes") }), env);
    expect(res.status).toBe(503);
    expect(await res.text()).toBe("down for maintenance");
  });
});

describe("the signature covers the request", () => {
  test("method and path are signed, and the app-side formula verifies it", async () => {
    await gateway().fetch(
      get("https://notes.apps-run.example/api/items/7?x=1", {
        cookie: await cookieFor("app_notes"),
        "sec-fetch-site": "same-origin",
      }, { method: "DELETE" }),
      env,
    );
    const [{ request }] = appCalls();
    const h = (n) => request.headers.get(n);
    const timestamp = h("x-casuro-timestamp");
    const visitorHeader = h("x-casuro-visitor");
    expect(h("x-casuro-signature")).toBe(
      appSignature("app-gateway-secret", "app_notes", timestamp, "DELETE", request.url, visitorHeader),
    );
    // The query is not part of it.
    expect(h("x-casuro-signature")).toBe(
      appSignature("app-gateway-secret", "app_notes", timestamp, "delete", `${ORIGIN}/api/items/7`, visitorHeader),
    );
    expect(
      await verifyGatewayHeaders({
        appId: "app_notes",
        gatewaySecret: "app-gateway-secret",
        method: "DELETE",
        url: request.url,
        visitorHeader,
        timestamp,
        signature: h("x-casuro-signature"),
        now: NOW,
      }),
    ).toBe(true);
  });

  test("a header replayed on another path or method fails", async () => {
    await gateway().fetch(get("https://notes.apps-run.example/api/items", { cookie: await cookieFor("app_notes") }), env);
    const [{ request }] = appCalls();
    const base = {
      appId: "app_notes",
      gatewaySecret: "app-gateway-secret",
      visitorHeader: request.headers.get("x-casuro-visitor"),
      timestamp: request.headers.get("x-casuro-timestamp"),
      signature: request.headers.get("x-casuro-signature"),
      now: NOW,
    };
    expect(await verifyGatewayHeaders({ ...base, method: "GET", url: `${ORIGIN}/api/items` })).toBe(true);
    expect(await verifyGatewayHeaders({ ...base, method: "GET", url: `${ORIGIN}/api/admin/delete-all` })).toBe(false);
    expect(await verifyGatewayHeaders({ ...base, method: "POST", url: `${ORIGIN}/api/items` })).toBe(false);
    expect(await verifyGatewayHeaders({ ...base, method: "GET", url: `${ORIGIN}/api/items`, now: NOW + 61_000 })).toBe(false);
  });

  test("a path that parses differently is signed as the app will parse it", async () => {
    await gateway().fetch(get("https://notes.apps-run.example/a/../b/%7Euser", { cookie: await cookieFor("app_notes") }), env);
    const [{ request, url }] = appCalls();
    expect(url.pathname).toBe("/b/%7Euser");
    expect(request.headers.get("x-casuro-signature")).toBe(
      appSignature(
        "app-gateway-secret",
        "app_notes",
        request.headers.get("x-casuro-timestamp"),
        "GET",
        request.url,
        request.headers.get("x-casuro-visitor"),
      ),
    );
  });
});

describe("preview through the gateway", () => {
  test("the preview host is <slug>--preview, and slugs may not contain --", () => {
    expect(targetFromHost("notes--preview.apps-run.example", "apps-run.example")).toEqual({ slug: "notes", space: "preview" });
    expect(targetFromHost("notes.apps-run.example", "apps-run.example")).toEqual({ slug: "notes", space: "live" });
    expect(targetFromHost("no--tes.apps-run.example", "apps-run.example")).toBeNull();
    expect(targetFromHost("a--b--preview.apps-run.example", "apps-run.example")).toBeNull();
    expect(targetFromHost("--preview.apps-run.example", "apps-run.example")).toBeNull();
    expect(targetFromHost("www--preview.apps-run.example", "apps-run.example")).toBeNull();
    expect(slugFromHost("notes--preview.apps-run.example", "apps-run.example")).toBeNull();
    expect(validSlug("no--tes")).toBe(false);
  });

  test("routes with &space=preview to the sandbox, with the traffic token and the preview secret", async () => {
    const cookie = await cookieFor("app_notes", { ...visitor, role: "admin" }, NOW + 60_000, "preview");
    const res = await gateway().fetch(
      get("https://notes--preview.apps-run.example/items?x=1", { cookie, "e2b-traffic-access-token": "forged" }),
      env,
    );
    expect(res.status).toBe(200);
    const lookup = calls.find((c) => c.url.pathname === "/api/micro-apps/route");
    expect(lookup.url.searchParams.get("slug")).toBe("notes");
    expect(lookup.url.searchParams.get("space")).toBe("preview");
    const [{ request, url }] = appCalls();
    expect(url.href).toBe(`${PREVIEW_ORIGIN}/items?x=1`);
    expect(request.headers.get("e2b-traffic-access-token")).toBe("e2b-traffic-token");
    expect(request.headers.get("x-forwarded-host")).toBe("notes--preview.apps-run.example");
    expect(request.headers.get("x-casuro-signature")).toBe(
      appSignature(
        "preview-gateway-secret",
        "app_notes",
        request.headers.get("x-casuro-timestamp"),
        "GET",
        request.url,
        request.headers.get("x-casuro-visitor"),
      ),
    );
  });

  test("an address opened by a cookie gets it beside the app's own, which a visitor never sees or replaces", async () => {
    previewRoutes.notes = previewRoute({ trafficToken: null, trafficHeaders: { cookie: "_auth=port-token" } });
    const session = await cookieFor("app_notes", { ...visitor, role: "admin" }, NOW + 60_000, "preview");
    const headers = new Headers();
    headers.append("set-cookie", "_auth=port-token; Path=/");
    headers.append("set-cookie", "theme=dark; Path=/");
    appResponse = () => new Response("ok", { headers });
    const res = await gateway().fetch(
      new Request("https://notes--preview.apps-run.example/save", {
        method: "POST",
        headers: { cookie: `${session}; theme=light; _auth=forged`, origin: "https://notes--preview.apps-run.example" },
      }),
      env,
    );
    expect(res.status).toBe(200);
    expect(res.headers.getSetCookie().map((c) => c.split(";")[0])).toEqual(["theme=dark"]);
    const [{ request }] = appCalls();
    expect(request.headers.get("cookie")).toBe("_auth=port-token; theme=light");
    // Such an address refuses a write that names another site.
    expect(request.headers.get("origin")).toBeNull();
    expect(request.headers.get("e2b-traffic-access-token")).toBeNull();
  });

  test("traffic headers that make no sense are no route", async () => {
    for (const trafficHeaders of ["x", ["x"], { cookie: 3 }]) {
      previewRoutes.notes = previewRoute({ trafficHeaders });
      expect((await gateway().fetch(get("https://notes--preview.apps-run.example/"), env)).status).toBeGreaterThanOrEqual(500);
    }
    expect(appCalls()).toHaveLength(0);
  });

  test("the live space sends no traffic token, and a visitor's own is dropped", async () => {
    await gateway().fetch(
      get("https://notes.apps-run.example/", { cookie: await cookieFor("app_notes"), "e2b-traffic-access-token": "forged" }),
      env,
    );
    expect(appCalls()[0].request.headers.get("e2b-traffic-access-token")).toBeNull();
    const lookup = calls.find((c) => c.url.pathname === "/api/micro-apps/route");
    expect(lookup.url.searchParams.has("space")).toBe(false);
  });

  test("a preview with no sandbox is 404, and a live answer on the preview lookup is refused", async () => {
    previewRoutes.notes = previewRoute({ status: "draft", origin: null });
    expect((await gateway().fetch(get("https://notes--preview.apps-run.example/"), env)).status).toBe(404);
    previewRoutes.notes = route(); // no space: "preview"
    const res = await gateway().fetch(
      get("https://notes--preview.apps-run.example/", { cookie: await cookieFor("app_notes", visitor, NOW + 60_000, "preview") }),
      env,
    );
    expect(res.status).toBe(502);
    expect(appCalls()).toHaveLength(0);
  });

  test("nothing of a preview is cached: its files change under the same names", async () => {
    appResponse = () =>
      new Response("body{}", {
        status: 200,
        headers: { "content-type": "text/css", "cache-control": "public, max-age=14400", expires: "Thu, 01 Jan 2099 00:00:00 GMT" },
      });
    const cookie = await cookieFor("app_notes", visitor, NOW + 60_000, "preview");
    const res = await gateway().fetch(get("https://notes--preview.apps-run.example/_next/static/chunks/globals.css", { cookie }), env);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("expires")).toBeNull();
    expect(appCalls()[0].request.cache).toBe("no-store");

    // A live app's files are named by their contents and keep the app's own caching.
    calls = [];
    const live = await gateway().fetch(
      get("https://notes.apps-run.example/_next/static/chunks/globals.css", { cookie: await cookieFor("app_notes") }),
      env,
    );
    expect(live.headers.get("cache-control")).toBe("public, max-age=14400");
    expect(appCalls()[0].request.cache).not.toBe("no-store");

    // A preview's page is not kept either, and never asks the browser to
    // clear its cache: Chrome holds the page for seconds while it does.
    appResponse = () => new Response("<html></html>", { status: 200, headers: { "content-type": "text/html; charset=utf-8" } });
    const page = await gateway().fetch(get("https://notes--preview.apps-run.example/", { cookie }), env);
    expect(page.headers.get("cache-control")).toBe("no-store");
    expect(page.headers.get("clear-site-data")).toBeNull();
  });

  test("a preview whose sandbox has stopped says it is asleep", async () => {
    appResponse = () => new Response('{"message":"The sandbox was not found","code":502}', { status: 502 });
    const res = await gateway().fetch(
      get("https://notes--preview.apps-run.example/", { cookie: await cookieFor("app_notes", visitor, NOW + 60_000, "preview") }),
      env,
    );
    expect(res.status).toBe(502);
    expect(await res.text()).toContain("The preview is asleep");
  });

  test("a cached preview route naming a stopped sandbox is forgotten and the new one is reached", async () => {
    const cached = createGateway({ routeCache: memoryRouteCache(30_000, () => NOW), now: () => NOW });
    const cookie = await cookieFor("app_notes", visitor, NOW + 60_000, "preview");
    // The first request caches the route to the sandbox that was running.
    expect((await cached.fetch(get("https://notes--preview.apps-run.example/", { cookie }), env)).status).toBe(200);
    // The sandbox stops; the builder page wakes a new one, at a new origin.
    previewRoutes.notes = previewRoute({ origin: WOKEN_ORIGIN });
    appResponse = (request) =>
      new URL(request.url).origin === PREVIEW_ORIGIN
        ? new Response('{"message":"The sandbox was not found","code":502}', { status: 502 })
        : new Response("hello from the new sandbox", { status: 200 });
    const res = await cached.fetch(get("https://notes--preview.apps-run.example/", { cookie }), env);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("hello from the new sandbox");
    // And the next request goes straight there.
    calls = [];
    expect((await cached.fetch(get("https://notes--preview.apps-run.example/", { cookie }), env)).status).toBe(200);
    expect(appCalls().map((c) => c.url.origin)).toEqual([WOKEN_ORIGIN]);
  });

  test("a write to a stopped sandbox is not sent twice, but the stale route is forgotten", async () => {
    const cached = createGateway({ routeCache: memoryRouteCache(30_000, () => NOW), now: () => NOW });
    const cookie = await cookieFor("app_notes", visitor, NOW + 60_000, "preview");
    await cached.fetch(get("https://notes--preview.apps-run.example/", { cookie }), env);
    previewRoutes.notes = previewRoute({ origin: WOKEN_ORIGIN });
    appResponse = (request) =>
      new URL(request.url).origin === PREVIEW_ORIGIN
        ? new Response("gone", { status: 502 })
        : new Response("ok", { status: 200 });
    calls = [];
    const post = get("https://notes--preview.apps-run.example/", { cookie, origin: "https://notes--preview.apps-run.example" }, { method: "POST", body: "x" });
    const res = await cached.fetch(post, env);
    expect(res.status).toBe(502);
    expect(await res.text()).toContain("The preview is asleep");
    expect(appCalls()).toHaveLength(1);
    expect((await cached.fetch(get("https://notes--preview.apps-run.example/", { cookie }), env)).status).toBe(200);
  });

  test("the preview is private whatever the route says", async () => {
    previewRoutes.notes = previewRoute({ visibility: "public" });
    const res = await gateway().fetch(get("https://notes--preview.apps-run.example/"), env);
    expect(res.status).toBe(302);
    expect(appCalls()).toHaveLength(0);
  });

  test("live and preview routes are cached apart", async () => {
    const g = createGateway({ routeCache: memoryRouteCache(30_000, () => NOW), now: () => NOW });
    await g.fetch(get("https://notes.apps-run.example/", { cookie: await cookieFor("app_notes") }), env);
    await g.fetch(
      get("https://notes--preview.apps-run.example/", { cookie: await cookieFor("app_notes", visitor, NOW + 60_000, "preview") }),
      env,
    );
    const [live, preview] = appCalls();
    expect(live.url.origin).toBe(ORIGIN);
    expect(preview.url.origin).toBe(PREVIEW_ORIGIN);
  });

  test("a cookie of one space is refused on the other", async () => {
    const live = await cookieFor("app_notes");
    const preview = await cookieFor("app_notes", visitor, NOW + 60_000, "preview");
    const onPreview = await gateway().fetch(get("https://notes--preview.apps-run.example/", { cookie: live }), env);
    expect(onPreview.status).toBe(302);
    const onLive = await gateway().fetch(get("https://notes.apps-run.example/", { cookie: preview }), env);
    expect(onLive.status).toBe(302);
    expect(appCalls()).toHaveLength(0);
    // A cookie from before spaces were named is refused too.
    const old = await signSession({ appId: "app_notes", visitor, exp: NOW + 60_000 }, env.MICRO_APPS_COOKIE_SECRET);
    expect(await readSession(old, { appId: "app_notes", space: "live", secret: env.MICRO_APPS_COOKIE_SECRET, now: NOW })).toBeNull();
  });

  test("sign-in on the preview: partitioned cookies, space=preview, its own host", async () => {
    const start = await gateway().fetch(get("https://notes--preview.apps-run.example/board"), env);
    expect(start.status).toBe(302);
    const open = new URL(start.headers.get("location"));
    expect(open.origin + open.pathname).toBe("https://casuro.ai/apps/open/notes");
    expect(open.searchParams.get("space")).toBe("preview");
    expect(open.searchParams.get("return")).toBe("https://notes--preview.apps-run.example/board");
    const state = open.searchParams.get("state");
    const setState = start.headers.getSetCookie()[0];
    expect(setState).toStartWith(`${STATE_COOKIE_NAME}=${state};`);
    for (const attr of ["SameSite=None", "Secure", "Partitioned", "HttpOnly", "Path=/"]) expect(setState).toContain(attr);

    redeem["preview-code"] = { visitor: { ...visitor, role: "admin" }, space: "preview", state };
    const back = encodeURIComponent("https://notes--preview.apps-run.example/board");
    const res = await gateway().fetch(
      get(`https://notes--preview.apps-run.example/_casuro/callback?code=preview-code&return=${back}`, {
        cookie: `${STATE_COOKIE_NAME}=${state}`,
      }),
      env,
    );
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("https://notes--preview.apps-run.example/board");
    const session = res.headers.getSetCookie().find((c) => c.startsWith(`${COOKIE_NAME}=`));
    for (const attr of ["SameSite=None", "Secure", "Partitioned", "HttpOnly", "Path=/", "Max-Age=43200"]) {
      expect(session).toContain(attr);
    }
    // __Host-: no Domain, so the browser keeps it to notes--preview.apps-run.example
    // and it can neither overwrite nor be overwritten by the live host's.
    expect(session).not.toMatch(/domain/i);
    expect(COOKIE_NAME.startsWith("__Host-")).toBe(true);
    expect(STATE_COOKIE_NAME.startsWith("__Host-")).toBe(true);
    const value = session.split(";")[0].slice(COOKIE_NAME.length + 1);
    expect(
      await readSession(value, { appId: "app_notes", space: "preview", secret: env.MICRO_APPS_COOKIE_SECRET, now: NOW }),
    ).toEqual({ ...visitor, role: "admin" });
    const redeemCall = calls.find((c) => c.url.pathname === "/api/micro-apps/handoff.redeem");
    expect(JSON.parse(redeemCall.body)).toEqual({ slug: "notes", space: "preview", code: "preview-code", state });
    const cleared = res.headers.getSetCookie().find((c) => c.startsWith(`${STATE_COOKIE_NAME}=`));
    expect(cleared).toContain("Max-Age=0");
    expect(cleared).toContain("Partitioned");
  });

  test("a live code is refused on the preview host", async () => {
    const res = await gateway().fetch(
      get("https://notes--preview.apps-run.example/_casuro/callback?code=good-code", { cookie: stateCookie }),
      env,
    );
    expect(res.status).toBe(400);
    expect(res.headers.getSetCookie().some((c) => c.startsWith(`${COOKIE_NAME}=`))).toBe(false);
  });

  test("signout on the preview clears the partitioned cookie", async () => {
    const res = await gateway().fetch(get("https://notes--preview.apps-run.example/_casuro/signout"), env);
    const cleared = res.headers.get("set-cookie");
    expect(cleared).toContain(`${COOKIE_NAME}=; Max-Age=0`);
    expect(cleared).toContain("Partitioned");
    expect(await res.text()).toContain("https://notes--preview.apps-run.example/");
  });

  test("the app's own cookies on the preview get the framed attributes", async () => {
    appResponse = () =>
      new Response("ok", {
        headers: [
          ["set-cookie", "app_session=xyz; Path=/; SameSite=Lax; HttpOnly"],
          ["set-cookie", `${STATE_COOKIE_NAME}=planted; Path=/; Secure`],
        ],
      });
    const res = await gateway().fetch(
      get("https://notes--preview.apps-run.example/", { cookie: await cookieFor("app_notes", visitor, NOW + 60_000, "preview") }),
      env,
    );
    expect(res.headers.getSetCookie()).toEqual(["app_session=xyz; Path=/; HttpOnly; Secure; SameSite=None; Partitioned"]);
  });
});

describe("sign-in is bound to the browser", () => {
  test("a state already held is carried, not replaced", async () => {
    const res = await gateway().fetch(get("https://notes.apps-run.example/", { cookie: stateCookie }), env);
    const open = new URL(res.headers.get("location"));
    expect(open.searchParams.get("state")).toBe(STATE);
    expect(res.headers.getSetCookie()[0]).toStartWith(`${STATE_COOKIE_NAME}=${STATE};`);
  });

  test("a malformed state cookie is replaced with a fresh one", async () => {
    const res = await gateway().fetch(get("https://notes.apps-run.example/", { cookie: `${STATE_COOKIE_NAME}=short` }), env);
    const state = new URL(res.headers.get("location")).searchParams.get("state");
    expect(state).not.toBe("short");
    expect(state).toMatch(/^[A-Za-z0-9_-]{22}$/);
  });

  test("two sign-ins get different states", async () => {
    const a = await gateway().fetch(get("https://notes.apps-run.example/"), env);
    const b = await gateway().fetch(get("https://notes.apps-run.example/"), env);
    expect(new URL(a.headers.get("location")).searchParams.get("state")).not.toBe(
      new URL(b.headers.get("location")).searchParams.get("state"),
    );
  });

  test("a callback without the state cookie is refused without asking the platform", async () => {
    const res = await gateway().fetch(get("https://notes.apps-run.example/_casuro/callback?code=good-code"), env);
    expect(res.status).toBe(400);
    expect(res.headers.getSetCookie().some((c) => c.startsWith(`${COOKIE_NAME}=`))).toBe(false);
    expect(calls.some((c) => c.url.pathname === "/api/micro-apps/handoff.redeem")).toBe(false);
    // The retry starts at the app, so the gateway sets a state again.
    expect(await res.text()).toContain('href="https://notes.apps-run.example/"');
  });

  test("a different state is refused, and the state cookie is cleared", async () => {
    const res = await gateway().fetch(
      get("https://notes.apps-run.example/_casuro/callback?code=good-code", { cookie: `${STATE_COOKIE_NAME}=BBBBBBBBBBBBBBBBBBBBBB` }),
      env,
    );
    expect(res.status).toBe(400);
    const setCookies = res.headers.getSetCookie();
    expect(setCookies.some((c) => c.startsWith(`${COOKIE_NAME}=`))).toBe(false);
    expect(setCookies.find((c) => c.startsWith(`${STATE_COOKIE_NAME}=`))).toContain("Max-Age=0");
    const redeemCall = calls.find((c) => c.url.pathname === "/api/micro-apps/handoff.redeem");
    expect(JSON.parse(redeemCall.body).state).toBe("BBBBBBBBBBBBBBBBBBBBBB");
  });

  test("the state cookie never reaches the app, and the app cannot set it", async () => {
    appResponse = () =>
      new Response("ok", { headers: [["set-cookie", `${STATE_COOKIE_NAME}=planted; Path=/; Secure; HttpOnly`]] });
    const res = await gateway().fetch(
      get("https://notes.apps-run.example/", { cookie: `${stateCookie}; theme=dark; ${await cookieFor("app_notes")}` }),
      env,
    );
    expect(appCalls()[0].request.headers.get("cookie")).toBe("theme=dark");
    expect(res.headers.getSetCookie()).toEqual([]);
  });
});

describe("cross-site writes are refused", () => {
  const post = async (headers, method = "POST", host = "notes.apps-run.example") =>
    gateway().fetch(
      get(`https://${host}/items`, { cookie: await cookieFor("app_notes"), ...headers }, { method, body: "{}" }),
      env,
    );

  test("cross-site and same-site writes are 403 by Sec-Fetch-Site", async () => {
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      for (const site of ["cross-site", "same-site", "none"]) {
        const res = await post({ "sec-fetch-site": site, origin: "https://notes.apps-run.example" }, method);
        expect(res.status).toBe(403);
      }
    }
    expect(appCalls()).toHaveLength(0);
  });

  test("without Sec-Fetch-Site, another Origin is 403", async () => {
    for (const origin of ["https://other.apps-run.example", "https://notes--preview.apps-run.example", "null", "http://notes.apps-run.example"]) {
      expect((await post({ origin })).status).toBe(403);
    }
    expect(appCalls()).toHaveLength(0);
  });

  test("same-origin writes are allowed", async () => {
    expect((await post({ "sec-fetch-site": "same-origin", origin: "https://other.apps-run.example" })).status).toBe(200);
    expect((await post({ origin: "https://notes.apps-run.example" })).status).toBe(200);
    // Neither header: not a browser's cross-site request.
    expect((await post({})).status).toBe(200);
    expect(appCalls()).toHaveLength(3);
  });

  test("the preview host is its own origin", async () => {
    const cookie = await cookieFor("app_notes", visitor, NOW + 60_000, "preview");
    const res = await gateway().fetch(
      get("https://notes--preview.apps-run.example/items", { cookie, origin: "https://notes--preview.apps-run.example" }, { method: "POST", body: "{}" }),
      env,
    );
    expect(res.status).toBe(200);
    expect((await post({ origin: "https://notes.apps-run.example" }, "POST", "notes--preview.apps-run.example")).status).toBe(403);
  });

  test("GET and HEAD from anywhere are allowed", async () => {
    for (const method of ["GET", "HEAD"]) {
      const res = await gateway().fetch(
        get("https://notes.apps-run.example/items", {
          cookie: await cookieFor("app_notes"),
          "sec-fetch-site": "cross-site",
          origin: "https://evil.com",
        }, { method }),
        env,
      );
      expect(res.status).toBe(200);
    }
  });
});

describe("public apps", () => {
  const page = (html = "<html><body><h1>Hello</h1></body></html>") => () =>
    new Response(html, { status: 200, headers: { "content-type": "text/html; charset=utf-8" } });
  const limiter = (allow) => ({ limit: async () => ({ success: allow }) });
  const humanEnv = { ...env, TURNSTILE_SITE_KEY: "site-key", TURNSTILE_SECRET: "turnstile-secret" };

  test("anyone opens a public app; and a stranger gets the human check", async () => {
    routes.notes = route({ visibility: "public" });
    appResponse = page();
    const res = await gateway().fetch(get("https://notes.apps-run.example/"), humanEnv);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain("challenges.cloudflare.com/turnstile");
    // The script the gateway adds is valid JavaScript: every "<" in it is
    // escaped, so one in its own code would break it and the mark with it.
    const script = html.match(/<script data-casuro>([\s\S]*?)<\/script>/)[1];
    expect(() => new Function(script)).not.toThrow();
    // Not a page: passed as it is.
    appResponse = () => Response.json({ ok: true });
    expect(await (await gateway().fetch(get("https://notes.apps-run.example/api"), humanEnv)).json()).toEqual({ ok: true });
  });

  test("a signed-in member of a public app gets no human check, nor does anyone in a private app", async () => {
    routes.notes = route({ visibility: "public" });
    appResponse = page();
    const member = await (await gateway().fetch(get("https://notes.apps-run.example/", { cookie: await cookieFor("app_notes") }), humanEnv)).text();
    expect(member).toContain("<h1>Hello</h1>");
    expect(member).not.toContain("turnstile");
    routes.notes = route();
    const priv = await (await gateway().fetch(get("https://notes.apps-run.example/", { cookie: await cookieFor("app_notes") }), humanEnv)).text();
    expect(priv).not.toContain("data-casuro");
  });

  test("a stranger's change needs the human check: refused without it, taken with it", async () => {
    routes.notes = route({ visibility: "public" });
    const post = (headers = {}) =>
      get("https://notes.apps-run.example/join", { origin: "https://notes.apps-run.example", ...headers }, { method: "POST", body: "x" });
    expect((await gateway().fetch(post(), humanEnv)).status).toBe(403);
    expect(appCalls()).toHaveLength(0);

    // Turnstile says no, then yes.
    const human = (token) =>
      gateway().fetch(
        get("https://notes.apps-run.example/_casuro/human", { origin: "https://notes.apps-run.example", "content-type": "application/json" }, { method: "POST", body: JSON.stringify({ token }) }),
        humanEnv,
      );
    expect((await human("a-bot")).status).toBe(403);
    const yes = await human("a-real-person");
    expect(yes.status).toBe(204);
    const cookie = yes.headers.get("set-cookie").split(";")[0];
    expect(cookie).toStartWith("__Host-casuro_human=");

    const taken = await gateway().fetch(post({ cookie }), humanEnv);
    expect(taken.status).toBe(200);
    // The app never sees Casuro's cookie.
    expect(appCalls()[0].request.headers.get("cookie")).toBeNull();
    // Without Turnstile set up (local development), changes are not checked.
    calls = [];
    expect((await gateway().fetch(post(), env)).status).toBe(200);
  });

  test("a stranger over the limit is told to wait; a member is not limited", async () => {
    routes.notes = route({ visibility: "public" });
    appResponse = page();
    const limited = { ...env, ANON_REQUESTS: limiter(false) };
    expect((await gateway().fetch(get("https://notes.apps-run.example/"), limited)).status).toBe(429);
    expect((await gateway().fetch(get("https://notes.apps-run.example/", { cookie: await cookieFor("app_notes") }), limited)).status).toBe(200);
    const changes = { ...env, ANON_CHANGES: limiter(false) };
    expect((await gateway().fetch(get("https://notes.apps-run.example/"), changes)).status).toBe(200);
    const post = get("https://notes.apps-run.example/join", { origin: "https://notes.apps-run.example" }, { method: "POST", body: "x" });
    expect((await gateway().fetch(post, changes)).status).toBe(429);
  });

  test("members of a public app sign in from /_casuro/sign-in, back to where they were", async () => {
    routes.notes = route({ visibility: "public" });
    const res = await gateway().fetch(get("https://notes.apps-run.example/_casuro/sign-in?return=/admin"), env);
    expect(res.status).toBe(302);
    const to = new URL(res.headers.get("location"));
    expect(to.origin).toBe(env.CASURO_WEB_URL);
    expect(to.searchParams.get("return")).toBe("https://notes.apps-run.example/admin");
    // Somewhere else is not a return address.
    const away = new URL((await gateway().fetch(get("https://notes.apps-run.example/_casuro/sign-in?return=//evil.test/x"), env)).headers.get("location"));
    expect(away.searchParams.get("return")).toBe("https://notes.apps-run.example/");
  });

  test("a report goes to the platform; a taken-down app says so to everyone", async () => {
    routes.notes = route({ visibility: "public" });
    expect(await (await gateway().fetch(get("https://notes.apps-run.example/_casuro/report"), env)).text()).toContain("Report this app");
    const sent = await gateway().fetch(
      get(
        "https://notes.apps-run.example/_casuro/report",
        { origin: "https://notes.apps-run.example", "content-type": "application/x-www-form-urlencoded" },
        { method: "POST", body: "reason=phishing&details=Asks+for+my+bank+password&contact=" },
      ),
      env,
    );
    expect(sent.status).toBe(200);
    expect(reports).toEqual([{ slug: "notes", reason: "phishing", details: "Asks for my bank password", contact: "" }]);

    routes.notes = route({ visibility: "public", takenDown: true });
    const down = await gateway().fetch(get("https://notes.apps-run.example/", { cookie: await cookieFor("app_notes") }), env);
    expect(down.status).toBe(451);
    expect(appCalls()).toHaveLength(0);
    // Still reportable.
    expect((await gateway().fetch(get("https://notes.apps-run.example/_casuro/report"), env)).status).toBe(200);
  });
});

describe("the builder's preview says where it is", () => {
  const html = () => new Response("<html><head><title>x</title></head><body><h1>Hi</h1></body></html>", { headers: { "content-type": "text/html" } });

  test("a preview page carries the script, speaking to Mates' origin only; a live page and other files do not", async () => {
    const cookie = await cookieFor("app_notes", { ...visitor, role: "admin" }, NOW + 60_000, "preview");
    appResponse = html;
    const page = await (await gateway().fetch(get("https://notes--preview.apps-run.example/guests", { cookie }), env)).text();
    expect(page).toContain("data-casuro-preview");
    expect(page).toContain(JSON.stringify(new URL(env.CASURO_WEB_URL).origin));
    expect(page.indexOf("data-casuro-preview")).toBeLessThan(page.indexOf("</head>"));
    // It only reports: it takes no commands and moves nothing itself.
    expect(page).toContain("canBack:!!(n&&n.canGoBack)");
    expect(page).not.toContain('addEventListener("message"');
    expect(page).not.toContain("history.back");

    appResponse = () => Response.json({ ok: true });
    expect(await (await gateway().fetch(get("https://notes--preview.apps-run.example/api", { cookie }), env)).json()).toEqual({ ok: true });

    appResponse = html;
    const live = await (await gateway().fetch(get("https://notes.apps-run.example/", { cookie: await cookieFor("app_notes") }), env)).text();
    expect(live).not.toContain("data-casuro-preview");
  });
});

describe("a preview's dev server takes its own pages' dev requests", () => {
  test("the live-update socket goes on as a local request, without a cache mode; other paths are untouched", async () => {
    const cookie = await cookieFor("app_notes", { ...visitor, role: "admin" }, NOW + 60_000, "preview");
    const own = "https://notes--preview.apps-run.example";
    await gateway().fetch(get(`${own}/_next/webpack-hmr?id=1`, { cookie, origin: own, upgrade: "websocket" }), env);
    expect(appCalls()[0].request.headers.get("origin")).toBe("http://localhost:3000");
    expect(appCalls()[0].request.cache).not.toBe("no-store");

    // The app's own routes keep the real origin (Server Actions check it).
    calls = [];
    await gateway().fetch(get(`${own}/admin`, { cookie, origin: own }, { method: "POST", body: "x" }), env);
    expect(appCalls()[0].request.headers.get("origin")).toBe(own);

    // A live app is not a dev server.
    calls = [];
    await gateway().fetch(get("https://notes.apps-run.example/_next/static/x.js", { cookie: await cookieFor("app_notes"), origin: "https://notes.apps-run.example" }), env);
    expect(appCalls()[0].request.headers.get("origin")).toBe("https://notes.apps-run.example");
  });
});

test("another page's WebSocket does not reach an app with its visitor's cookie", async () => {
  // Every app's page is on the same site, so the browser sends the cookie; a WebSocket is a GET and follows no CORS.
  const socket = async (host, space, path, origin) => {
    calls = [];
    const cookie = await cookieFor("app_notes", { ...visitor, role: "admin" }, NOW + 60_000, space);
    const { status } = await gateway().fetch(get(`https://${host}${path}`, { cookie, upgrade: "WebSocket", ...(origin ? { origin } : {}) }), env);
    return [status, appCalls().length];
  };
  for (const [host, space] of [["notes.apps-run.example", "live"], ["notes--preview.apps-run.example", "preview"]]) {
    for (const path of ["/live", "/_next/webpack-hmr"]) {
      for (const origin of ["https://other.apps-run.example", "https://evil.example", "null"]) expect([host, path, origin, await socket(host, space, path, origin)]).toEqual([host, path, origin, [403, 0]]);
      expect((await socket(host, space, path, `https://${host}`))[1]).toBe(1);
      expect((await socket(host, space, path))[1]).toBe(1); // no browser
    }
  }
});

describe("webhook routes", () => {
  const HOOK = "/api/webhooks/ashby";
  const limiter = (allow, keys = []) => ({
    limit: async ({ key }) => {
      keys.push(key);
      return { success: allow };
    },
  });
  const humanEnv = { ...env, TURNSTILE_SITE_KEY: "site-key", TURNSTILE_SECRET: "turnstile-secret" };
  // As a sender posts: from a server, so no Origin and no browser headers;
  // a signature header of its own over the raw body.
  const body = '{"action":"jobPostingUpdate","data":{"id":"jp_1"}}';
  const call = (url, init = {}) =>
    get(url, { "content-type": "application/json", "ashby-signature": "sha256=abc123", ...(init.headers ?? {}) }, { method: "POST", body, ...init });

  test("a POST to a declared path reaches a private app with no sign-in, no visitor, its body and the sender's headers", async () => {
    routes.notes = route({ webhooks: [HOOK] });
    const res = await gateway().fetch(call(`https://notes.apps-run.example${HOOK}?attempt=1`), env);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("hello from the app");
    const [{ request, body: sent, url }] = appCalls();
    expect(sent).toBe(body);
    expect(url.search).toBe("?attempt=1");
    expect(request.headers.get("ashby-signature")).toBe("sha256=abc123");
    expect(request.headers.get("content-type")).toBe("application/json");
    expect(request.headers.get("x-casuro-visitor")).toBeNull();
    // Signed as a request with no visitor, which the app's proxy accepts.
    const timestamp = request.headers.get("x-casuro-timestamp");
    expect(request.headers.get("x-casuro-signature")).toBe(appSignature("app-gateway-secret", "app_notes", timestamp, "POST", request.url, null));
  });

  test("a forged visitor or Mates header from the sender never reaches the app", async () => {
    routes.notes = route({ webhooks: [HOOK] });
    await gateway().fetch(call(`https://notes.apps-run.example${HOOK}`, { headers: { "x-casuro-visitor": "forged", "x-casuro-verified-visitor": "forged", "x-casuro-anything": "x" } }), env);
    const { request } = appCalls()[0];
    expect(request.headers.get("x-casuro-visitor")).toBeNull();
    expect(request.headers.get("x-casuro-verified-visitor")).toBeNull();
    expect(request.headers.get("x-casuro-anything")).toBeNull();
  });

  test("a signed-in person's POST there also reaches the app with no visitor", async () => {
    routes.notes = route({ webhooks: [HOOK] });
    await gateway().fetch(call(`https://notes.apps-run.example${HOOK}`, { headers: { cookie: await cookieFor("app_notes") } }), env);
    const { request } = appCalls()[0];
    expect(request.headers.get("x-casuro-visitor")).toBeNull();
    expect(request.headers.get("cookie")).toBeNull();
  });

  test("any other method, a path not declared, or a near miss still asks for sign-in", async () => {
    routes.notes = route({ webhooks: [HOOK] });
    for (const req of [
      get(`https://notes.apps-run.example${HOOK}`),
      call(`https://notes.apps-run.example${HOOK}`, { method: "PUT" }),
      call("https://notes.apps-run.example/api/webhooks/stripe"),
      call(`https://notes.apps-run.example${HOOK}/`),
      call(`https://notes.apps-run.example${HOOK.toUpperCase()}`),
      call("https://notes.apps-run.example/api/webhooks/%61shby"),
    ]) {
      const res = await gateway().fetch(req, env);
      expect(res.status).toBe(302);
      expect(new URL(res.headers.get("location")).origin).toBe(env.CASURO_WEB_URL);
    }
    expect(appCalls()).toHaveLength(0);
  });

  test("on a public app: no human check, not counted against the anonymous limits, and its answer is not decorated", async () => {
    routes.notes = route({ visibility: "public", webhooks: [HOOK] });
    appResponse = () => new Response("<html><body>ok</body></html>", { headers: { "content-type": "text/html" } });
    const strict = { ...humanEnv, ANON_REQUESTS: limiter(false), ANON_CHANGES: limiter(false) };
    const res = await gateway().fetch(call(`https://notes.apps-run.example${HOOK}`), strict);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("<html><body>ok</body></html>");
    // Any other stranger's change is still checked and limited.
    expect((await gateway().fetch(call("https://notes.apps-run.example/join"), strict)).status).toBe(429);
  });

  test("its own limit is per app and space, and over it the sender is told to wait", async () => {
    routes.notes = route({ webhooks: [HOOK] });
    const keys = [];
    expect((await gateway().fetch(call(`https://notes.apps-run.example${HOOK}`), { ...env, WEBHOOKS: limiter(true, keys) })).status).toBe(200);
    expect(keys).toEqual(["app_notes:live"]);
    const over = await gateway().fetch(call(`https://notes.apps-run.example${HOOK}`), { ...env, WEBHOOKS: limiter(false) });
    expect(over.status).toBe(429);
    expect(over.headers.get("retry-after")).toBe("60");
    expect(appCalls()).toHaveLength(1);
  });

  test("the preview takes it too, with E2B's traffic token, and its answer is not decorated", async () => {
    previewRoutes.notes = previewRoute({ webhooks: [HOOK] });
    appResponse = () => new Response("<html><body>ok</body></html>", { headers: { "content-type": "text/html" } });
    const keys = [];
    const res = await gateway().fetch(call(`https://notes--preview.apps-run.example${HOOK}`), { ...env, WEBHOOKS: limiter(true, keys) });
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("<html><body>ok</body></html>");
    expect(keys).toEqual(["app_notes:preview"]);
    const { request, url } = appCalls()[0];
    expect(url.origin).toBe(PREVIEW_ORIGIN);
    expect(request.headers.get("e2b-traffic-access-token")).toBe("e2b-traffic-token");
    expect(request.headers.get("x-casuro-visitor")).toBeNull();
    const timestamp = request.headers.get("x-casuro-timestamp");
    expect(request.headers.get("x-casuro-signature")).toBe(appSignature("preview-gateway-secret", "app_notes", timestamp, "POST", request.url, null));
    // A path the preview did not declare still needs its managers' sign-in.
    expect((await gateway().fetch(call("https://notes--preview.apps-run.example/api/other"), env)).status).toBe(302);
  });

  test("a paused, taken-down, deleted or draft app refuses it as it refuses everything", async () => {
    for (const [over, status] of [
      [{ status: "paused" }, 503],
      [{ takenDown: true }, 451],
      [{ status: "deleted" }, 404],
      [{ status: "draft" }, 404],
    ]) {
      routes.notes = route({ webhooks: [HOOK], ...over });
      expect((await gateway().fetch(call(`https://notes.apps-run.example${HOOK}`), env)).status).toBe(status);
    }
    expect(appCalls()).toHaveLength(0);
  });

  test("a machine that is gone is 502, and the call is not sent twice", async () => {
    routes.notes = route({ webhooks: [HOOK] });
    appResponse = () => new Response("bad gateway", { status: 502 });
    const res = await gateway().fetch(call(`https://notes.apps-run.example${HOOK}`), env);
    expect(res.status).toBe(502);
    expect(appCalls()).toHaveLength(1);
  });

  test("the gateway keeps only valid declared paths from the platform's answer", async () => {
    routes.notes = route({ webhooks: ["/api/ok", "/not-api", "/api/../admin", "/api/a?b=1", 7, "/api/ok", `/api/${"x".repeat(200)}`] });
    expect((await gateway().fetch(call("https://notes.apps-run.example/api/ok"), env)).status).toBe(200);
    for (const path of ["/not-api", "/admin"]) {
      expect((await gateway().fetch(call(`https://notes.apps-run.example${path}`), env)).status).toBe(302);
    }
    // An answer without the field (an older platform) opens nothing.
    routes.notes = route();
    expect((await gateway().fetch(call("https://notes.apps-run.example/api/ok"), env)).status).toBe(302);
  });
});
