import { afterEach, beforeEach, expect, test } from "bun:test";
import { FlyMachines, FLY_API_BASE } from "../apps/web/convex/microApps/providers/fly.ts";
import { NeonDatabases, NEON_API_BASE } from "../apps/web/convex/microApps/providers/neon.ts";
import { TigrisFiles, TIGRIS_IAM_ENDPOINT } from "../apps/web/convex/microApps/providers/tigris.ts";
import { FakeProviders } from "../apps/web/convex/microApps/providers/fake.ts";
import { providersFromEnv } from "../apps/web/convex/microApps/providers/index.ts";
import { ProviderError } from "../apps/web/convex/microApps/providers/types.ts";
import { httpRequest, redact } from "../apps/web/convex/microApps/providers/http.ts";
import { presignUrl, sha256Hex, signHeaders, EMPTY_SHA256 } from "../apps/web/convex/microApps/providers/sigv4.ts";

// A fetch that answers from a list of routes and records every request.
const realFetch = globalThis.fetch;
let requests;
let routes;

function route(method, match, answer) {
  routes.push({ method, match, answer });
}

function json(status, body, headers = {}) {
  return new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

beforeEach(() => {
  requests = [];
  routes = [];
  globalThis.fetch = async (url, init = {}) => {
    const u = new URL(String(url));
    const req = {
      method: init.method ?? "GET",
      url: u,
      host: u.host,
      path: u.pathname,
      headers: Object.fromEntries(Object.entries(init.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v])),
      body: init.body ? (() => { try { return JSON.parse(init.body); } catch { return init.body; } })() : undefined,
      signal: init.signal,
    };
    requests.push(req);
    // The first route that matches and is not used up answers.
    // A route names a path, or a pattern matched against host, path and query.
    const r = routes.find(
      (r) => r.method === req.method && (typeof r.match === "string" ? req.path === r.match : r.match.test(u.host + req.path + u.search)) && !r.used,
    );
    if (!r) return json(500, { error: `no route for ${req.method} ${req.path}` });
    if (r.once) r.used = true;
    return typeof r.answer === "function" ? r.answer(req) : r.answer.clone();
  };
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

const fast = { retryDelayMs: 0, timeoutMs: 2_000 };
const flyPath = (p) => new URL(FLY_API_BASE).pathname + p;
const neonPath = (p) => new URL(NEON_API_BASE).pathname + p;
const sent = (method, path) => requests.filter((r) => r.method === method && r.path === path);

// ---------------------------------------------------------------- SigV4

test("SigV4 presigned URL matches AWS's published example", async () => {
  // https://docs.aws.amazon.com/AmazonS3/latest/API/sigv4-query-string-auth.html
  const url = await presignUrl({
    method: "GET",
    origin: "https://examplebucket.s3.amazonaws.com",
    path: "/test.txt",
    region: "us-east-1",
    credentials: { accessKeyId: "AKIAIOSFODNN7EXAMPLE", secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY" },
    expiresSeconds: 86400,
    at: new Date("2013-05-24T00:00:00Z"),
  });
  expect(url).toBe(
    "https://examplebucket.s3.amazonaws.com/test.txt?X-Amz-Algorithm=AWS4-HMAC-SHA256" +
      "&X-Amz-Credential=AKIAIOSFODNN7EXAMPLE%2F20130524%2Fus-east-1%2Fs3%2Faws4_request" +
      "&X-Amz-Date=20130524T000000Z&X-Amz-Expires=86400&X-Amz-SignedHeaders=host" +
      "&X-Amz-Signature=aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404",
  );
});

test("SigV4 header signing matches AWS's published GET Object example", async () => {
  // https://docs.aws.amazon.com/AmazonS3/latest/API/sig-v4-header-based-auth.html
  const headers = await signHeaders({
    method: "GET",
    origin: "https://examplebucket.s3.amazonaws.com",
    path: "/test.txt",
    region: "us-east-1",
    credentials: { accessKeyId: "AKIAIOSFODNN7EXAMPLE", secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY" },
    headers: { range: "bytes=0-9" },
    payloadHash: EMPTY_SHA256,
    at: new Date("2013-05-24T00:00:00Z"),
  });
  expect(headers.authorization).toBe(
    "AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request," +
      "SignedHeaders=host;range;x-amz-content-sha256;x-amz-date," +
      "Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41",
  );
});

// ---------------------------------------------------------------- HTTP helper

test("retries once on 503, then succeeds", async () => {
  route("GET", "/x", json(503, { error: "busy" }));
  routes[0].once = true;
  route("GET", "/x", json(200, { ok: true }));
  const res = await httpRequest({ provider: "fly", operation: "t", method: "GET", url: "https://h.example/x" }, fast);
  expect(res.json).toEqual({ ok: true });
  expect(requests.length).toBe(2);
});

test("a second 503 is not retried again and surfaces as a ProviderError", async () => {
  route("GET", "/x", json(503, { error: "busy" }));
  const err = await httpRequest({ provider: "neon", operation: "t", method: "GET", url: "https://h.example/x" }, fast).catch((e) => e);
  expect(err).toBeInstanceOf(ProviderError);
  expect(err.status).toBe(503);
  expect(err.provider).toBe("neon");
  expect(requests.length).toBe(2);
});

test("a 4xx is not retried", async () => {
  route("GET", "/x", json(400, { error: "bad" }));
  await expect(httpRequest({ provider: "fly", operation: "t", method: "GET", url: "https://h.example/x" }, fast)).rejects.toThrow("bad");
  expect(requests.length).toBe(1);
});

test("a call that never answers times out (and is retried once)", async () => {
  route("GET", "/x", (req) => new Promise((_, reject) => req.signal.addEventListener("abort", () => reject(new Error("aborted")))));
  const err = await httpRequest(
    { provider: "fly", operation: "t", method: "GET", url: "https://h.example/x" },
    { retryDelayMs: 0, timeoutMs: 20 },
  ).catch((e) => e);
  expect(err).toBeInstanceOf(ProviderError);
  expect(err.status).toBe(0);
  expect(err.message).toContain("no answer within 20 ms");
  expect(requests.length).toBe(2);
});

test("error messages never carry tokens, passwords or connection strings", async () => {
  const token = "FlyV1 fm2_lJPECAAAAAAAAsecretmacaroon";
  route(
    "POST",
    "/x",
    json(400, {
      error: `token ${token} rejected; db postgresql://app:hunter2@ep-x.neon.tech/app; password: "hunter2"; key sk_live_abcdef`,
    }),
  );
  const err = await httpRequest(
    { provider: "fly", operation: "t", method: "POST", url: "https://h.example/x", body: {}, secrets: ["sk_live_abcdef"] },
    fast,
  ).catch((e) => e);
  expect(err).toBeInstanceOf(ProviderError);
  for (const leak of ["fm2_", "hunter2", "postgresql://", "sk_live_abcdef"]) expect(err.message).not.toContain(leak);
  expect(redact("X-Amz-Signature=abc123&X-Amz-Security-Token=tok")).not.toMatch(/abc123|tok$/);
});

// ---------------------------------------------------------------- Fly

const flyConfig = { apiToken: "fly-token-123456", orgSlug: "casuro-apps", region: "iad" };

test("fly createApp: creates the app, both addresses and a deploy token", async () => {
  route("GET", flyPath("/apps/acme-crm"), json(404, { error: "Could not find App" }));
  route("POST", flyPath("/apps"), json(201, { id: "acme-crm", created_at: 1 }));
  route("GET", flyPath("/apps/acme-crm/ip_assignments"), json(200, { ips: [] }));
  route("POST", flyPath("/apps/acme-crm/ip_assignments"), json(200, { ip: "1.2.3.4" }));
  route("POST", flyPath("/apps/acme-crm/deploy_token"), json(200, { token: "FlyV1 fm2_deploy" }));

  const fly = new FlyMachines(flyConfig, fast);
  const out = await fly.createApp({ name: "acme-crm" });
  expect(out).toEqual({ appName: "acme-crm", url: "https://acme-crm.fly.dev", deployToken: "FlyV1 fm2_deploy" });

  const [create] = sent("POST", flyPath("/apps"));
  expect(create.body).toMatchObject({ name: "acme-crm", org_slug: "casuro-apps", idempotency_key: "casuro-acme-crm" });
  // Fly refuses a create carrying both `name` and `app_name`.
  expect(create.body).not.toHaveProperty("app_name");
  expect(create.headers.authorization).toBe("Bearer fly-token-123456");
  expect(sent("POST", flyPath("/apps/acme-crm/ip_assignments")).map((r) => r.body)).toEqual([
    { type: "shared_v4" },
    { type: "v6" },
  ]);
  expect(sent("POST", flyPath("/apps/acme-crm/deploy_token")).length).toBe(1);
});

test("fly createApp is idempotent: an existing app of ours is reused, addresses not reallocated", async () => {
  route("GET", flyPath("/apps/acme-crm"), json(200, { name: "acme-crm", organization: { slug: "casuro-apps" } }));
  route(
    "GET",
    flyPath("/apps/acme-crm/ip_assignments"),
    json(200, { ips: [{ ip: "66.241.1.1", shared: true }, { ip: "2a09:8280:1::1", shared: false, region: "global" }] }),
  );
  route("POST", flyPath("/apps/acme-crm/deploy_token"), json(200, { token: "FlyV1 fm2_deploy" }));
  const fly = new FlyMachines({ ...flyConfig, apiToken: "FlyV1 fm2_orgtoken" }, fast);
  const out = await fly.createApp({ name: "acme-crm" });
  expect(out.url).toBe("https://acme-crm.fly.dev");
  expect(sent("POST", flyPath("/apps")).length).toBe(0);
  expect(sent("POST", flyPath("/apps/acme-crm/ip_assignments")).length).toBe(0);
  // An org token already carries its scheme.
  expect(requests[0].headers.authorization).toBe("FlyV1 fm2_orgtoken");
});

test("fly createApp: name_taken by an earlier attempt of ours is success; by someone else is an error", async () => {
  route("GET", flyPath("/apps/acme-crm"), json(404, {}));
  routes[0].once = true;
  route("POST", flyPath("/apps"), json(422, { error: "taken", status: "name_taken" }));
  route("GET", flyPath("/apps/acme-crm"), json(200, { name: "acme-crm", organization: { slug: "casuro-apps" } }));
  route("GET", flyPath("/apps/acme-crm/ip_assignments"), json(200, { ips: [{ ip: "66.1.1.1", shared: true }, { ip: "2a09::1" }] }));
  route("POST", flyPath("/apps/acme-crm/deploy_token"), json(200, { token: "FlyV1 x" }));
  await new FlyMachines(flyConfig, fast).createApp({ name: "acme-crm" });

  routes = [];
  route("GET", flyPath("/apps/other"), json(404, {}));
  route("POST", flyPath("/apps"), json(422, { error: "taken", status: "name_taken" }));
  const err = await new FlyMachines(flyConfig, fast).createApp({ name: "other" }).catch((e) => e);
  expect(err).toBeInstanceOf(ProviderError);
  expect(err.status).toBe(422);
});

test("fly deploy: sets secrets, removes stale ones, creates the one machine with autostop on port 3000", async () => {
  route("GET", flyPath("/apps/acme-crm/secrets"), json(200, { secrets: [{ name: "OLD_KEY" }, { name: "DATABASE_URL" }] }));
  route("POST", flyPath("/apps/acme-crm/secrets"), json(200, { version: 7 }));
  route("GET", flyPath("/apps/acme-crm/machines"), json(200, []));
  route("POST", flyPath("/apps/acme-crm/machines"), json(200, { id: "m-1", name: "web" }));

  const fly = new FlyMachines(flyConfig, fast);
  const out = await fly.deploy({
    appName: "acme-crm",
    image: "registry.fly.io/acme-crm:release-1",
    env: { CASURO_SPACE: "live" },
    secrets: { DATABASE_URL: "postgresql://u:p@h/db" },
    size: "shared-1x-512",
  });
  expect(out).toEqual({ machineId: "m-1" });
  expect(sent("POST", flyPath("/apps/acme-crm/secrets"))[0].body).toEqual({
    values: { DATABASE_URL: "postgresql://u:p@h/db", OLD_KEY: null },
  });
  const create = sent("POST", flyPath("/apps/acme-crm/machines"))[0].body;
  expect(create.region).toBe("iad");
  expect(create.min_secrets_version).toBe(7);
  expect(create.config.image).toBe("registry.fly.io/acme-crm:release-1");
  expect(create.config.env).toEqual({ CASURO_SPACE: "live" });
  expect(JSON.stringify(create.config.env)).not.toContain("postgresql");
  expect(create.config.guest).toEqual({ cpu_kind: "shared", cpus: 1, memory_mb: 512 });
  const [svc] = create.config.services;
  expect(svc).toMatchObject({ internal_port: 3000, autostop: "suspend", autostart: true, min_machines_running: 0 });
  expect(svc.ports).toContainEqual({ port: 443, handlers: ["tls", "http"] });
});

test("fly deploy: an existing machine is updated in place and leftovers removed", async () => {
  route("GET", flyPath("/apps/acme-crm/secrets"), json(200, { secrets: [] }));
  route("POST", flyPath("/apps/acme-crm/secrets"), json(200, { version: 2 }));
  route("GET", flyPath("/apps/acme-crm/machines"), json(200, [
    { id: "m-old", name: "other", state: "stopped" },
    { id: "m-1", name: "web", state: "stopped" },
  ]));
  route("POST", flyPath("/apps/acme-crm/machines/m-1"), json(200, { id: "m-1" }));
  route("DELETE", flyPath("/apps/acme-crm/machines/m-old"), json(200, { ok: true }));
  const out = await new FlyMachines(flyConfig, fast).deploy({
    appName: "acme-crm", image: "img:2", env: {}, secrets: { A: "1" }, size: "shared-1x-256",
  });
  expect(out.machineId).toBe("m-1");
  expect(sent("POST", flyPath("/apps/acme-crm/machines")).length).toBe(0);
  expect(sent("POST", flyPath("/apps/acme-crm/machines/m-1"))[0].body).toMatchObject({ min_secrets_version: 2, config: { image: "img:2" } });
  expect(requests.find((r) => r.method === "DELETE").url.search).toBe("?force=true");
});

test("fly deploy: an image the registry does not list yet is waited for, not failed on", async () => {
  // What Fly answered for release 2 seconds after its push returned.
  const unlisted = json(400, {
    error: 'failed to get manifest registry.fly.io/acme-crm:release-2: request failed: not found [http 404]: {"errors":[{"code":"MANIFEST_UNKNOWN","message":"manifest unknown","detail":"unknown tag=release-2"}]}',
  });
  route("GET", flyPath("/apps/acme-crm/secrets"), json(200, { secrets: [] }));
  route("GET", flyPath("/apps/acme-crm/machines"), json(200, [{ id: "m-1", name: "web", state: "started" }]));
  route("POST", flyPath("/apps/acme-crm/machines/m-1"), unlisted);
  routes[routes.length - 1].once = true;
  route("POST", flyPath("/apps/acme-crm/machines/m-1"), unlisted);
  routes[routes.length - 1].once = true;
  route("POST", flyPath("/apps/acme-crm/machines/m-1"), json(200, { id: "m-1" }));
  const out = await new FlyMachines(flyConfig, fast).deploy({
    appName: "acme-crm", image: "registry.fly.io/acme-crm:release-2", env: {}, secrets: {}, size: "shared-1x-256",
  });
  expect(out.machineId).toBe("m-1");
  expect(sent("POST", flyPath("/apps/acme-crm/machines/m-1")).length).toBe(3);

  // A tag that never appears is still an error, and so is any other 400.
  routes = [];
  requests.length = 0;
  route("GET", flyPath("/apps/acme-crm/secrets"), json(200, { secrets: [] }));
  route("GET", flyPath("/apps/acme-crm/machines"), json(200, [{ id: "m-1", name: "web", state: "started" }]));
  route("POST", flyPath("/apps/acme-crm/machines/m-1"), unlisted);
  const missing = await new FlyMachines(flyConfig, fast)
    .deploy({ appName: "acme-crm", image: "registry.fly.io/acme-crm:release-9", env: {}, secrets: {}, size: "shared-1x-256" })
    .catch((e) => e);
  expect(missing).toBeInstanceOf(ProviderError);
  expect(sent("POST", flyPath("/apps/acme-crm/machines/m-1")).length).toBe(8);

  routes = [];
  requests.length = 0;
  route("GET", flyPath("/apps/acme-crm/secrets"), json(200, { secrets: [] }));
  route("GET", flyPath("/apps/acme-crm/machines"), json(200, [{ id: "m-1", name: "web", state: "started" }]));
  route("POST", flyPath("/apps/acme-crm/machines/m-1"), json(400, { error: "invalid config" }));
  const refused = await new FlyMachines(flyConfig, fast)
    .deploy({ appName: "acme-crm", image: "img:3", env: {}, secrets: {}, size: "shared-1x-256" })
    .catch((e) => e);
  expect(refused).toBeInstanceOf(ProviderError);
  expect(sent("POST", flyPath("/apps/acme-crm/machines/m-1")).length).toBe(1);
});

test("fly stop, start and destroyApp", async () => {
  route("GET", flyPath("/apps/acme-crm/machines"), json(200, [{ id: "m-1", state: "started" }]));
  route("POST", flyPath("/apps/acme-crm/machines/m-1/stop"), json(200, { ok: true }));
  route("POST", flyPath("/apps/acme-crm/machines/m-1/start"), json(200, {}));
  route("DELETE", flyPath("/apps/acme-crm"), json(404, { error: "gone" }));
  const fly = new FlyMachines(flyConfig, fast);
  await fly.stop({ appName: "acme-crm" });
  expect(sent("POST", flyPath("/apps/acme-crm/machines/m-1/stop")).length).toBe(1);
  await fly.start({ appName: "acme-crm" }); // already started: nothing to do
  expect(sent("POST", flyPath("/apps/acme-crm/machines/m-1/start")).length).toBe(0);
  await fly.destroyApp({ appName: "acme-crm" }); // already gone counts as done
  expect(requests.at(-1).url.search).toBe("?force=true");
  await expect(fly.stop({ appName: "Bad Name" })).rejects.toBeInstanceOf(ProviderError);
});

// ---------------------------------------------------------------- Neon

const neonConfig = { apiKey: "neon-key-abcdef", orgId: "org-casuro", region: "aws-us-east-2" };
const neonOpts = { ...fast, pollIntervalMs: 0 };

function neonUriRoute() {
  route("GET", /\/connection_uri\?/, (req) =>
    json(200, { uri: `postgresql://app:pw@${req.url.searchParams.get("branch_id")}-pooler.neon.tech/app?sslmode=require` }),
  );
}

test("neon createProject: live default branch, preview from it, pooled URIs", async () => {
  route("GET", neonPath("/projects"), json(200, { projects: [{ id: "p-other", name: "app-acme-crm-old" }] }));
  route("POST", neonPath("/projects"), json(201, {
    project: { id: "p-1" }, branch: { id: "br-live" }, operations: [{ id: "op-1", status: "running" }],
  }));
  route("GET", neonPath("/projects/p-1/operations/op-1"), json(200, { operation: { id: "op-1", status: "finished" } }));
  route("GET", neonPath("/projects/p-1/branches"), json(200, { branches: [{ id: "br-live", name: "live", default: true }] }));
  route("POST", neonPath("/projects/p-1/branches"), json(201, { branch: { id: "br-preview" }, operations: [] }));
  neonUriRoute();

  const neon = new NeonDatabases(neonConfig, neonOpts);
  const out = await neon.createProject({ name: "app-acme-crm" });
  expect(out).toEqual({
    projectId: "p-1",
    live: { branchId: "br-live", connectionUri: "postgresql://app:pw@br-live-pooler.neon.tech/app?sslmode=require" },
    preview: { branchId: "br-preview", connectionUri: "postgresql://app:pw@br-preview-pooler.neon.tech/app?sslmode=require" },
  });
  const list = sent("GET", neonPath("/projects"))[0];
  expect(list.url.searchParams.get("search")).toBe("app-acme-crm");
  expect(list.url.searchParams.get("org_id")).toBe("org-casuro");
  expect(list.headers.authorization).toBe("Bearer neon-key-abcdef");
  expect(sent("POST", neonPath("/projects"))[0].body).toEqual({
    project: {
      name: "app-acme-crm",
      region_id: "aws-us-east-2",
      org_id: "org-casuro",
      branch: { name: "live", database_name: "app", role_name: "app" },
    },
  });
  expect(sent("POST", neonPath("/projects/p-1/branches"))[0].body).toEqual({
    branch: { name: "preview", parent_id: "br-live" },
    endpoints: [{ type: "read_write" }],
  });
  const uri = requests.find((r) => r.path.endsWith("/connection_uri"));
  expect(Object.fromEntries(uri.url.searchParams)).toEqual({
    branch_id: "br-live", database_name: "app", role_name: "app", pooled: "true",
  });
});

test("neon createProject is idempotent: an existing project and preview branch are reused", async () => {
  route("GET", neonPath("/projects"), json(200, { projects: [{ id: "p-1", name: "app-acme-crm" }] }));
  route("GET", neonPath("/projects/p-1/branches"), json(200, {
    branches: [{ id: "br-live", name: "live", default: true }, { id: "br-preview", name: "preview" }],
  }));
  neonUriRoute();
  const out = await new NeonDatabases(neonConfig, neonOpts).createProject({ name: "app-acme-crm" });
  expect(out.preview.branchId).toBe("br-preview");
  expect(requests.filter((r) => r.method === "POST").length).toBe(0);
});

test("neon createBranch, resetBranch, deleteBranch, deleteProject", async () => {
  route("GET", neonPath("/projects/p-1/branches"), json(200, { branches: [{ id: "br-live", name: "live" }] }));
  route("POST", neonPath("/projects/p-1/branches"), json(201, { branch: { id: "br-scratch" }, operations: [{ id: "op-2", status: "finished" }] }));
  neonUriRoute();
  const neon = new NeonDatabases(neonConfig, neonOpts);
  const b = await neon.createBranch({ projectId: "p-1", parentBranchId: "br-live", name: "release-3" });
  expect(b.branchId).toBe("br-scratch");
  expect(sent("POST", neonPath("/projects/p-1/branches"))[0].body.branch).toEqual({ name: "release-3", parent_id: "br-live" });

  route("GET", neonPath("/projects/p-1/branches/br-live"), json(200, { branch: { id: "br-live", name: "live" } }));
  route("POST", neonPath("/projects/p-1/branches/br-live/restore"), json(200, { branch: {}, operations: [] }));
  const at = Date.UTC(2026, 10, 20, 8, 0, 0);
  await neon.resetBranch({ projectId: "p-1", branchId: "br-live", toTimestamp: at });
  const restore = sent("POST", neonPath("/projects/p-1/branches/br-live/restore"))[0].body;
  expect(restore.source_branch_id).toBe("br-live");
  expect(restore.source_timestamp).toBe("2026-11-20T08:00:00.000Z");
  expect(restore.preserve_under_name).toMatch(/^live-before-\d{8}T\d{6}Z$/);

  route("DELETE", neonPath("/projects/p-1/branches/br-scratch"), new Response(null, { status: 204 }));
  await neon.deleteBranch({ projectId: "p-1", branchId: "br-scratch" });
  route("DELETE", neonPath("/projects/p-1"), json(404, { message: "not found" }));
  await neon.deleteProject({ projectId: "p-1" });
});

test("neon findProjects: every project of exactly that name", async () => {
  route("GET", neonPath("/projects"), json(200, {
    projects: [{ id: "p-1", name: "casuro-app1" }, { id: "p-2", name: "casuro-app12" }, { id: "p-3", name: "casuro-app1" }],
  }));
  expect(await new NeonDatabases(neonConfig, neonOpts).findProjects({ name: "casuro-app1" })).toEqual(["p-1", "p-3"]);
});

test("neon: a failed operation is an error", async () => {
  route("GET", neonPath("/projects"), json(200, { projects: [] }));
  route("POST", neonPath("/projects"), json(201, { project: { id: "p-9" }, operations: [{ id: "op-9", status: "failed" }] }));
  await expect(new NeonDatabases(neonConfig, neonOpts).createProject({ name: "x" })).rejects.toBeInstanceOf(ProviderError);
});

// ---------------------------------------------------------------- Tigris

const tigrisConfig = {
  accessKeyId: "tid_admin",
  secretAccessKey: "tsec_admin_secret",
  platformBucket: "casuro-platform",
};
const fixedNow = () => new Date("2026-11-20T08:00:00Z");
const tigrisOpts = { ...fast, now: fixedNow, env: {} };
const iamHost = new URL(TIGRIS_IAM_ENDPOINT).host;
const iam = (action) => requests.filter((r) => r.host === iamHost && r.url.search === `?${action}`);
const form = (req) => Object.fromEntries(new URLSearchParams(req.body));
const xml = (body, status = 200) => new Response(body, { status, headers: { "content-type": "application/xml" } });

// The IAM routes of an organization holding `keys`, recording deletes and creates.
function iamRoutes(keys = []) {
  const made = [];
  route("POST", /^iam\.storage\.dev\/\?Detailed=$/, () => json(200, { Keys: keys, IsTruncated: false, Marker: "" }));
  route("POST", /^iam\.storage\.dev\/\?Action=DeleteAccessKey$/, (req) => {
    const id = form(req).AccessKeyId;
    keys.splice(keys.findIndex((k) => k.access_key_id === id), 1);
    return json(200, {});
  });
  route("POST", /^iam\.storage\.dev\/\?Action=CreateAccessKeyWithBucketsRole$/, (req) => {
    const r = JSON.parse(form(req).Req);
    const id = `tid_new${made.length + 1}`;
    made.push(r);
    keys.push({ access_key_id: id, username: r.name });
    return json(200, { CreateAccessKeyResult: { AccessKey: { AccessKeyId: id, SecretAccessKey: `tsec_${id}`, UserName: r.name } } });
  });
  return made;
}

test("tigris createPrefix: makes the space's bucket and a key with ReadWrite on it alone", async () => {
  route("PUT", /^casuro-k57abc-live\.t3\.storage\.dev\/$/, new Response(null, { status: 200 }));
  const made = iamRoutes([{ access_key_id: "tid_other", username: "casuro-other-live" }]);
  const tigris = new TigrisFiles(tigrisConfig, tigrisOpts);
  const out = await tigris.createPrefix({ appId: "k57abc", space: "live" });
  expect(out).toEqual({
    bucket: "casuro-k57abc-live",
    prefix: "files/",
    endpoint: "https://t3.storage.dev",
    region: "auto",
    accessKeyId: "tid_new1",
    secretAccessKey: "tsec_tid_new1",
  });

  // CreateBucket, virtual-hosted, signed with the admin key.
  const [bucket] = requests;
  expect(bucket.method).toBe("PUT");
  expect(bucket.url.toString()).toBe("https://casuro-k57abc-live.t3.storage.dev/");
  expect(bucket.headers.authorization).toMatch(/^AWS4-HMAC-SHA256 Credential=tid_admin\/20261120\/auto\/s3\/aws4_request,/);

  // The key: the form Tigris's SDK sends, signed over the body's hash.
  const [create] = iam("Action=CreateAccessKeyWithBucketsRole");
  expect(create.url.origin).toBe(TIGRIS_IAM_ENDPOINT);
  expect(create.headers["content-type"]).toBe("application/x-www-form-urlencoded");
  expect(create.headers["x-amz-content-sha256"]).toBe(await sha256Hex(create.body));
  expect(create.headers.authorization).toMatch(/^AWS4-HMAC-SHA256 Credential=tid_admin\/20261120\/auto\/s3\/aws4_request,SignedHeaders=accept;content-type;host;/);
  expect(Object.keys(form(create))).toEqual(["Req"]);
  const req = JSON.parse(form(create).Req);
  expect(req).toEqual({
    req_uuid: expect.stringMatching(/^[0-9a-f-]{36}$/),
    name: "casuro-k57abc-live",
    // ReadWrite: objects only, so the app cannot make its bucket public.
    buckets_role: [{ bucket: "casuro-k57abc-live", role: "ReadWrite" }],
    access_key_scope: 1,
  });
  expect(made.length).toBe(1);
  // Another app's key is left alone.
  expect(iam("Action=DeleteAccessKey").length).toBe(0);
  for (const r of requests) expect(JSON.stringify(r)).not.toContain("tsec_admin_secret");
});

test("tigris createPrefix sets the bucket's CORS to the space's own address, with a SHA-256 checksum", async () => {
  route("PUT", /^casuro-k57abc-preview\.t3\.storage\.dev\/$/, new Response(null, { status: 200 }));
  route("PUT", /^casuro-k57abc-preview\.t3\.storage\.dev\/\?cors=$/, new Response(null, { status: 200 }));
  iamRoutes([]);
  const tigris = new TigrisFiles(tigrisConfig, tigrisOpts);
  await tigris.createPrefix({ appId: "k57abc", space: "preview", origins: ["https://notes--preview.apps.test"] });
  const cors = requests.find((r) => r.method === "PUT" && r.url.toString().includes("?cors"));
  expect(cors.body).toContain("<AllowedOrigin>https://notes--preview.apps.test</AllowedOrigin>");
  expect(cors.body).toContain("<AllowedMethod>PUT</AllowedMethod>");
  expect(cors.headers["x-amz-content-sha256"]).toBe(await sha256Hex(cors.body));
  expect(cors.headers["x-amz-checksum-sha256"]).toMatch(/^[A-Za-z0-9+/]{43}=$/);
  // Only an https origin with a plain host is accepted.
  await expect(tigris.createPrefix({ appId: "k57abc", space: "preview", origins: ["https://evil.test/<x>"] })).rejects.toThrow();
});

test("tigris createPrefix is idempotent: a bucket of ours is reused and the space's old key replaced", async () => {
  route("PUT", /^casuro-k57abc-preview\.t3\.storage\.dev\/$/, xml("<Error><Code>BucketAlreadyOwnedByYou</Code></Error>", 409));
  route("GET", /^casuro-k57abc-preview\.t3\.storage\.dev\/\?list-type=2&max-keys=0$/, xml("<ListBucketResult></ListBucketResult>"));
  const keys = [
    { access_key_id: "tid_old", username: "casuro-k57abc-preview" },
    { access_key_id: "tid_live", username: "casuro-k57abc-live" },
  ];
  iamRoutes(keys);
  const tigris = new TigrisFiles(tigrisConfig, tigrisOpts);
  const out = await tigris.createPrefix({ appId: "k57abc", space: "preview" });
  expect(out.bucket).toBe("casuro-k57abc-preview");
  expect(out.accessKeyId).toBe("tid_new1");
  const deleted = iam("Action=DeleteAccessKey").map(form);
  expect(deleted).toEqual([{ Action: "DeleteAccessKey", Version: "2010-05-08", AccessKeyId: "tid_old" }]);
  // The live space's key is another space's: untouched.
  expect(keys.map((k) => k.access_key_id)).toEqual(["tid_live", "tid_new1"]);
  // Twice: still one key for the space.
  await tigris.createPrefix({ appId: "k57abc", space: "preview" });
  expect(keys.filter((k) => k.username === "casuro-k57abc-preview").length).toBe(1);
});

test("tigris createPrefix: a bucket name taken by another account is an error, and no key is made", async () => {
  route("PUT", /\.t3\.storage\.dev\/$/, xml("<Error><Code>BucketAlreadyExists</Code></Error>", 409));
  route("GET", /\.t3\.storage\.dev\/\?/, xml("<Error><Code>AccessDenied</Code></Error>", 403));
  const made = iamRoutes();
  const err = await new TigrisFiles(tigrisConfig, tigrisOpts).createPrefix({ appId: "k57abc", space: "live" }).catch((e) => e);
  expect(err).toBeInstanceOf(ProviderError);
  expect(err.status).toBe(409);
  expect(made.length).toBe(0);
});

test("tigris bucket names come from the app id and the resource prefix, and must be valid", async () => {
  route("PUT", /\.t3\.storage\.dev\/$/, new Response(null, { status: 200 }));
  iamRoutes();
  const staging = new TigrisFiles(tigrisConfig, { ...tigrisOpts, env: { MICRO_APPS_RESOURCE_PREFIX: "Casuro-Staging" } });
  expect((await staging.createPrefix({ appId: "K57abc", space: "live" })).bucket).toBe("casuro-staging-k57abc-live");
  const tigris = new TigrisFiles(tigrisConfig, tigrisOpts);
  for (const appId of ["../x", "a_b", "", "x".repeat(70)]) {
    await expect(tigris.createPrefix({ appId, space: "live" })).rejects.toBeInstanceOf(ProviderError);
  }
  await expect(tigris.createPrefix({ appId: "k57abc" })).rejects.toBeInstanceOf(ProviderError);
});

test("tigris listPlatformObjects: every page of one folder, and only a whole folder of the platform's", async () => {
  const at = (query) => new RegExp(`^casuro-[a-z-]*\\.t3\\.storage\\.dev/\\?.*${query}`);
  route("GET", at("continuation-token=next"), xml("<ListBucketResult><Key>_platform/repos/k5/b.bundle</Key><IsTruncated>false</IsTruncated></ListBucketResult>"));
  route("GET", at("prefix=_platform%2Frepos%2Fk5%2F$"), xml("<ListBucketResult><Key>_platform/repos/k5/a.bundle</Key><IsTruncated>true</IsTruncated><NextContinuationToken>next</NextContinuationToken></ListBucketResult>"));
  const tigris = new TigrisFiles(tigrisConfig, tigrisOpts);
  expect(await tigris.listPlatformObjects({ prefix: "_platform/repos/k5/" })).toEqual(["_platform/repos/k5/a.bundle", "_platform/repos/k5/b.bundle"]);
  expect(requests.every((r) => r.url.searchParams.get("prefix") === "_platform/repos/k5/")).toBe(true);
  for (const prefix of ["_platform/", "_platform/repos/k5", "files/x/", "_platform/../"]) {
    await expect(tigris.listPlatformObjects({ prefix })).rejects.toBeInstanceOf(ProviderError);
  }
});

test("tigris deletePrefix: both spaces' keys, then both buckets with their objects", async () => {
  const keys = [
    { access_key_id: "tid_l", username: "casuro-k57abc-live" },
    { access_key_id: "tid_p", username: "casuro-k57abc-preview" },
    { access_key_id: "tid_x", username: "casuro-other-live" },
  ];
  iamRoutes(keys);
  route("DELETE", /^casuro-k57abc-live\.t3\.storage\.dev\/$/, new Response(null, { status: 204 }));
  route("DELETE", /^casuro-k57abc-preview\.t3\.storage\.dev\/$/, xml("<Error><Code>NoSuchBucket</Code></Error>", 404));
  await new TigrisFiles(tigrisConfig, tigrisOpts).deletePrefix({ appId: "k57abc" });

  expect(iam("Action=DeleteAccessKey").map((r) => form(r).AccessKeyId)).toEqual(["tid_l", "tid_p"]);
  expect(keys.map((k) => k.access_key_id)).toEqual(["tid_x"]);
  const drops = requests.filter((r) => r.method === "DELETE");
  expect(drops.map((r) => r.url.toString())).toEqual([
    "https://casuro-k57abc-live.t3.storage.dev/",
    "https://casuro-k57abc-preview.t3.storage.dev/", // already gone counts as done
  ]);
  expect(drops[0].headers["tigris-force-delete"]).toBe("true");
  expect(drops[0].headers.authorization).toContain("SignedHeaders=host;tigris-force-delete;x-amz-content-sha256;x-amz-date");
});

test("tigris deletePrefix: a bucket still not empty is emptied page by page, then deleted", async () => {
  iamRoutes();
  const page1 = `<?xml version="1.0"?><ListBucketResult><Contents><Key>files/a.png</Key></Contents><Contents><Key>files/b &amp; c.txt</Key></Contents><IsTruncated>true</IsTruncated><NextContinuationToken>tok2</NextContinuationToken></ListBucketResult>`;
  const page2 = `<?xml version="1.0"?><ListBucketResult><Contents><Key>files/d.txt</Key></Contents><IsTruncated>false</IsTruncated></ListBucketResult>`;
  route("DELETE", /^casuro-k57abc-live\.t3\.storage\.dev\/$/, xml("<Error><Code>BucketNotEmpty</Code></Error>", 409));
  routes.at(-1).once = true;
  route("GET", /^casuro-k57abc-live\.t3\.storage\.dev\/\?/, (req) => xml(req.url.searchParams.get("continuation-token") ? page2 : page1));
  route("DELETE", /^casuro-k57abc-live\.t3\.storage\.dev\/files\//, new Response(null, { status: 204 }));
  route("DELETE", /^casuro-k57abc-live\.t3\.storage\.dev\/$/, new Response(null, { status: 204 }));
  route("DELETE", /^casuro-k57abc-preview\.t3\.storage\.dev\/$/, new Response(null, { status: 204 }));
  await new TigrisFiles(tigrisConfig, tigrisOpts).deletePrefix({ appId: "k57abc" });

  const live = requests.filter((r) => r.host === "casuro-k57abc-live.t3.storage.dev");
  expect(live.map((r) => `${r.method} ${r.path}`)).toEqual([
    "DELETE /",
    "GET /",
    "DELETE /files/a.png",
    "DELETE /files/b%20%26%20c.txt",
    "GET /",
    "DELETE /files/d.txt",
    "DELETE /",
  ]);
  expect(live[1].url.searchParams.get("list-type")).toBe("2");
  expect(live[4].url.searchParams.get("continuation-token")).toBe("tok2");
  await expect(new TigrisFiles(tigrisConfig, tigrisOpts).deletePrefix({ appId: "../x" })).rejects.toBeInstanceOf(ProviderError);
});

test("tigris presign: the platform bucket, only keys under _platform/, 15 minutes, content type signed when given", async () => {
  const tigris = new TigrisFiles(tigrisConfig, { now: fixedNow });
  const put = new URL(await tigris.presignPut({ key: "_platform/repos/k57abc.bundle", contentType: "application/octet-stream" }));
  expect(put.origin + put.pathname).toBe("https://casuro-platform.t3.storage.dev/_platform/repos/k57abc.bundle");
  expect(put.searchParams.get("X-Amz-Expires")).toBe("900");
  expect(put.searchParams.get("X-Amz-SignedHeaders")).toBe("content-type;host");
  expect(put.searchParams.get("X-Amz-Credential")).toBe("tid_admin/20261120/auto/s3/aws4_request");
  expect(put.searchParams.get("X-Amz-Security-Token")).toBeNull();
  expect(put.searchParams.get("X-Amz-Signature")).toMatch(/^[0-9a-f]{64}$/);
  expect(put.toString()).not.toContain("tsec_admin_secret");

  const bare = new URL(await tigris.presignPut({ key: "_platform/repos/k57abc.bundle", contentType: "" }));
  expect(bare.searchParams.get("X-Amz-SignedHeaders")).toBe("host");

  const get = new URL(await tigris.presignGet({ key: "_platform/repos/k57abc.bundle" }));
  expect(get.searchParams.get("X-Amz-SignedHeaders")).toBe("host");
  // Deterministic for a fixed clock.
  expect(await tigris.presignGet({ key: "_platform/repos/k57abc.bundle" })).toBe(get.toString());

  // The same signer as AWS's published example, given AWS's inputs.
  const aws = await presignUrl({
    method: "GET",
    origin: "https://examplebucket.s3.amazonaws.com",
    path: "/test.txt",
    region: "us-east-1",
    credentials: { accessKeyId: "AKIAIOSFODNN7EXAMPLE", secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY" },
    expiresSeconds: 86400,
    at: new Date("2013-05-24T00:00:00Z"),
  });
  expect(new URL(aws).searchParams.get("X-Amz-Signature")).toBe("aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404");

  for (const key of ["apps/k57abc/x", "_platform", "_platform/../apps/k57abc/x", "_platform//x", "x/_platform/y"]) {
    await expect(tigris.presignGet({ key })).rejects.toBeInstanceOf(ProviderError);
    await expect(tigris.presignPut({ key, contentType: "text/plain" })).rejects.toBeInstanceOf(ProviderError);
  }
  const badBucket = new TigrisFiles({ ...tigrisConfig, platformBucket: "Not_A_Bucket" }, { now: fixedNow });
  await expect(badBucket.presignGet({ key: "_platform/repos/k57abc.bundle" })).rejects.toBeInstanceOf(ProviderError);
  expect(requests.length).toBe(0);
});

// ---------------------------------------------------------------- Fake and env

test("the fake satisfies the interface and is idempotent", async () => {
  const p = new FakeProviders();
  const a1 = await p.machines.createApp({ name: "acme-crm" });
  const a2 = await p.machines.createApp({ name: "acme-crm" });
  expect(a2).toEqual(a1);
  expect(a1.url).toBe("https://acme-crm.fly.dev");
  const d1 = await p.machines.deploy({ appName: "acme-crm", image: "i:1", env: {}, secrets: { S: "v" }, size: "shared-1x-256" });
  const d2 = await p.machines.deploy({ appName: "acme-crm", image: "i:2", env: {}, secrets: {}, size: "shared-1x-256" });
  expect(d2).toEqual(d1);
  await p.machines.stop({ appName: "acme-crm" });
  expect(p.apps.get("acme-crm").running).toBe(false);
  await p.machines.start({ appName: "acme-crm" });
  await p.machines.destroyApp({ appName: "acme-crm" });
  await p.machines.destroyApp({ appName: "acme-crm" });
  await expect(p.machines.stop({ appName: "acme-crm" })).rejects.toBeInstanceOf(ProviderError);

  const db1 = await p.databases.createProject({ name: "app-acme" });
  expect(await p.databases.createProject({ name: "app-acme" })).toEqual(db1);
  expect(db1.live.connectionUri).toContain("sslmode=require");
  const br = await p.databases.createBranch({ projectId: db1.projectId, parentBranchId: db1.live.branchId, name: "release-1" });
  expect(await p.databases.createBranch({ projectId: db1.projectId, parentBranchId: db1.live.branchId, name: "release-1" })).toEqual(br);
  await p.databases.resetBranch({ projectId: db1.projectId, branchId: db1.live.branchId, toTimestamp: 1 });
  await p.databases.deleteBranch({ projectId: db1.projectId, branchId: br.branchId });
  await p.databases.deleteProject({ projectId: db1.projectId });

  const f1 = await p.files.createPrefix({ appId: "k57abc", space: "live" });
  expect(f1).toMatchObject({ bucket: "casuro-k57abc-live", prefix: "files/" });
  expect(await p.files.createPrefix({ appId: "k57abc", space: "live" })).toEqual(f1);
  const f2 = await p.files.createPrefix({ appId: "k57abc", space: "preview" });
  expect(f2.bucket).toBe("casuro-k57abc-preview");
  expect(f2.accessKeyId).not.toBe(f1.accessKeyId);
  expect(await p.files.presignGet({ key: "_platform/repos/k57abc.bundle" })).toContain("X-Amz-Expires=900");
  await expect(p.files.presignPut({ key: "apps/k57abc/x", contentType: "text/plain" })).rejects.toBeInstanceOf(ProviderError);
  await p.files.deletePrefix({ appId: "k57abc" });
  expect(p.buckets.size).toBe(0);

  expect(p.calls[0]).toEqual({ operation: "machines.createApp", input: { name: "acme-crm" } });
  // The fake records which secrets were set, not their values.
  expect(JSON.stringify(p.calls)).not.toContain('"v"');
});

test("providersFromEnv: the fake when asked, else a clear error for missing configuration", async () => {
  const fake = providersFromEnv({ MICRO_APPS_PROVIDERS: "fake" });
  expect(fake).toBeInstanceOf(FakeProviders);
  expect(providersFromEnv({ MICRO_APPS_PROVIDERS: "fake" })).toBe(fake);

  const real = providersFromEnv({ NEON_API_KEY: "k" });
  const err = await real.machines.createApp({ name: "x" }).catch((e) => e);
  expect(err).toBeInstanceOf(ProviderError);
  expect(err.message).toContain("FLY_API_TOKEN");
  const files = await real.files.presignGet({ key: "_platform/x" }).catch((e) => e);
  expect(files).toBeInstanceOf(ProviderError);
  expect(files.message).toContain("MICRO_APPS_TIGRIS_ACCESS_KEY_ID");
  expect(requests.length).toBe(0);
});

test("fly logs: what the app printed, oldest first, with the platform's own token", async () => {
  const line = (timestamp, message, level = "info") => ({ id: "x", attributes: { timestamp, message, level } });
  route("GET", /^api\.fly\.io\/api\/v1\/apps\/acme-crm\/logs\?/, json(200, { data: [line("2026-12-30T10:00:02Z", "Error: no visitor", "error"), line("2026-12-30T10:00:01Z", "\u001b[33mGET\u001b[0m /"), line("2026-12-30T10:00:01Z", "2026 [01MAZY21THV2VC28NC51YV50ME:fc_api] API server started."), line("2026-12-30T10:00:03Z", "")], meta: { next_token: "n" } }));
  const fly = new FlyMachines(flyConfig, fast);
  expect((await fly.logs({ appName: "acme-crm" })).map((l) => [l.level, l.text])).toEqual([["info", "GET /"], ["error", "Error: no visitor"]]);
  expect(requests[0].headers.authorization).toBe("Bearer fly-token-123456");
  await expect(fly.logs({ appName: "../other" })).rejects.toThrow();
});
