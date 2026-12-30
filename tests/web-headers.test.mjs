import { afterEach, beforeAll, expect, test } from "bun:test";
import { matchHas } from "../apps/web/node_modules/next/dist/shared/lib/router/utils/prepare-destination.js";
import nextConfig from "../apps/web/next.config.ts";
import { GET } from "../apps/web/src/app/api/favicon/route.ts";

// What every answer of the web app carries (next.config.ts), matched as Next
// matches it: no other site may frame it or read it, and only a request that
// came over https is told to stay there.

const realFetch = globalThis.fetch;
afterEach(() => void (globalThis.fetch = realFetch));

let rules;
beforeAll(async () => { rules = await nextConfig.headers(); });
/** Of two rules that say the same header, Next keeps the later one. */
const sent = (headers = {}, path = "/") =>
  new Map(rules.filter(({ source, has }) => (source === "/(.*)" || source === path) && matchHas({ headers }, {}, has)).flatMap((rule) => rule.headers.map(({ key, value }) => [key.toLowerCase(), value])));

test("every page and route", () => {
  const headers = sent();
  expect(headers.get("content-security-policy")).toBe("frame-ancestors 'self'");
  expect(headers.get("x-frame-options")).toBe("SAMEORIGIN");
  expect(headers.get("x-content-type-options")).toBe("nosniff");
  expect([...headers.keys()].filter((key) => key.startsWith("access-control-"))).toEqual([]);
});

test("the frames the app itself shows are not limited, since a mate's app is one", () => {
  expect(sent().get("content-security-policy")).not.toMatch(/default-src|frame-src|child-src/);
});

test("https is asked for only over https", () => {
  for (const proto of [undefined, "http", "http,https", "httpsx"]) expect(sent({ "x-forwarded-proto": proto }).has("strict-transport-security")).toBe(false);
  for (const proto of ["https", "https,http"]) expect(sent({ "x-forwarded-proto": proto }).get("strict-transport-security")).toBe("max-age=31536000");
});

test("a site's icon that holds a script runs nothing when it is opened at our address", async () => {
  expect(sent({}, "/api/favicon").get("content-security-policy")).toMatch(/^default-src 'none';.* sandbox;/);
  // The route says none of its own: one place decides.
  globalThis.fetch = async () => new Response("<svg xmlns='http://www.w3.org/2000/svg'/>", { headers: { "content-type": "image/svg+xml" } });
  const response = await GET(new Request("https://mates.example.com/api/favicon?host=evil.example"));
  expect(response.status).toBe(200);
  expect(response.headers.get("content-security-policy")).toBeNull();
});
