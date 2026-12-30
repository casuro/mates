import { afterAll, beforeAll, expect, mock, test } from "bun:test";
import { createServer } from "node:http";
import nacl from "../apps/web/node_modules/tweetnacl/nacl-fast.js";
import { blake2b } from "../apps/web/node_modules/blakejs/index.js";
import {
  KEY_PROXY_VARIABLE,
  SEALED_PREFIX,
  keyProxyFromEnv,
  lockLiveSpace,
  tokenizerSecret,
  unlockedLiveKeys,
} from "../apps/web/convex/microApps/keyLock.ts";
import { sealedBox } from "../apps/web/convex/lib/sealedBox.ts";

// A published app's keys, sealed for Fly's Tokenizer
// (apps/web/convex/microApps/keyLock.ts), and the starter's keyFetch that
// sends them through it (apps/agents/flue/template-app/src/casuro/keys.ts).

const proxyKeys = nacl.box.keyPair();
const hex = (b) => Buffer.from(b).toString("hex");
const proxy = { url: "http://casuro-dev-tokenizer.flycast", sealKey: proxyKeys.publicKey, org: "example-org-1" };

/** crypto_box_seal_open, as the proxy does it. */
function openBytes(bytes, keys = proxyKeys) {
  const epk = bytes.subarray(0, 32);
  const nonceInput = new Uint8Array(64);
  nonceInput.set(epk, 0);
  nonceInput.set(keys.publicKey, 32);
  return nacl.box.open(bytes.subarray(32), blake2b(nonceInput, undefined, 24), epk, keys.secretKey);
}

/** A sealed value, opened and read. */
function open(sealedValue) {
  const plain = openBytes(Buffer.from(sealedValue.slice(SEALED_PREFIX.length), "base64"));
  return plain ? JSON.parse(Buffer.from(plain).toString()) : null;
}

test("a sealed box opens only with the proxy's key, and each sealing differs", () => {
  const message = new TextEncoder().encode("hello");
  const a = sealedBox(message, proxyKeys.publicKey);
  const b = sealedBox(message, proxyKeys.publicKey);
  expect(Buffer.from(a).equals(Buffer.from(b))).toBe(false);
  expect(Buffer.from(openBytes(a)).toString()).toBe("hello");
  expect(openBytes(a, nacl.box.keyPair())).toBeNull();
});

test("routed live keys are sealed for this Fly app, its host and header; the rest go as they are", () => {
  const space = { DATABASE_URL: "postgres://live", STRIPE_KEY: "sk_live_1", LOOSE_KEY: "loose-1", PCT_KEY: "p-1" };
  const owner = new Set(["STRIPE_KEY", "LOOSE_KEY", "PCT_KEY"]);
  const needed = [
    { name: "STRIPE_KEY", description: "", host: "api.stripe.com", header: "Authorization", format: "Bearer {key}" },
    { name: "LOOSE_KEY", description: "" },
    { name: "PCT_KEY", description: "", host: "api.p.com", header: "X-Key", format: "100% {key}" },
  ];
  const locked = lockLiveSpace(space, needed, owner, "casuro-dev-app1", proxy);
  expect(locked.DATABASE_URL).toBe("postgres://live");
  expect(locked.LOOSE_KEY).toBe("loose-1");
  expect(locked[KEY_PROXY_VARIABLE]).toBe(proxy.url);
  expect(locked.STRIPE_KEY.startsWith(SEALED_PREFIX)).toBe(true);
  expect(JSON.stringify(locked)).not.toContain("sk_live_1");
  expect(open(locked.STRIPE_KEY)).toEqual({
    inject_processor: { token: "sk_live_1", dst: "Authorization", fmt: "Bearer %s" },
    allowed_hosts: ["api.stripe.com"],
    fly_src_auth: { allowed_orgs: ["example-org-1"], allowed_apps: ["casuro-dev-app1"] },
  });
  // printf's % is escaped.
  expect(open(locked.PCT_KEY).inject_processor.fmt).toBe("100%% %s");
  expect(unlockedLiveKeys(needed, owner, proxy)).toEqual(["LOOSE_KEY"]);

  // Without a key proxy, nothing changes, and every owner key is unlocked.
  expect(lockLiveSpace(space, needed, owner, "casuro-dev-app1", null)).toEqual(space);
  expect(unlockedLiveKeys(needed, owner, null)).toEqual(["LOOSE_KEY", "PCT_KEY", "STRIPE_KEY"]);
  // Nothing routed: no proxy address either.
  expect(lockLiveSpace({ A: "1" }, [], new Set(["A"]), "x", proxy)).toEqual({ A: "1" });
  expect(tokenizerSecret("v", { host: "h.example.com" }, { flyApp: "a", org: "o" }).inject_processor).toEqual({
    token: "v",
    dst: "Authorization",
    fmt: "%s",
  });
});

test("a Basic key is sealed already encoded, its slot a printf %s, so the proxy only places it", () => {
  const needed = [{ name: "ASHBY_KEY", description: "", host: "api.ashbyhq.com", header: "Authorization", format: "Basic {key:basic}" }];
  const locked = lockLiveSpace({ ASHBY_KEY: "ashby_live_1" }, needed, new Set(["ASHBY_KEY"]), "casuro-dev-app1", proxy);
  const token = Buffer.from("ashby_live_1:").toString("base64");
  expect(JSON.stringify(locked)).not.toContain("ashby_live_1");
  expect(JSON.stringify(locked)).not.toContain(token);
  expect(open(locked.ASHBY_KEY)).toEqual({
    inject_processor: { token, dst: "Authorization", fmt: "Basic %s" },
    allowed_hosts: ["api.ashbyhq.com"],
    fly_src_auth: { allowed_orgs: ["example-org-1"], allowed_apps: ["casuro-dev-app1"] },
  });
  // The header the proxy sends, printf filled as Tokenizer does it.
  const sent = open(locked.ASHBY_KEY).inject_processor;
  expect(sent.fmt.replace("%s", sent.token)).toBe(`Basic ${token}`);
  expect(tokenizerSecret("k", { host: "h.example.com", format: "100% {key:basic}" }, { flyApp: "a", org: "o" }).inject_processor.fmt).toBe("100%% %s");
  expect(() => tokenizerSecret("k", { host: "h.example.com", format: "{key} {key:basic}" }, { flyApp: "a", org: "o" })).toThrow();
});

test("the key proxy's settings: all three or none, and well formed", () => {
  const sealKey = hex(proxyKeys.publicKey);
  expect(keyProxyFromEnv({})).toBeNull();
  expect(keyProxyFromEnv({ MICRO_APPS_KEY_PROXY_URL: proxy.url, MICRO_APPS_KEY_PROXY_SEAL_KEY: sealKey })).toBeNull();
  const ok = keyProxyFromEnv({ MICRO_APPS_KEY_PROXY_URL: proxy.url, MICRO_APPS_KEY_PROXY_SEAL_KEY: sealKey, MICRO_APPS_KEY_PROXY_FLY_ORG: "org" });
  expect(Buffer.from(ok.sealKey).equals(Buffer.from(proxyKeys.publicKey))).toBe(true);
  expect(() => keyProxyFromEnv({ MICRO_APPS_KEY_PROXY_URL: proxy.url, MICRO_APPS_KEY_PROXY_SEAL_KEY: "short", MICRO_APPS_KEY_PROXY_FLY_ORG: "o" })).toThrow();
  expect(() => keyProxyFromEnv({ MICRO_APPS_KEY_PROXY_URL: "https://public.example.com", MICRO_APPS_KEY_PROXY_SEAL_KEY: sealKey, MICRO_APPS_KEY_PROXY_FLY_ORG: "o" })).toThrow();
});

// keyFetch, against a stand-in for the proxy.
let server;
let seen;
let keys;
beforeAll(async () => {
  mock.module("server-only", () => ({}));
  keys = await import("../apps/agents/flue/template-app/src/casuro/keys.ts");
  server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      seen = { method: req.method, url: req.url, headers: req.headers, body };
      res.writeHead(201, { "content-type": "application/json", "x-upstream": "yes", connection: "close" });
      res.end(JSON.stringify({ ok: true }));
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
});
afterAll(() => {
  server?.closeAllConnections();
  server?.close();
});

test("keyFetch sends a sealed key's request through the proxy as Tokenizer expects", async () => {
  process.env.CASURO_KEY_PROXY = `http://127.0.0.1:${server.address().port}`;
  const sealed = `${SEALED_PREFIX}c2VhbGVk`;
  const res = await keys.keyFetch(sealed, "https://api.stripe.com/v1/customers?limit=3", {
    method: "POST",
    headers: { Authorization: `Bearer ${sealed}`, "content-type": "application/x-www-form-urlencoded" },
    body: "email=a%40b.com",
  });
  expect(res.status).toBe(201);
  expect(res.headers.get("x-upstream")).toBe("yes");
  expect(await res.json()).toEqual({ ok: true });
  expect(seen.method).toBe("POST");
  expect(seen.url).toBe("http://api.stripe.com/v1/customers?limit=3");
  expect(seen.headers.host).toBe("api.stripe.com");
  expect(seen.headers["proxy-tokenizer"]).toBe("c2VhbGVk");
  expect(seen.headers["fly-src-optin"]).toBe("*");
  expect(seen.body).toBe("email=a%40b.com");

  // An SDK's fetch option, given a Request.
  const sdkFetch = keys.keyFetcher(sealed);
  await (await sdkFetch(new Request("https://api.openai.com/v1/models", { headers: { Authorization: `Bearer ${sealed}` } }))).text();
  expect(seen.url).toBe("http://api.openai.com/v1/models");

  // Never over plain HTTP; a missing key says so.
  await expect(keys.keyFetch(sealed, "http://api.stripe.com/")).rejects.toThrow("HTTPS");
  await expect(keys.keyFetch(undefined, "https://api.stripe.com/")).rejects.toBeInstanceOf(keys.KeyMissingError);
  expect(keys.hasKey("")).toBe(false);
});
