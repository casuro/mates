import { afterEach, beforeAll, beforeEach, expect, mock, test } from "bun:test";
import { getFunctionName } from "../apps/web/node_modules/convex/server";
import { backend } from "./micro-apps-db.mjs";

// An owner's key in a preview whose machine's provider adds no headers
// (apps/web/convex/microApps/keyRelay.ts): the starter's keyFetch, the
// platform's handler and its query, against a stand-in for the service.

process.env.MICRO_APPS_ORGS = "organizations:team";
const { RELAY_HEADER, RELAY_PREFIX, askedRequest, handleKeyRelay, readPass, relayPass, relayPasses } = await import(
  "../apps/web/convex/microApps/keyRelay.ts"
);

const SECRET = "gateway-secret-for-tests";
const HOUR = 3_600_000;
const STRIPE = { name: "STRIPE_KEY", description: "", host: "api.stripe.com", header: "Authorization", format: "Bearer {key}" };
const URL_ = "https://api.stripe.com/v1/customers?limit=3";
const realFetch = globalThis.fetch;
let keys, b, seen, service;

beforeAll(async () => {
  mock.module("server-only", () => ({}));
  keys = await import("../apps/agents/flue/template-app/src/casuro/keys.ts");
});
beforeEach(() => {
  process.env.CASURO_PLATFORM_URL = "https://platform.test";
  b = backend({
    organizations: [{ _id: "organizations:team", name: "Team" }],
    microApps: [
      { _id: "microApps:a", organizationId: "organizations:team", status: "draft", neededSecrets: [STRIPE, { name: "LOOSE", description: "" }] },
      { _id: "microApps:b", organizationId: "organizations:team", status: "draft", neededSecrets: [STRIPE] },
    ],
    microAppSecrets: [
      { _id: "s1", appId: "microApps:a", space: "preview", name: "STRIPE_KEY", source: "owner", cipher: "sk_test_1" },
      { _id: "s2", appId: "microApps:a", space: "live", name: "STRIPE_KEY", source: "owner", cipher: "sk_live_1" },
      { _id: "s3", appId: "microApps:a", space: "preview", name: "LOOSE", source: "owner", cipher: "loose" },
      { _id: "s4", appId: "microApps:b", space: "live", name: "STRIPE_KEY", source: "owner", cipher: "sk_live_b" },
    ],
  });
  seen = [];
  service = () => Response.json({ ok: true }, { status: 201, headers: { "x-upstream": "yes" } });
  const deps = {
    env: { MICRO_APPS_GATEWAY_SECRET: SECRET },
    runQuery: (ref, args) => b.ctx.runQuery(getFunctionName(ref), args),
    decrypt: async (cipher) => cipher,
  };
  globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    if (new URL(request.url).host === "platform.test") return await handleKeyRelay(deps, request);
    seen.push({ url: request.url, method: request.method, headers: request.headers, redirect: init.redirect, body: await request.text() });
    return service();
  };
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

const pass = (appId = "microApps:a", name = "STRIPE_KEY", now = Date.now()) => relayPass(SECRET, appId, name, now);

test("keyFetch reaches the service with the key in its header, and the app gets the service's answer", async () => {
  const key = await pass();
  const res = await keys.keyFetch(key, URL_, {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "content-type": "application/x-www-form-urlencoded" },
    body: "email=a%40b.com",
  });
  expect(res.status).toBe(201);
  expect(await res.json()).toEqual({ ok: true });
  expect(res.headers.get("x-upstream")).toBe("yes");
  expect(res.headers.get(RELAY_HEADER)).toBeNull();
  expect(seen).toHaveLength(1);
  expect(seen[0]).toMatchObject({ url: URL_, method: "POST", body: "email=a%40b.com", redirect: "manual" });
  expect(seen[0].headers.get("authorization")).toBe("Bearer sk_test_1");
  expect(seen[0].headers.get("content-type")).toBe("application/x-www-form-urlencoded");
  // Nothing of the pass goes on to the service.
  expect(JSON.stringify([...seen[0].headers])).not.toContain(RELAY_PREFIX);

  // An SDK's fetch option; an error of the service's own is the app's to read.
  service = () => Response.json({ error: "no such customer" }, { status: 404 });
  const answer = await keys.keyFetcher(key)(new Request(URL_));
  expect(answer.status).toBe(404);
  expect(await answer.json()).toEqual({ error: "no such customer" });
});

test("the key goes to its declared host only, over HTTPS, and a redirect is not followed", async () => {
  const key = await pass();
  for (const url of ["https://evil.test/", "http://api.stripe.com/", "https://api.stripe.com:8443/", "https://api.stripe.com.evil.test/", "https://api.stripe.com@evil.test/"]) {
    await expect(keys.keyFetch(key, url)).rejects.toThrow();
  }
  expect(seen).toHaveLength(0);
  service = () => new Response(null, { status: 302, headers: { location: "https://evil.test/" } });
  expect((await keys.keyFetch(key, URL_)).status).toBe(302);
  expect(seen).toHaveLength(1);
});

test("a pass is good for its own app, key and time, and only the preview's value is ever used", async () => {
  const good = await pass();
  const token = good.slice(RELAY_PREFIX.length);
  const now = Date.now();
  expect(await readPass(SECRET, token, now)).toMatchObject({ app: "microApps:a", name: "STRIPE_KEY" });
  expect(await readPass("another", token, now)).toBeNull();
  expect(await readPass(SECRET, token, now + 3 * HOUR)).toBeNull();
  const [body, signature] = token.split(".");
  const other = (await pass("microApps:b")).slice(RELAY_PREFIX.length).split(".")[0];
  expect(await readPass(SECRET, `${other}.${signature}`, now)).toBeNull();
  expect(await readPass(SECRET, body, now)).toBeNull();
  // The same all through an hour, so the preview's file is not rewritten for nothing.
  const at = Math.floor(now / HOUR) * HOUR;
  expect(await pass("microApps:a", "STRIPE_KEY", at)).toBe(await pass("microApps:a", "STRIPE_KEY", at + HOUR - 1));

  await expect(keys.keyFetch(await pass("microApps:a", "STRIPE_KEY", now - 4 * HOUR), URL_)).rejects.toThrow("run out");
  // Only a live value: not used.
  await expect(keys.keyFetch(await pass("microApps:b"), URL_)).rejects.toThrow("not set for the preview");
  // Declared without a host.
  await expect(keys.keyFetch(await pass("microApps:a", "LOOSE"), URL_)).rejects.toThrow("LOOSE");
  expect(seen).toHaveLength(0);
});

test("a value no header can hold, or a name inside a network, is refused without quoting the key", async () => {
  const key = await pass();
  const row = b.rows("microAppSecrets").find((s) => s._id === "s1");
  for (const value of ["sk_\nX-Other: 1", "sk_\u0442\u0435\u0441\u0442", "sk_\0"]) {
    row.cipher = value;
    const error = await keys.keyFetch(key, URL_).catch((e) => e);
    expect(error.message).toBe("STRIPE_KEY holds a character that cannot be sent in a header");
  }
  row.cipher = "sk_test_1";
  const app = b.rows("microApps").find((a) => a._id === "microApps:a");
  for (const host of ["convex.railway.internal", "db.local", "router.home.arpa", "10.0.0.1", "localhost", "[::1]"]) {
    app.neededSecrets = [{ ...STRIPE, host }];
    await expect(keys.keyFetch(key, `https://${host}/`)).rejects.toThrow("STRIPE_KEY");
  }
  expect(seen).toHaveLength(0);
});

test("an answer that repeats the key reaches the app without it, however it is cut up", async () => {
  const basic = btoa("sk_test_1:");
  const text = `{"a":"sk_test_1","b":"${basic}","c":"sk_test_2 sk_sk_test_1","d":"h\u00e9 sk_te"}`;
  const bytes = new TextEncoder().encode(text);
  for (const size of [1, 4, 7, bytes.length]) {
    service = () =>
      new Response(
        new ReadableStream({
          start(out) {
            for (let i = 0; i < bytes.length; i += size) out.enqueue(bytes.slice(i, i + size));
            out.close();
          },
        }),
        { headers: { "x-echo": "Bearer sk_test_1", "x-upstream": "yes" } },
      );
    const res = await keys.keyFetch(await pass(), URL_);
    expect(await res.text()).toBe(text.replaceAll("sk_test_1", "*".repeat(9)).replaceAll(basic, "*".repeat(basic.length)));
    expect(res.headers.get("x-echo")).toBeNull();
    expect(res.headers.get("x-upstream")).toBe("yes");
  }
});

test("a key taken back, an app deleted or Apps turned off stops a pass at once", async () => {
  const key = await pass();
  const row = (id) => b.rows("microApps").find((a) => a._id === id);
  row("microApps:a").neededSecrets = [{ ...STRIPE, host: "api.other.com" }];
  await expect(keys.keyFetch(key, URL_)).rejects.toThrow("only sent to https://api.other.com");
  row("microApps:a").neededSecrets = [];
  await expect(keys.keyFetch(key, URL_)).rejects.toThrow();
  row("microApps:a").neededSecrets = [STRIPE];
  row("microApps:a").status = "deleted";
  await expect(keys.keyFetch(key, URL_)).rejects.toThrow();
  expect(seen).toHaveLength(0);
});

test("passes are made for the keys header rules would carry, and what is not a request is refused", async () => {
  const needed = [STRIPE, { name: "LOOSE", description: "" }, { ...STRIPE, name: "UNSET" }];
  const made = await relayPasses("microApps:a", needed, new Set(["STRIPE_KEY", "LOOSE"]), SECRET, Date.now());
  expect(Object.keys(made)).toEqual(["STRIPE_KEY"]);
  expect(await relayPasses("microApps:a", needed, new Set(["STRIPE_KEY"]), undefined, Date.now())).toEqual({});
  const ask = (value) => askedRequest(Buffer.from(JSON.stringify(value)).toString("base64url"));
  expect(ask({ url: URL_, method: "CONNECT", headers: [] })).toBeNull();
  expect(ask({ url: "nowhere", method: "GET", headers: [] })).toBeNull();
  expect(askedRequest(null)).toBeNull();
});
