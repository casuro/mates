import { afterAll, beforeAll, expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { join, sep } from "node:path";
import { NextRequest } from "../apps/web/node_modules/next/server.js";
import { OPEN } from "../apps/web/src/lib/gate.ts";
import handler, { config } from "../apps/web/src/proxy.ts";

// A server of one's own shows nothing to whoever is not signed in. The
// pages and routes are read from the folder, so one added later is covered:
// it is closed until src/lib/gate.ts opens it, and this list says the same.

const WEB = join(import.meta.dir, "../apps/web");
const APP = join(WEB, "src/app");
const SITE = "https://mates.example";
const SESSION = "a".repeat(64);
const OVER = "b".repeat(64);

/** Answers by themselves without a session. Add one here only with its reason in src/lib/gate.ts. */
const OPENED = [
  "/.well-known/mates.json",
  "/api/lesson/x",
  "/api/lesson/x/picture",
  "/api/mate/x/picture",
  "/api/mates/plugins/x/callback",
  "/api/mates/plugins/x/connect",
  "/api/session",
  "/api/session/first",
  "/api/session/join",
  "/api/session/mac",
  "/api/session/new-password",
  "/api/session/provider",
  "/api/session/return",
  "/health",
  "/join/x",
  "/lesson/x",
  "/mate/x",
  "/mcp/agents",
  "/new-password/x",
  "/sign-in",
  "/sign-in/mac",
  "/sign-up",
];
/** Not there at all on a server without accounts (lib/owner-sign-in/server.ts): 404 for everyone. */
const ABSENT = /^\/mcp(\/dots)?$|^\/\.well-known\/oauth-|^\/(api\/)?auth\/(invitation|organization)(\/|$)/;

const files = readdirSync(APP, { recursive: true }).map((file) => file.split(sep).join("/"));
const addresses = files
  .filter((file) => /(^|\/)(page|route)\.tsx?$/.test(file))
  .map((file) => ({
    route: /route\.tsx?$/.test(file),
    path: `/${file.split("/").slice(0, -1).filter((part) => !/^\(.*\)$/.test(part)).map((part) => part.replace(/^\[.*\]$/, "x")).join("/")}`,
  }));

const realFetch = globalThis.fetch, realUrl = process.env.NEXT_PUBLIC_CONVEX_URL;
let down = false;
beforeAll(() => {
  process.env.NEXT_PUBLIC_CONVEX_URL = "https://stand-in.convex.cloud";
  globalThis.fetch = async (_url, init) => {
    if (down) throw new Error("no connection");
    const { path, args } = JSON.parse(init.body);
    expect(path).toBe("ownerSession:token");
    const good = args[0].session === SESSION;
    return Response.json({ status: "success", logLines: [], value: good ? { token: "t", expiresAt: Date.now() + 3_600_000, user: { id: "owner", firstName: "Noor", email: "noor@example.com" } } : null });
  };
});
afterAll(() => {
  globalThis.fetch = realFetch;
  if (realUrl === undefined) delete process.env.NEXT_PUBLIC_CONVEX_URL; else process.env.NEXT_PUBLIC_CONVEX_URL = realUrl;
});

const matcher = new RegExp(`^${config.matcher[0]}$`);
/** What a request meets: null when the proxy lets it through or does not see it. */
async function ask(path, { headers = {}, method = "GET" } = {}) {
  if (!matcher.test(path.split("?")[0])) return null;
  const response = await handler(new NextRequest(`${SITE}${path}`, { headers, method }), {});
  return response.headers.get("x-middleware-next") ? null : response;
}

test("the app folder was read", () => {
  expect(addresses.length).toBeGreaterThan(30);
  expect(addresses.map((a) => a.path)).toContain("/api/models");
});

test("without a session only the named addresses answer", async () => {
  const through = [];
  for (const { path, route } of addresses) {
    const met = await ask(path);
    if (!met) { through.push(path); continue; }
    if (ABSENT.test(path)) expect([path, met.status]).toEqual([path, 404]);
    else if (route) expect([path, met.status]).toEqual([path, 401]);
    else {
      expect([path, met.status]).toEqual([path, 303]);
      expect(met.headers.get("location")).toBe(path === "/" ? `${SITE}/sign-in` : `${SITE}/sign-in?return_to=${encodeURIComponent(path)}`);
    }
  }
  expect(through.sort()).toEqual(OPENED);
});

test("every open address is one that exists, and says why", () => {
  for (const { path, why } of OPEN) {
    expect(addresses.some((a) => path.test(a.path))).toBe(true);
    expect(why.length).toBeGreaterThan(8);
  }
});

test("a page or route nobody has thought of is closed", async () => {
  expect((await ask("/new-page")).status).toBe(303);
  expect((await ask("/api/new-route")).status).toBe(401);
  expect((await ask("/api/new-route", { method: "POST" })).status).toBe(401);
  // An ending does not make a page a file, nor does an open address open what lies below or beside it.
  for (const path of ["/mates/x.css", "/apps/x.png", "/sign-in/more", "/sign-info", "/healthy", "/health/more"]) expect([path, (await ask(path))?.status]).toEqual([path, 303]);
  for (const path of ["/api/models.json", "/api/sessions", "/mcp/agents/x", "/api/mates/plugins/x/connect/y"]) expect([path, (await ask(path))?.status]).toEqual([path, 401]);
});

test("the way back keeps the address asked for, without Next's own part of it", async () => {
  const met = await ask("/apps?tab=mine&_rsc=1abc");
  expect(new URL(met.headers.get("location")).searchParams.get("return_to")).toBe("/apps?tab=mine");
});

test("a session opens them all: a browser's cookie or the Mac app's header", async () => {
  for (const headers of [{ cookie: `mates_session=${SESSION}` }, { authorization: `Bearer ${SESSION}` }])
    for (const path of ["/", "/apps", "/settings/models", "/api/models", "/api/flue/mates/x"]) expect(await ask(path, { headers })).toBeNull();
});

test("one that is over, made up or cannot be checked does not", async () => {
  expect((await ask("/apps", { headers: { cookie: `mates_session=${OVER}` } })).status).toBe(303);
  expect((await ask("/api/models", { headers: { cookie: "mates_session=1" } })).status).toBe(401);
  down = true;
  const headers = { cookie: `mates_session=${"c".repeat(64)}` };
  expect((await ask("/apps", { headers })).status).toBe(503);
  expect((await ask("/api/models", { headers })).status).toBe(503);
  down = false;
});

test("the files a browser needs for the sign-in page are served, and are what public/ holds", async () => {
  const entries = readdirSync(join(WEB, "public"), { withFileTypes: true }).filter((entry) => !entry.name.startsWith("."));
  for (const entry of entries) expect([entry.name, await ask(entry.isDirectory() ? `/${entry.name}/x.png` : `/${entry.name}`)]).toEqual([entry.name, null]);
  for (const path of ["/_next/static/x.js", "/robots.txt", "/manifest.json", "/apple-icon.png"]) expect(await ask(path)).toBeNull();
  // Nothing of the app is under a name the proxy does not look at.
  for (const { path } of addresses) expect(path === "/health" || matcher.test(path)).toBe(true);
});

test("without a session the gate opens a shared lesson's page and its JSON, and nothing beside them", () => {
  const opened = (path) => OPEN.some((open) => open.path.test(path));
  for (const path of ["/lesson/abc", "/api/lesson/abc"]) expect([path, opened(path)]).toEqual([path, true]);
  for (const path of ["/lesson", "/lesson/", "/lessons/abc", "/lesson/abc/edit", "/x/lesson/abc", "/api/lesson", "/api/lesson/", "/api/lessons/abc", "/api/lesson/abc/edit"]) expect([path, opened(path)]).toEqual([path, false]);
});

test("without a session the gate opens a shared mate's page, and nothing beside it", () => {
  const opened = (path) => OPEN.some((open) => open.path.test(path));
  expect(opened("/mate/abc")).toBe(true);
  for (const path of ["/mate", "/mate/", "/mate/abc/add", "/mates", "/mates/abc", "/x/mate/abc", "/api/mate/abc"]) expect([path, opened(path)]).toEqual([path, false]);
});

test("without a session the gate opens a shared mate's and lesson's picture, and nothing beside them", () => {
  const opened = (path) => OPEN.some((open) => open.path.test(path));
  for (const path of ["/api/mate/abc/picture", "/api/lesson/abc/picture"]) expect([path, opened(path)]).toEqual([path, true]);
  for (const path of ["/api/mate/abc/picture/x", "/api/lesson/abc/picture/x", "/api/mates/picture"]) expect([path, opened(path)]).toEqual([path, false]);
});
