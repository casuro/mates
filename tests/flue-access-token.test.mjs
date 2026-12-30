import { afterEach, expect, spyOn, test } from "bun:test";
import { requireAccessToken, tokenMatches } from "../apps/agents/flue/src/access.ts";

// Hono is apps/agents/flue's dependency, not the root's.
const { Hono } = await import("../apps/agents/flue/node_modules/hono/dist/index.js");

// The Flue server's routes start agent work that spends money and acts with
// people's logins. They used to run open whenever FLUE_ACCESS_TOKEN was
// unset; now a server without the token refuses them (apps/agents/flue/src/access.ts).

const PROTECTED = [
  ["POST", "/agents/mate/m1"],
  ["GET", "/agents/micro-app-builder/b1?view=history"],
  ["POST", "/jobs/detection-scorecard"],
  ["POST", "/jobs/micro-app-release"],
  ["POST", "/jobs/micro-app-preview"],
  ["POST", "/jobs/micro-app-preview-env"],
  ["POST", "/jobs/micro-app-stop"],
  ["POST", "/jobs/micro-app-launch-check"],
  ["POST", "/jobs/micro-app-github-push"],
  ["GET", "/runs/r1/steps"],
  ["GET", "/anything-else"],
];

// Telegram and Slack sign their own requests; their routes check that.
const WEBHOOKS = [
  ["POST", "/channels/telegram/webhook"],
  ["POST", "/channels/slack/webhook"],
];

// The app's own layout, with stand-ins for the agents and the webhooks: the
// middleware in front of everything, /health after it.
function server(token) {
  const reached = [];
  const app = new Hono();
  app.use("*", requireAccessToken(() => token));
  app.all("*", (c) => {
    if (c.req.path === "/health") return c.json({ ok: true });
    if (c.req.path.startsWith("/channels/")) return c.json({ webhook: true });
    reached.push(c.req.path);
    return c.json({ reached: true });
  });
  return { app, reached };
}

const call = (app, [method, path], headers = {}) =>
  app.request(path, { method, headers: { "content-type": "application/json", ...headers }, body: method === "POST" ? "{}" : undefined });

let errors;
afterEach(() => errors?.mockRestore());

for (const [label, token] of [["unset", undefined], ["empty", ""], ["blank", "   "]]) {
  test(`with FLUE_ACCESS_TOKEN ${label}, every protected route is refused and /health still answers`, async () => {
    errors = spyOn(console, "error").mockImplementation(() => {});
    const { app, reached } = server(token);
    for (const route of PROTECTED) {
      const res = await call(app, route, { authorization: "Bearer anything" });
      expect(res.status).toBe(503);
      expect(await res.json()).toEqual({ error: "not configured" });
      expect((await call(app, route)).status).toBe(503);
    }
    expect(reached).toEqual([]);
    expect((await call(app, ["GET", "/health"])).status).toBe(200);
    for (const route of WEBHOOKS) expect((await call(app, route)).status).toBe(200);
    // One line, naming the variable, however many requests are refused.
    expect(errors).toHaveBeenCalledTimes(1);
    expect(String(errors.mock.calls[0][0])).toContain("FLUE_ACCESS_TOKEN");
  });
}

test("with a token, a missing or wrong bearer is refused with 401", async () => {
  const { app, reached } = server("s3cret-token");
  for (const route of PROTECTED) {
    for (const authorization of [undefined, "", "Bearer", "Bearer ", "Bearer wrong", "Bearer s3cret-toke", "Bearer s3cret-token-and-more", "Basic s3cret-token", "s3cret-token"]) {
      const res = await call(app, route, authorization === undefined ? {} : { authorization });
      expect(res.status).toBe(401);
    }
  }
  expect(reached).toEqual([]);
  expect((await call(app, ["GET", "/health"])).status).toBe(200);
  for (const route of WEBHOOKS) expect((await call(app, route)).status).toBe(200);
});

test("with a token, the right bearer passes through", async () => {
  const { app, reached } = server("s3cret-token");
  for (const route of PROTECTED) {
    const res = await call(app, route, { authorization: "Bearer s3cret-token" });
    expect(res.status).toBe(200);
  }
  expect(reached).toEqual(PROTECTED.map(([, path]) => path.split("?")[0]));
  expect((await call(app, ["GET", "/runs/r1/steps"], { authorization: "bearer s3cret-token" })).status).toBe(200);
});

test("the server puts the check in front of every route it mounts", async () => {
  const source = await Bun.file(new URL("../apps/agents/flue/src/app.ts", import.meta.url)).text();
  const guard = source.indexOf('app.use("*", requireAccessToken());');
  expect(guard).toBeGreaterThan(-1);
  const firstRoute = source.search(/\bapp\.(get|post|put|patch|delete|all|route|on)\(/);
  expect(firstRoute).toBeGreaterThan(guard);
  expect(source.match(/\bapp\.use\(/g)).toHaveLength(1);
});

test("the comparison holds for values of different lengths", () => {
  expect(tokenMatches("abc", "abc")).toBe(true);
  expect(tokenMatches("abc", "abcd")).toBe(false);
  expect(tokenMatches("", "abc")).toBe(false);
});
