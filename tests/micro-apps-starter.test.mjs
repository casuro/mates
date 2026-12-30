import { afterAll, describe, expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// The app starter (apps/agents/flue/template-app): the gateway signature
// every request must carry, file keys that stay in the app's folder, the
// environment check the builder runs, and the order migrations run in.

const STARTER = join(import.meta.dir, "../apps/agents/flue/template-app");
const sig = await import(join(STARTER, "src/casuro/signature.ts"));
const s3 = await import(join(STARTER, "src/casuro/s3.ts"));
const checkEnv = await import(join(STARTER, "scripts/check-env.mjs"));
const image = await import(join(STARTER, "src/casuro/image.ts"));
const migrations = await import(join(STARTER, "scripts/lib/migrations.mjs"));

const APP = "j57app";
const SECRET = "gw-secret-base64url-text";
const NOW = 1_800_000_000_000;
const LIVE = { CASURO_APP_ID: APP, CASURO_GATEWAY_SECRET: SECRET, CASURO_SPACE: "live" };
const PREVIEW = { ...LIVE, CASURO_SPACE: "preview" };
const ANN = { id: "u1", email: "ann@example.com", name: "Ann", role: "admin" };
const GET_HOME = { method: "GET", pathname: "/" };

function headers(map) {
  return { get: (name) => map[name.toLowerCase()] ?? null };
}

// Signed the way apps/web/micro-apps/gateway signs: the key is the secret's
// UTF-8 text, the message names the method and the path.
function signed({ visitor = ANN, timestamp = NOW, secret = SECRET, appId = APP, method = "GET", pathname = "/" } = {}) {
  const v = visitor ? Buffer.from(JSON.stringify(visitor)).toString("base64url") : "";
  const t = String(timestamp);
  const s = createHmac("sha256", secret).update(`${appId}.${t}.${method}.${pathname}.${v}`).digest("hex");
  const out = { "x-casuro-timestamp": t, "x-casuro-signature": s };
  if (v) out["x-casuro-visitor"] = v;
  return out;
}

describe("a machine that woke with an old clock", () => {
  const HOUR = 3_600_000;

  test("is noticed by a request the gateway signed later than now", () => {
    expect(sig.clockIsBehind(headers(signed()), LIVE, NOW - HOUR, GET_HOME)).toBe(true);
    expect(sig.clockIsBehind(headers(signed()), LIVE, NOW, GET_HOME)).toBe(false);
    // Clocks that differ a little, and a request that is simply old.
    expect(sig.clockIsBehind(headers(signed()), LIVE, NOW - 3_000, GET_HOME)).toBe(false);
    expect(sig.clockIsBehind(headers(signed()), LIVE, NOW + HOUR, GET_HOME)).toBe(false);
  });

  test("is not something a stranger can claim, to hold requests open", () => {
    expect(sig.clockIsBehind(headers(signed({ secret: "other" })), LIVE, NOW - HOUR, GET_HOME)).toBe(false);
    expect(sig.clockIsBehind(headers(signed()), LIVE, NOW - HOUR, { method: "POST", pathname: "/" })).toBe(false);
    expect(sig.clockIsBehind(headers({ "x-casuro-timestamp": String(NOW + HOUR) }), LIVE, NOW, GET_HOME)).toBe(false);
    expect(sig.clockIsBehind(headers(signed()), {}, NOW - HOUR, GET_HOME)).toBe(false);
  });

  test("never makes a request pass: it is still refused by the old clock", () => {
    expect(sig.verifyGatewayHeaders(headers(signed()), LIVE, NOW - HOUR, GET_HOME)).toEqual({ ok: false, reason: "stale timestamp" });
  });
});

describe("one Bun everywhere", () => {
  test("package.json names an exact version, and the Dockerfile the same", () => {
    const { packageManager } = JSON.parse(readFileSync(join(STARTER, "package.json"), "utf8"));
    expect(packageManager).toMatch(/^bun@\d+\.\d+\.\d+$/);
    const dockerfile = readFileSync(join(STARTER, "Dockerfile"), "utf8");
    expect(dockerfile.match(/oven\/bun:(\S+)-slim/)[1]).toBe(packageManager.slice("bun@".length));
    expect(dockerfile).toContain("--frozen-lockfile");
  });
});

describe("gateway signature", () => {
  test("a good signature gives the visitor", () => {
    expect(sig.verifyGatewayHeaders(headers(signed()), LIVE, NOW + 5_000, GET_HOME)).toEqual({ ok: true, visitor: ANN });
  });

  test("a signed request with no visitor header is no one", () => {
    expect(sig.verifyGatewayHeaders(headers(signed({ visitor: null })), LIVE, NOW, GET_HOME)).toEqual({ ok: true, visitor: null });
  });

  test("the wrong secret or another app's id is refused", () => {
    expect(sig.verifyGatewayHeaders(headers(signed({ secret: "other" })), LIVE, NOW, GET_HOME).ok).toBe(false);
    expect(sig.verifyGatewayHeaders(headers(signed({ appId: "other" })), LIVE, NOW, GET_HOME).ok).toBe(false);
  });

  test("the signature covers the method and the path", () => {
    const h = headers(signed({ method: "POST", pathname: "/notes/1" }));
    expect(sig.verifyGatewayHeaders(h, LIVE, NOW, { method: "POST", pathname: "/notes/1" }).ok).toBe(true);
    // the method is compared upper case, as apps/web/micro-apps/gateway sends it
    expect(sig.verifyGatewayHeaders(h, LIVE, NOW, { method: "post", pathname: "/notes/1" }).ok).toBe(true);
    expect(sig.verifyGatewayHeaders(h, LIVE, NOW, { method: "GET", pathname: "/notes/1" })).toEqual({ ok: false, reason: "bad signature" });
    expect(sig.verifyGatewayHeaders(h, LIVE, NOW, { method: "POST", pathname: "/notes/2" }).ok).toBe(false);
    expect(sig.verifyGatewayHeaders(h, LIVE, NOW, { method: "POST", pathname: "/notes/1/" }).ok).toBe(false);
  });

  test("the path is the WHATWG parser's, without the query", () => {
    const pathname = new URL("https://x.apps.test/a%20b/../c?x=1").pathname;
    expect(pathname).toBe("/c");
    const h = headers(signed({ pathname }));
    expect(sig.verifyGatewayHeaders(h, LIVE, NOW, { method: "GET", pathname }).ok).toBe(true);
    expect(sig.verifyGatewayHeaders(h, LIVE, NOW, { method: "GET", pathname: "/c?x=1" }).ok).toBe(false);
  });

  test("a timestamp more than 60 s off either way is refused", () => {
    expect(sig.verifyGatewayHeaders(headers(signed()), LIVE, NOW + 60_000, GET_HOME).ok).toBe(true);
    expect(sig.verifyGatewayHeaders(headers(signed()), LIVE, NOW + 61_000, GET_HOME)).toEqual({ ok: false, reason: "stale timestamp" });
    expect(sig.verifyGatewayHeaders(headers(signed()), LIVE, NOW - 61_000, GET_HOME).ok).toBe(false);
  });

  test("a tampered visitor or timestamp is refused", () => {
    const h = signed();
    const admin = Buffer.from(JSON.stringify({ ...ANN, id: "u2" })).toString("base64url");
    expect(sig.verifyGatewayHeaders(headers({ ...h, "x-casuro-visitor": admin }), LIVE, NOW, GET_HOME).ok).toBe(false);
    expect(sig.verifyGatewayHeaders(headers({ ...h, "x-casuro-timestamp": String(NOW + 1) }), LIVE, NOW, GET_HOME).ok).toBe(false);
    const dropped = { ...h };
    delete dropped["x-casuro-visitor"];
    expect(sig.verifyGatewayHeaders(headers(dropped), LIVE, NOW, GET_HOME).ok).toBe(false);
  });

  test("a signed but malformed visitor is refused", () => {
    expect(sig.verifyGatewayHeaders(headers(signed({ visitor: { ...ANN, role: "owner" } })), LIVE, NOW, GET_HOME).ok).toBe(false);
  });

  test("with a gateway secret, no signature is refused in either space, even with a dev visitor set", () => {
    const dev = { CASURO_DEV_VISITOR: JSON.stringify(ANN) };
    expect(sig.verifyGatewayHeaders(headers({}), { ...LIVE, ...dev }, NOW, GET_HOME)).toEqual({ ok: false, reason: "missing signature" });
    expect(sig.verifyGatewayHeaders(headers({}), { ...PREVIEW, ...dev }, NOW, GET_HOME)).toEqual({ ok: false, reason: "missing signature" });
    expect(sig.verifyGatewayHeaders(headers({}), { ...LIVE, ...dev, CASURO_SPACE: undefined }, NOW, GET_HOME).ok).toBe(false);
  });

  test("without a gateway secret (local development), no signature falls back to CASURO_DEV_VISITOR", () => {
    const env = { CASURO_SPACE: "preview", CASURO_DEV_VISITOR: JSON.stringify(ANN) };
    expect(sig.verifyGatewayHeaders(headers({}), env, NOW, GET_HOME)).toEqual({ ok: true, visitor: ANN });
    expect(sig.verifyGatewayHeaders(headers({}), { CASURO_DEV_VISITOR: JSON.stringify(ANN) }, NOW, GET_HOME)).toEqual({ ok: true, visitor: ANN });
    expect(sig.verifyGatewayHeaders(headers({}), { CASURO_SPACE: "preview" }, NOW, GET_HOME)).toEqual({ ok: true, visitor: null });
    expect(sig.verifyGatewayHeaders(headers({}), { CASURO_GATEWAY_SECRET: "", ...env }, NOW, GET_HOME).ok).toBe(true);
  });

  test("without a gateway secret, a signed request is refused rather than half checked", () => {
    const env = { CASURO_APP_ID: APP, CASURO_SPACE: "preview", CASURO_DEV_VISITOR: JSON.stringify(ANN) };
    expect(sig.verifyGatewayHeaders(headers(signed()), env, NOW, GET_HOME).ok).toBe(false);
  });

  test("in preview, a signature that is present must still verify", () => {
    const env = { ...PREVIEW, CASURO_DEV_VISITOR: JSON.stringify(ANN) };
    expect(sig.verifyGatewayHeaders(headers(signed({ secret: "other" })), env, NOW, GET_HOME).ok).toBe(false);
    expect(sig.verifyGatewayHeaders(headers(signed()), env, NOW, GET_HOME)).toEqual({ ok: true, visitor: ANN });
  });

  test("encodeVisitor is base64url without padding and round-trips", () => {
    const encoded = sig.encodeVisitor({ ...ANN, name: null });
    expect(encoded).not.toMatch(/[=+/]/);
    expect(sig.decodeVisitor(encoded)).toEqual({ ...ANN, name: null });
  });
});

// getVisitor() reads what proxy.ts passed on; it may trust the verified
// header only when proxy.ts set it on this request.
describe("the verified visitor header", () => {
  const BOB = { id: "u2", email: "bob@example.com", name: "Bob", role: "member" };
  const fromProxy = (visitor, env = LIVE) => sig.verifiedHeaders(env, String(NOW), visitor);

  test("what proxy.ts sets is trusted", () => {
    expect(sig.trustedVisitor(headers(fromProxy(ANN)), LIVE)).toEqual(ANN);
    expect(sig.trustedVisitor(headers(fromProxy(null)), LIVE)).toBeNull();
  });

  test("a verified header a caller sent without proof is ignored", () => {
    const forged = { "x-casuro-verified-visitor": sig.encodeVisitor(ANN) };
    expect(sig.trustedVisitor(headers(forged), LIVE)).toBeNull();
    expect(sig.trustedVisitor(headers({ ...forged, "x-casuro-verified-proof": "00".repeat(32), "x-casuro-timestamp": String(NOW) }), LIVE)).toBeNull();
  });

  test("a proof for one visitor does not carry over to another, nor across apps or secrets", () => {
    const real = fromProxy(BOB);
    expect(sig.trustedVisitor(headers({ ...real, "x-casuro-verified-visitor": sig.encodeVisitor(ANN) }), LIVE)).toBeNull();
    expect(sig.trustedVisitor(headers(real), { ...LIVE, CASURO_APP_ID: "other" })).toBeNull();
    expect(sig.trustedVisitor(headers(real), { ...LIVE, CASURO_GATEWAY_SECRET: "other" })).toBeNull();
    expect(sig.trustedVisitor(headers({ ...real, "x-casuro-timestamp": String(NOW + 1) }), LIVE)).toBeNull();
  });

  test("the gateway's own headers, without the proxy, are not enough for a page", () => {
    // A page cannot know the method and path the gateway signed, so it does
    // not accept the signature in place of proxy.ts's proof.
    expect(sig.trustedVisitor(headers(signed()), LIVE)).toBeNull();
  });

  test("without a gateway secret, a page gets the dev visitor and nothing a caller sends", () => {
    const dev = { CASURO_SPACE: "preview", CASURO_DEV_VISITOR: JSON.stringify(BOB) };
    expect(sig.trustedVisitor(headers({}), dev)).toEqual(BOB);
    expect(sig.trustedVisitor(headers({ "x-casuro-verified-visitor": sig.encodeVisitor(ANN) }), dev)).toEqual(BOB);
    expect(sig.verifiedHeaders(dev, String(NOW), BOB)).toEqual({ "x-casuro-verified-visitor": sig.encodeVisitor(BOB) });
  });

  test("proxy.ts checks the request URL's path and passes on only its own x-casuro- headers", async () => {
    const source = await Bun.file(join(STARTER, "src/proxy.ts")).text();
    expect(source).toContain("new URL(request.url).pathname");
    expect(source).toMatch(/startsWith\("x-casuro-"\)\) forwarded\.delete/);
  });
});

describe("pictures (/_casuro/image)", () => {
  const ask = (query) => image.parseImageRequest(new URLSearchParams(query));

  test("next/image fetches a picture in public/ from the route, and anything else as it is", () => {
    expect(image.imageUrl("/generated/hero.png", 640, 80)).toBe("/_casuro/image?src=%2Fgenerated%2Fhero.png&w=640&q=80");
    expect(image.imageUrl("/a b.jpg", 828)).toBe("/_casuro/image?src=%2Fa%20b.jpg&w=828&q=75");
    for (const src of [
      "https://example.com/a.png",
      "//example.com/a.png",
      "/logo.svg",
      "/spinner.gif",
      "/_next/static/media/logo.abc123.png",
      "data:image/png;base64,AAAA",
    ]) {
      expect(image.imageUrl(src, 640)).toBe(src);
    }
  });

  test("a request names a picture inside public/, at a width next/image asks for", () => {
    expect(ask("src=/generated/hero.png&w=640&q=80")).toEqual({ ok: true, file: "generated/hero.png", width: 640, quality: 80 });
    expect(ask("src=/hero.JPG&w=3840")).toEqual({ ok: true, file: "hero.JPG", width: 3840, quality: 75 });
  });

  test("a path that leaves public/, a hidden file, or anything that is not a picture is refused", () => {
    for (const src of [
      "/../package.json",
      "/../.env.local",
      "/../secret.png",
      "/a/../../secret.png",
      "/.hidden/a.png",
      "/a//b.png",
      "/a\\b.png",
      "generated/hero.png",
      "//evil.example/a.png",
      "https://evil.example/a.png",
      "/_next/static/media/a.png",
      "/notes.txt",
      "/a.png?x=1",
      "",
    ]) {
      const answer = ask(`src=${encodeURIComponent(src)}&w=640`);
      expect(answer.ok).toBe(false);
      expect(answer.status).toBe(400);
    }
  });

  test("only next/image's own widths and a quality of 1 to 100 are answered", () => {
    expect(ask("src=/a.png&w=641").ok).toBe(false);
    expect(ask("src=/a.png").ok).toBe(false);
    expect(ask("src=/a.png&w=99999").ok).toBe(false);
    for (const q of ["0", "101", "7.5", "high"]) expect(ask(`src=/a.png&w=640&q=${q}`).ok).toBe(false);
    for (const w of image.IMAGE_WIDTHS) expect(ask(`src=/a.png&w=${w}`).ok).toBe(true);
  });

  test("WebP where the browser takes it, else the file's own kind", () => {
    expect(image.imageFormat("image/avif,image/webp,*/*", "a.png")).toBe("webp");
    expect(image.imageFormat("image/png,*/*", "a.png")).toBe("png");
    expect(image.imageFormat("*/*", "a.jpg")).toBe("jpeg");
    expect(image.imageFormat(null, "a.avif")).toBe("jpeg");
  });
});

describe("file keys and presigning", () => {
  const config = {
    endpoint: "https://t3.storage.dev",
    region: "auto",
    bucket: "casuro-j57app-live",
    prefix: "files/",
    accessKeyId: "AKID",
    secretAccessKey: "SECRET",
  };

  test("keys stay under the prefix; escaping ones are refused", () => {
    expect(s3.objectKey(config.prefix, "uploads/a/b.png")).toBe("files/uploads/a/b.png");
    for (const bad of ["../other/x", "uploads/../../x", "/apps/other/x", "a//b", "a\\..\\b", "./x", "", "a/\u0000"]) {
      expect(() => s3.objectKey(config.prefix, bad)).toThrow();
    }
  });

  test("an upload key keeps a safe file name", () => {
    expect(s3.newUploadKey("../../etc/pass wd.txt", "id1")).toBe("uploads/id1/pass-wd.txt");
    expect(s3.newUploadKey("..", "id1")).toBe("uploads/id1/file");
  });

  test("presigned URLs point inside the prefix and sign the content type on upload", () => {
    const put = new URL(s3.presignUpload(config, "uploads/x/a b.png", "image/png", NOW));
    // Virtual-hosted: Tigris buckets made since February 2025 answer no path-style URL.
    expect(put.host).toBe("casuro-j57app-live.t3.storage.dev");
    expect(put.pathname).toBe("/files/uploads/x/a%20b.png");
    expect(put.searchParams.get("X-Amz-Security-Token")).toBeNull();
    expect(put.searchParams.get("X-Amz-SignedHeaders")).toBe("content-type;host");
    expect(put.searchParams.get("X-Amz-Expires")).toBe("900");
    const get = new URL(s3.presignDownload(config, "uploads/x/a.png", NOW));
    expect(get.searchParams.get("X-Amz-SignedHeaders")).toBe("host");
    expect(() => s3.presignDownload(config, "../other-app/secret", NOW)).toThrow();
  });

  test("SigV4 matches AWS's published presigned GET example", () => {
    // docs.aws.amazon.com, "Authenticating Requests: Using Query Parameters".
    const query = s3.presignRequest({
      method: "GET",
      host: "examplebucket.s3.amazonaws.com",
      path: "/test.txt",
      region: "us-east-1",
      accessKeyId: "AKIAIOSFODNN7EXAMPLE",
      secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
      expiresIn: 86400,
      now: Date.UTC(2013, 4, 24),
    });
    expect(query).toContain("X-Amz-Signature=aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404");
  });
});

// A script of the starter run in an app's folder. Each test has folders of its own, so they run side by side.
function node(args, cwd) {
  return new Promise((resolve) => execFile("node", args, { cwd, encoding: "utf8" }, (error, stdout) => resolve({ ok: !error, out: stdout })));
}

describe("check-env", () => {
  const dirs = [];
  afterAll(() => {
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  });

  async function run(files, manifest = { name: "My app", secrets: [] }) {
    const dir = mkdtempSync(join(tmpdir(), "app-env-"));
    dirs.push(dir);
    mkdirSync(join(dir, "src"));
    writeFileSync(join(dir, "casuro.json"), typeof manifest === "string" ? manifest : JSON.stringify(manifest));
    for (const [name, source] of Object.entries(files)) writeFileSync(join(dir, "src", name), source);
    return await node([join(STARTER, "scripts/check-env.mjs")], dir);
  }

  test.concurrent("platform variables pass", async () => {
    expect((await run({ "a.ts": "const u = process.env.DATABASE_URL; const s = process.env['CASURO_SPACE'];" })).ok).toBe(true);
  });

  test.concurrent("an undeclared variable fails and is named", async () => {
    const r = await run({ "a.ts": "\nconst k = process.env.STRIPE_API_KEY;" });
    expect(r.ok).toBe(false);
    expect(r.out).toContain("a.ts:2 reads STRIPE_API_KEY");
  });

  test.concurrent("a secret declared in casuro.json passes", async () => {
    const manifest = { name: "My app", secrets: [{ name: "STRIPE_API_KEY", description: "Stripe secret key" }] };
    expect((await run({ "a.ts": "const k = process.env.STRIPE_API_KEY;" }, manifest)).ok).toBe(true);
  });

  test.concurrent("destructuring, computed names and a NEXT_PUBLIC_ variable are caught", async () => {
    expect((await run({ "a.ts": "const { DATABASE_URL, OTHER_KEY } = process.env;" })).ok).toBe(false);
    expect((await run({ "a.ts": "const v = process.env[name];" })).ok).toBe(false);
    expect((await run({ "a.ts": "send(process.env);" })).ok).toBe(false);
    expect((await run({ "a.tsx": "const u = process.env.NEXT_PUBLIC_API_URL;" })).ok).toBe(false);
  });

  test.concurrent("a bad casuro.json fails", async () => {
    expect((await run({}, "{")).ok).toBe(false);
    expect((await run({}, { name: "My app", secrets: [{ name: "DATABASE_URL", description: "x" }] })).ok).toBe(false);
    expect((await run({}, { name: "My app", secrets: [{ name: "lower", description: "x" }] })).ok).toBe(false);
  });

  test.concurrent("the starter itself passes", async () => {
    expect(checkEnv.checkProject(STARTER)).toEqual([]);
  });
});

describe("check-webhooks", () => {
  const dirs = [];
  afterAll(() => {
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  });

  const HELD = { name: "ASHBY_WEBHOOK_SECRET", description: "From Ashby" };
  const ROUTED = { name: "ASHBY_API_KEY", description: "Ashby key", host: "api.ashbyhq.com" };
  const VERIFIES = `import { createHmac } from "node:crypto";
export async function POST(request: Request) {
  const body = await request.text();
  const mac = createHmac("sha256", process.env.ASHBY_WEBHOOK_SECRET ?? "").update(body).digest("hex");
  return Response.json({ mac });
}`;

  // files: path under src/ -> source.
  async function run(files, manifest) {
    const dir = mkdtempSync(join(tmpdir(), "app-hooks-"));
    dirs.push(dir);
    writeFileSync(join(dir, "casuro.json"), typeof manifest === "string" ? manifest : JSON.stringify(manifest));
    for (const [name, source] of Object.entries(files)) {
      const path = join(dir, "src", name);
      mkdirSync(join(path, ".."), { recursive: true });
      writeFileSync(path, source);
    }
    return await node([join(STARTER, "scripts/check-webhooks.mjs")], dir);
  }
  const app = (webhooks, secrets = [HELD]) => ({ name: "Board", secrets, webhooks });

  test.concurrent("a route that exports POST and reads a held secret passes", async () => {
    expect((await run({ "app/api/webhooks/ashby/route.ts": VERIFIES }, app(["/api/webhooks/ashby"]))).ok).toBe(true);
  });

  test.concurrent("no webhooks, or no casuro.json field, passes", async () => {
    expect((await run({}, { name: "Board", secrets: [] })).ok).toBe(true);
    expect((await run({}, app([]))).ok).toBe(true);
  });

  test.concurrent("a declared path with no route fails and says where to put it", async () => {
    const r = await run({ "app/api/other/route.ts": VERIFIES }, app(["/api/webhooks/ashby"]));
    expect(r.ok).toBe(false);
    expect(r.out).toContain("add src/app/api/webhooks/ashby/route.ts");
  });

  test.concurrent("a route with no POST fails", async () => {
    const r = await run({ "app/api/webhooks/ashby/route.ts": VERIFIES.replace("POST", "GET") }, app(["/api/webhooks/ashby"]));
    expect(r.ok).toBe(false);
    expect(r.out).toContain("does not export POST");
  });

  test.concurrent("a route that never reads a secret fails; one that reads only a routed key fails too", async () => {
    const open = `export async function POST() { return Response.json({ ok: true }); }`;
    const r = await run({ "app/api/webhooks/ashby/route.ts": open }, app(["/api/webhooks/ashby"]));
    expect(r.ok).toBe(false);
    expect(r.out).toContain("never reads a secret");
    const platformOnly = `export async function POST() { return Response.json({ id: process.env.CASURO_APP_ID }); }`;
    expect((await run({ "app/api/webhooks/ashby/route.ts": platformOnly }, app(["/api/webhooks/ashby"]))).ok).toBe(false);
    const routed = `export async function POST() { return Response.json({ k: process.env.ASHBY_API_KEY }); }`;
    const r2 = await run({ "app/api/webhooks/ashby/route.ts": routed }, app(["/api/webhooks/ashby"], [ROUTED]));
    expect(r2.ok).toBe(false);
    expect(r2.out).toContain("declared with a host");
  });

  test.concurrent("the secret may be read in a module the route imports, and exports by name count", async () => {
    const route = `import { verify } from "@/lib/hooks";\nasync function handle(r: Request) { return verify(await r.text()); }\nexport { handle as POST };`;
    const lib = `export function verify(body: string) { return Response.json({ ok: body === process.env.ASHBY_WEBHOOK_SECRET }); }`;
    expect((await run({ "app/api/webhooks/ashby/route.ts": route, "lib/hooks.ts": lib }, app(["/api/webhooks/ashby"]))).ok).toBe(true);
  });

  test.concurrent("route groups, dynamic segments and catch-alls are found as Next.js serves them", async () => {
    expect((await run({ "app/(hooks)/api/webhooks/ashby/route.ts": VERIFIES }, app(["/api/webhooks/ashby"]))).ok).toBe(true);
    expect((await run({ "app/api/webhooks/[provider]/route.ts": VERIFIES }, app(["/api/webhooks/ashby"]))).ok).toBe(true);
    expect((await run({ "app/api/[...rest]/route.ts": VERIFIES }, app(["/api/webhooks/ashby"]))).ok).toBe(true);
    // A private folder is not part of the URL.
    expect((await run({ "app/api/_webhooks/ashby/route.ts": VERIFIES }, app(["/api/_webhooks/ashby"]))).ok).toBe(false);
  });

  test.concurrent("a bad list fails", async () => {
    const route = { "app/api/webhooks/ashby/route.ts": VERIFIES };
    expect((await run(route, app("/api/webhooks/ashby"))).ok).toBe(false);
    expect((await run(route, app(["/webhooks/ashby"]))).ok).toBe(false);
    expect((await run(route, app(["/api/webhooks/ashby/"]))).ok).toBe(false);
    expect((await run(route, app(["/api/webhooks/ashby", "/api/webhooks/ashby"]))).ok).toBe(false);
    expect((await run(route, app(Array.from({ length: 11 }, (_, i) => `/api/h${i}`)))).ok).toBe(false);
  });

  test.concurrent("the starter itself passes, and bun run check runs it", async () => {
    const hooks = await import(join(STARTER, "scripts/check-webhooks.mjs"));
    expect(hooks.checkWebhooks(STARTER)).toEqual([]);
    const pkg = JSON.parse(readFileSync(join(STARTER, "package.json"), "utf8"));
    expect(pkg.scripts.check).toContain("bun run check-webhooks");
  });
});

describe("migration order", () => {
  const file = (name, sql = `create table ${name.replace(/\W/g, "_")} ();`) => ({ name, sql });
  const applied = (f) => ({ name: f.name, hash: migrations.hashSql(f.sql) });

  test("pending migrations run in file-name order", () => {
    const files = [file("0002_c.sql"), file("0000_a.sql"), file("0001_b.sql")];
    expect(migrations.planMigrations(files, []).map((m) => m.name)).toEqual(["0000_a.sql", "0001_b.sql", "0002_c.sql"]);
  });

  test("applied migrations are skipped, so running again does nothing", () => {
    const files = [file("0000_a.sql"), file("0001_b.sql")];
    expect(migrations.planMigrations(files, [applied(files[0])]).map((m) => m.name)).toEqual(["0001_b.sql"]);
    expect(migrations.planMigrations(files, files.map(applied))).toEqual([]);
  });

  test("an edited or deleted applied migration stops the run", () => {
    const a = file("0000_a.sql");
    expect(() => migrations.planMigrations([{ ...a, sql: a.sql + " " }], [applied(a)])).toThrow(/changed/);
    expect(() => migrations.planMigrations([], [applied(a)])).toThrow(/gone/);
  });

  test("a new migration sorting before an applied one stops the run", () => {
    const files = [file("0000_a.sql"), file("0001_b.sql"), file("0002_c.sql")];
    expect(() => migrations.planMigrations(files, [applied(files[0]), applied(files[2])])).toThrow(/sorts before/);
  });

  test("statements split on drizzle's breakpoints", () => {
    const sql = "create table a ();\n--> statement-breakpoint\ncreate index i on a (x);\n--> statement-breakpoint\n";
    expect(migrations.splitStatements(sql)).toEqual(["create table a ();", "create index i on a (x);"]);
  });
});

test("scripts/visit.mjs signs a request the starter's proxy accepts", async () => {
  const { signedHeaders } = await import("../apps/agents/flue/template-app/scripts/visit.mjs");
  const { verifyGatewayHeaders } = await import("../apps/agents/flue/template-app/src/casuro/signature.ts");
  const now = Date.now();
  const visitor = { id: "u1", email: "a@b.test", name: "Ann", role: "member" };
  const headers = signedHeaders({ appId: "app1", secret: "s3cret", method: "post", pathname: "/api/notes", visitor, now });
  const h = new Headers(headers);
  const ok = verifyGatewayHeaders(h, { CASURO_APP_ID: "app1", CASURO_GATEWAY_SECRET: "s3cret" }, now, { method: "POST", pathname: "/api/notes" });
  const wrongPath = verifyGatewayHeaders(h, { CASURO_APP_ID: "app1", CASURO_GATEWAY_SECRET: "s3cret" }, now, { method: "POST", pathname: "/other" });
  expect(ok).toEqual({ ok: true, visitor });
  expect(wrongPath.ok).toBe(false);
});
