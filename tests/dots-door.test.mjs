import { afterAll, beforeAll, beforeEach, expect, mock, test } from "bun:test";
import { AsyncLocalStorage } from "node:async_hooks";

// The door for OpenAI's Dots (docs/mcp-server.md, "Outside agents"): the real
// routes behind a real HTTP server, driven as ChatGPT drives them (JSON-RPC
// over HTTP, in the words of OpenAI's MCP Events page, and a real MCP client
// for the tools), with stand-ins for Clerk and Convex.

const flueSrc = `${import.meta.dir}/../apps/agents/flue/src`;
const { Client, StreamableHTTPClientTransport } = await import(Bun.resolveSync("@modelcontextprotocol/client", flueSrc));

const SECRET = "test-secret";
const PERSON = "user_ada";
const STRANGER = "user_without_dots";
const TOKENS = { oat_ada: PERSON, oat_stranger: STRANGER, oat_mates: PERSON, oat_new: PERSON, oat_nameless: PERSON };
/** The addresses Clerk says a token was issued for, as its verify call answers; a token not here has none. */
let audiences = {}, clerkAsked = [], asClient = "client_chatgpt";
const jwt = (aud) => ["e30", Buffer.from(JSON.stringify({ aud })).toString("base64url"), "c2ln"].join(".");
const CLIENTS = { oat_mates: "client_claude", oat_new: "client_new", oat_nameless: null };
const STUDIO = "client_studio";
const BRIEF = "Find three quiet cafes near the office.";
const RESULT = "Cafe One, Cafe Two, Cafe Three.";
const TASK = { taskId: "task_1", brief: BRIEF, state: "submitted", createdAt: 1_700_000_000_000 };
const CALLBACK = "https://receiver.example.com/mcp-events/callback_123";
const WHSEC = `whsec_${Buffer.alloc(32, 7).toString("base64")}`;
const EVENT = {
  name: "task.waiting",
  description: "A mate has given you a task.",
  delivery: ["webhook"],
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
  payloadSchema: {
    type: "object",
    properties: { task_id: { type: "string", description: "The task's id, for read_task." } },
    required: ["task_id"],
    additionalProperties: false,
  },
};

// Bun's module mocks last for the whole run, so this one keeps the other
// exports the app imports from Clerk, and is also set by the module's path,
// for when another file has loaded the real one. It reads the request's own
// token, as Clerk's middleware lets the real one do.
const request = new AsyncLocalStorage();
const clerk = () => ({
  currentUser: async () => null,
  clerkClient: async () => ({ users: { deleteUser: async () => undefined } }),
  auth: async () => {
    const token = request.getStore()?.headers.get("authorization")?.replace(/^Bearer /, "");
    if (token === "oat_studio") return { isAuthenticated: true, userId: PERSON, clientId: STUDIO, scopes: [] };
    const userId = TOKENS[token] ?? (token?.startsWith("e30.") ? PERSON : null);
    return { isAuthenticated: !!userId, userId, clientId: !userId ? null : token in CLIENTS ? CLIENTS[token] : asClient, scopes: userId ? ["profile", "email"] : null };
  },
});
mock.module("@clerk/nextjs/server", clerk);
mock.module(Bun.resolveSync("@clerk/nextjs/server", `${import.meta.dir}/../apps/web/src`), clerk);

let clerkServer, convexServer, web, origin;
let calls = [];
/** Which door owns each client, as Convex keeps it: the first one it used. */
let doors = new Map();
const ownedBy = (clientId, door) => {
  if (!doors.has(clientId)) doors.set(clientId, door);
  return doors.get(clientId) === door;
};
let answers = {};
let logs = [];
const saved = {};
const realLog = console.log;
const realError = console.error;
const fetchBefore = globalThis.fetch;

beforeAll(async () => {
  // Real HTTP here, whatever stand-in another file in this process left.
  globalThis.fetch = Bun.fetch;
  convexServer = Bun.serve({
    port: 0,
    async fetch(req) {
      const { path, args } = await req.json();
      calls.push({ kind: new URL(req.url).pathname.split("/").pop(), path, args: args[0] });
      const known = args[0].secret === SECRET && args[0].clerkUserId === PERSON;
      const always = [":unsubscribe", ":isTaskClient"].some((fn) => path.endsWith(fn));
      const value = known || always ? answers[path.split(":")[1]](args[0]) : { ok: false, reason: "not_connected" };
      if (value === "refused") return Response.json({ status: "error", errorMessage: `ArgumentValidationError: ${JSON.stringify(args[0])}`, logLines: [] });
      return Response.json({ status: "success", value, logLines: [] });
    },
  });
  clerkServer = Bun.serve({
    port: 0,
    async fetch(req) {
      const { access_token: token } = await req.json();
      clerkAsked.push(`${req.method} ${new URL(req.url).pathname} ${req.headers.get("authorization")}`);
      if (audiences[token] === "down") return new Response("", { status: 500 });
      return Response.json({ object: "clerk_idp_oauth_access_token", subject: PERSON, ...(audiences[token] ? { aud: audiences[token] } : {}) });
    },
  });
  const env = {
    CLERK_API_URL: `http://127.0.0.1:${clerkServer.port}`,
    CLERK_SECRET_KEY: "sk_test",
    MCP_REQUIRE_AUDIENCE: "",
    NEXT_PUBLIC_BASE_APP_URL: "",
    NEXT_PUBLIC_CONVEX_URL: `http://127.0.0.1:${convexServer.port}`,
    FLUE_AGENT_SECRET: SECRET,
    STUDIO_OAUTH_CLIENT_ID: STUDIO,
    NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: `pk_test_${Buffer.from("clerk.example.test$").toString("base64")}`,
  };
  for (const [name, value] of Object.entries(env)) {
    saved[name] = process.env[name];
    process.env[name] = value;
  }
  const app = "../apps/web/src/app";
  const routes = {
    "/mcp": await import(`${app}/mcp/route.ts`),
    "/mcp/dots": await import(`${app}/mcp/dots/route.ts`),
    "/mcp/agents": await import(`${app}/mcp/agents/route.ts`),
    "/.well-known/oauth-protected-resource/mcp": await import(`${app}/.well-known/oauth-protected-resource/mcp/route.ts`),
    "/.well-known/oauth-protected-resource/mcp/dots": await import(`${app}/.well-known/oauth-protected-resource/mcp/dots/route.ts`),
  };
  web = Bun.serve({
    port: 0,
    fetch: (req) => request.run(req, () => routes[new URL(req.url).pathname]?.[req.method]?.(req) ?? new Response(null, { status: 404 })),
  });
  origin = `http://127.0.0.1:${web.port}`;
});

afterAll(() => {
  clerkServer.stop(true);
  convexServer.stop(true);
  web.stop(true);
  console.log = realLog;
  console.error = realError;
  globalThis.fetch = fetchBefore;
  for (const [name, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

beforeEach(() => {
  audiences = {};
  clerkAsked = [];
  asClient = "client_chatgpt";
  calls = [];
  doors = new Map();
  logs = [];
  console.log = (...line) => void logs.push(line.join(" "));
  console.error = (...line) => void logs.push(line.join(" "));
  answers = {
    checkPerson: ({ clientId }) => (ownedBy(clientId, "tasks") ? { ok: true } : { ok: false, reason: "wrong_door" }),
    isTaskClient: ({ clientId }) => !ownedBy(clientId, "mates"),
    readTask: ({ taskId }) => (taskId && taskId !== TASK.taskId ? { ok: false, reason: "not_found" } : { ok: true, task: TASK }),
    claimTask: () => ({ ok: true, claimId: "claim_1" }),
    finishTask: ({ claimId, outcome }) => (claimId === "claim_1" ? { ok: true, state: outcome } : { ok: false, reason: "wrong_claim" }),
    subscribe: () => ({ ok: true, id: "sub_123", refreshBefore: "2026-10-02T12:00:00.000Z" }),
    unsubscribe: () => ({ ok: true }),
  };
});

const post = (path, body, headers = {}) =>
  fetch(`${origin}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers },
    body: JSON.stringify(body),
  });

/** One JSON-RPC request as ChatGPT sends it, and the whole message that comes back. */
async function rpc(method, params, { token = "oat_ada", path = "/mcp/dots", headers = {} } = {}) {
  const res = await post(path, { jsonrpc: "2.0", id: 3, method, ...(params ? { params } : {}) }, { authorization: `Bearer ${token}`, ...headers });
  const body = await res.text();
  if (!res.headers.get("content-type")?.includes("event-stream")) return JSON.parse(body);
  return JSON.parse(body.split("\n").find((line) => line.startsWith("data: {")).slice(6));
}

const hello = { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "chatgpt", version: "1.0.0" } };
const delivery = { mode: "webhook", url: CALLBACK, secret: WHSEC };
const subscription = { name: "task.waiting", arguments: {}, delivery, cursor: null };
const called = (fn) => calls.filter((c) => c.path === `mates/dots:${fn}`);

async function connected(token, run, path = "/mcp/dots") {
  const client = new Client({ name: "chatgpt", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${origin}${path}`), { requestInit: { headers: { authorization: `Bearer ${token}` } } }));
  try {
    return await run(client);
  } finally {
    await client.close();
  }
}

test("without a sign-in: a 401 that leads to this door's own metadata, and on to Clerk", async () => {
  for (const headers of [{}, { authorization: "Bearer unknown" }, { authorization: "Bearer oat_studio" }]) {
    const res = await post("/mcp/dots", { jsonrpc: "2.0", id: 1, method: "tools/list" }, headers);
    expect(res.status).toBe(401);
    const named = res.headers.get("www-authenticate").match(/resource_metadata="([^"]+)"/)[1];
    expect(named).toBe(`${origin}/.well-known/oauth-protected-resource/mcp/dots`);
    const metadata = await (await fetch(named)).json();
    expect(metadata.resource).toBe(`${origin}/mcp/dots`);
    expect(metadata.authorization_servers).toEqual(["https://clerk.example.test"]);
    expect(metadata.scopes_supported).toContain("offline_access");
  }
  expect(calls).toHaveLength(0);
});

test("behind a proxy the metadata names the public address", async () => {
  const headers = { "x-forwarded-host": "mates.example.test", "x-forwarded-proto": "https" };
  const res = await post("/mcp/dots", { jsonrpc: "2.0", id: 1, method: "tools/list" }, headers);
  expect(res.headers.get("www-authenticate")).toContain('"https://mates.example.test/.well-known/oauth-protected-resource/mcp/dots"');
  const metadata = await (await fetch(`${origin}/.well-known/oauth-protected-resource/mcp/dots`, { headers })).json();
  expect(metadata.resource).toBe("https://mates.example.test/mcp/dots");
});

test("initialize offers tools and events, and tells Convex the person was here", async () => {
  const { result } = await rpc("initialize", hello);
  expect(result.capabilities.events).toEqual({});
  expect(result.capabilities.tools).toBeDefined();
  expect(result.instructions).toContain("task.waiting");
  expect(calls).toEqual([{ kind: "mutation", path: "mates/dots:checkPerson", args: { secret: SECRET, clerkUserId: PERSON, clientId: "client_chatgpt" } }]);
});

test("protocol 2026-07-28: server/discover offers events, and the events methods answer", async () => {
  const modern = (method, params = {}) =>
    rpc(
      method,
      {
        ...params,
        _meta: {
          "io.modelcontextprotocol/protocolVersion": "2026-07-28",
          "io.modelcontextprotocol/clientInfo": { name: "chatgpt", version: "1.0.0" },
          "io.modelcontextprotocol/clientCapabilities": {},
        },
      },
      { headers: { "mcp-protocol-version": "2026-07-28", "mcp-method": method } },
    );
  const { result } = await modern("server/discover");
  expect(result.resultType).toBe("complete");
  expect(result.supportedVersions).toEqual(["2026-07-28"]);
  expect(result.capabilities.events).toEqual({});
  expect(result.capabilities.tools).toBeDefined();
  expect((await modern("events/list")).result.events).toEqual([EVENT]);
  expect((await modern("events/subscribe", subscription)).result).toMatchObject({ id: "sub_123", cursor: null, truncated: false });
  expect((await modern("events/unsubscribe", subscription)).error).toBeUndefined();
  expect((await modern("events/subscribe", { ...subscription, name: "other" })).error.code).toBe(-32011);
});

test("protocol 2026-07-28: an events request may name the event in Mcp-Name, and a wrong name is refused", async () => {
  const subscribe = (name) =>
    rpc(
      "events/subscribe",
      {
        ...subscription,
        _meta: {
          "io.modelcontextprotocol/protocolVersion": "2026-07-28",
          "io.modelcontextprotocol/clientInfo": { name: "chatgpt", version: "1.0.0" },
          "io.modelcontextprotocol/clientCapabilities": {},
        },
      },
      { headers: { "mcp-protocol-version": "2026-07-28", "mcp-method": "events/subscribe", "mcp-name": name } },
    );
  expect((await subscribe("task.waiting")).result).toMatchObject({ id: "sub_123" });
  expect((await subscribe("other")).error.code).toBe(-32020);
});

test("events/list has the one event, with nothing of any task", async () => {
  expect(await rpc("events/list")).toEqual({ jsonrpc: "2.0", id: 3, result: { events: [EVENT] } });
  expect((await rpc("events/list", { cursor: "page_2" })).error.code).toBe(-32602);
});

test("events/subscribe hands the callback to Convex and answers with its id and expiry", async () => {
  expect(await rpc("events/subscribe", { ...subscription, ttlMs: 3_600_000 })).toEqual({
    jsonrpc: "2.0",
    id: 3,
    result: { id: "sub_123", refreshBefore: "2026-10-02T12:00:00.000Z", cursor: null, truncated: false },
  });
  expect(called("subscribe")).toEqual([
    { kind: "action", path: "mates/dots:subscribe", args: { secret: SECRET, clerkUserId: PERSON, url: CALLBACK, signingSecret: WHSEC, ttlMs: 3_600_000 } },
  ]);
});

test("a lifetime left out stays left out, and null asks for no expiry", async () => {
  await rpc("events/subscribe", subscription);
  expect("ttlMs" in called("subscribe")[0].args).toBe(false);
  answers.subscribe = () => ({ ok: true, id: "sub_123", refreshBefore: null });
  expect((await rpc("events/subscribe", { ...subscription, ttlMs: null })).result.refreshBefore).toBeNull();
  expect(called("subscribe")[1].args.ttlMs).toBeNull();
});

test("arguments null or left out are an empty object", async () => {
  for (const args of [{ arguments: null }, {}]) {
    const { arguments: _, ...bare } = subscription;
    expect((await rpc("events/subscribe", { ...bare, ...args })).result.id).toBe("sub_123");
    expect((await rpc("events/unsubscribe", { ...bare, ...args })).result).toEqual({});
  }
  expect(called("subscribe")).toHaveLength(2);
  expect(called("unsubscribe")).toHaveLength(2);
});

test("a request that is wrong in itself is refused before Convex", async () => {
  const wrong = [
    [-32602, { ...subscription, arguments: { mate: "Nora" } }],
    [-32602, { ...subscription, delivery: { mode: "webhook", url: CALLBACK } }],
    [-32602, { ...subscription, delivery: { mode: "webhook", secret: WHSEC } }],
    [-32602, { ...subscription, ttlMs: "soon" }],
    [-32602, { ...subscription, ttlMs: 0 }],
    [-32602, { name: "task.waiting" }],
    [-32011, { ...subscription, name: "task.finished" }],
    [-32014, { ...subscription, delivery: { ...delivery, mode: "poll" } }],
  ];
  for (const [code, params] of wrong) {
    const { error } = await rpc("events/subscribe", params);
    expect({ code: error.code, params }).toEqual({ code, params });
    expect(JSON.stringify(error)).not.toContain(WHSEC);
  }
  expect((await rpc("events/unsubscribe", { name: "task.waiting" })).error.code).toBe(-32602);
  expect((await rpc("events/poll", {})).error.code).toBe(-32601);
  expect(called("subscribe")).toHaveLength(0);
});

test("each refusal of Convex's has its error code", async () => {
  const refusals = {
    bad_url: { code: -32602 },
    bad_secret: { code: -32602 },
    challenge_failed: { code: -32015, data: { reason: "challenge_failed" } },
    timeout: { code: -32015, data: { reason: "timeout" } },
    not_connected: { code: -32012 },
    switched_off: { code: -32012 },
  };
  for (const [reason, expected] of Object.entries(refusals)) {
    answers.subscribe = () => ({ ok: false, reason });
    const { error } = await rpc("events/subscribe", subscription);
    expect({ reason, code: error.code, ...(error.data ? { data: error.data } : {}) }).toEqual({ reason, ...expected });
  }
});

test("events/unsubscribe answers {}, also for what was never subscribed", async () => {
  const stop = { name: "task.waiting", arguments: {}, delivery: { mode: "webhook", url: CALLBACK } };
  expect(await rpc("events/unsubscribe", stop)).toEqual({ jsonrpc: "2.0", id: 3, result: {} });
  expect(called("unsubscribe")).toEqual([{ kind: "mutation", path: "mates/dots:unsubscribe", args: { secret: SECRET, clerkUserId: PERSON, url: CALLBACK } }]);
  // Another subscription's name or arguments must not stop this one.
  expect((await rpc("events/unsubscribe", { ...stop, name: "task.finished" })).result).toEqual({});
  expect((await rpc("events/unsubscribe", { ...stop, arguments: { mate: "Nora" } })).result).toEqual({});
  expect(called("unsubscribe")).toHaveLength(1);
});

test("a dot sees three tools and nothing of the person's mates, and reads, claims and finishes a task", async () => {
  await connected("oat_ada", async (client) => {
    expect((await client.listTools()).tools.map((t) => t.name)).toEqual(["read_task", "claim_task", "finish_task"]);
    const read = await client.callTool({ name: "read_task", arguments: { task_id: "task_1" } });
    expect(read.structuredContent.task).toEqual({ task_id: "task_1", state: "submitted", brief: BRIEF, created_at: "2023-11-14T22:13:20.000Z" });
    const claimed = await client.callTool({ name: "claim_task", arguments: { task_id: "task_1" } });
    expect(claimed.structuredContent).toEqual({ task_id: "task_1", claim_id: "claim_1" });
    const done = await client.callTool({ name: "finish_task", arguments: { task_id: "task_1", claim_id: "claim_1", outcome: "completed", result: RESULT } });
    expect(done.structuredContent).toEqual({ task_id: "task_1", state: "completed" });
    expect((await client.callTool({ name: "read_task", arguments: { task_id: "other" } })).content[0].text).toContain("no such task for you");
  });
  expect(called("readTask")[0].args).toEqual({ secret: SECRET, clerkUserId: PERSON, taskId: "task_1" });
  expect(called("claimTask")[0].args).toEqual({ secret: SECRET, clerkUserId: PERSON, taskId: "task_1" });
  expect(called("finishTask")[0].args).toEqual({ secret: SECRET, clerkUserId: PERSON, taskId: "task_1", claimId: "claim_1", outcome: "completed", result: RESULT });
  expect(calls.every((c) => c.path.startsWith("mates/dots:"))).toBe(true);
});

test("somebody without Dots connected can sign in, and everything they try says what to do", async () => {
  await connected("oat_stranger", async (client) => {
    expect((await client.listTools()).tools).toHaveLength(3);
    for (const [name, args] of [
      ["read_task", {}],
      ["claim_task", { task_id: "task_1" }],
      ["finish_task", { task_id: "task_1", claim_id: "claim_1", outcome: "completed", result: RESULT }],
    ]) {
      const refused = await client.callTool({ name, arguments: args });
      expect(refused.isError).toBe(true);
      expect(refused.content[0].text).toContain("Dots is not connected in Mates");
    }
  });
  expect((await rpc("events/subscribe", subscription, { token: "oat_stranger" })).error.code).toBe(-32012);
  expect((await rpc("events/unsubscribe", subscription, { token: "oat_stranger" })).result).toEqual({});
});

test("with Dots switched off, a tool and a subscription say so", async () => {
  const off = () => ({ ok: false, reason: "switched_off" });
  Object.assign(answers, { checkPerson: off, readTask: off, subscribe: off });
  const said = "Dots is switched off in Mates. Turn it on in Settings > Agents.";
  await connected("oat_ada", async (client) => {
    expect((await client.callTool({ name: "read_task", arguments: {} })).content[0].text).toBe(said);
  });
  expect((await rpc("events/subscribe", subscription)).error.message).toContain(said);
});

test("a client belongs to the door it used first, and /mcp asks Convex about it once", async () => {
  const list = async (path, token) => (await post(path, { jsonrpc: "2.0", id: 1, method: "tools/list" }, { authorization: `Bearer ${token}` })).status;
  // Signed in at /mcp: its own door every time, the tasks' never.
  for (let i = 0; i < 3; i++) expect(await list("/mcp", "oat_mates")).toBe(200);
  expect(called("isTaskClient")).toEqual([{ kind: "mutation", path: "mates/dots:isTaskClient", args: { secret: SECRET, clientId: "client_claude" } }]);
  expect(await list("/mcp/dots", "oat_mates")).toBe(403);
  // Signed in at /mcp/dots: the tasks' door every time, the mates' never.
  expect(await list("/mcp/dots", "oat_ada")).toBe(200);
  for (let i = 0; i < 2; i++) expect(await list("/mcp", "oat_ada")).toBe(403);
  expect(await list("/mcp/dots", "oat_ada")).toBe(200);
  expect(called("isTaskClient")).toHaveLength(2);
  // Clerk naming no client opens the tasks' door to nobody.
  expect(await list("/mcp/dots", "oat_nameless")).toBe(403);
});

test("Convex out of reach at /mcp is a 503, kept for nobody and never a sign-in", async () => {
  const list = () => post("/mcp", { jsonrpc: "2.0", id: 1, method: "tools/list" }, { authorization: "Bearer oat_new" });
  const { isTaskClient } = answers;
  answers.isTaskClient = () => "refused";
  expect((await list()).status).toBe(503);
  expect(logs.join("\n")).not.toContain(SECRET);
  answers.isTaskClient = isTaskClient;
  expect((await list()).status).toBe(200);
});

test("Convex out of reach is a 503 at the door, and a plain error inside", async () => {
  answers.checkPerson = () => "refused";
  expect((await post("/mcp/dots", { jsonrpc: "2.0", id: 1, method: "events/list" }, { authorization: "Bearer oat_ada" })).status).toBe(503);
  answers.checkPerson = () => ({ ok: true });
  answers.subscribe = () => "refused";
  const { error } = await rpc("events/subscribe", subscription);
  expect(error.code).toBe(-32603);
  for (const hidden of [SECRET, WHSEC, CALLBACK]) expect(JSON.stringify(error)).not.toContain(hidden);
});

test("the log has one line per request and never an address, a secret, a token, a brief or a result", async () => {
  await rpc("events/subscribe", subscription);
  await rpc("events/subscribe", { ...subscription, name: "task.finished" });
  await rpc("events/unsubscribe", subscription);
  answers.subscribe = () => "refused";
  await rpc("events/subscribe", subscription);
  await connected("oat_ada", async (client) => {
    await client.callTool({ name: "read_task", arguments: {} });
    await client.callTool({ name: "finish_task", arguments: { task_id: "task_1", claim_id: "claim_1", outcome: "failed", result: RESULT } });
  });
  const log = logs.join("\n");
  expect(log).toContain(`[mcp-dots] events/subscribe user=${PERSON} ok`);
  expect(log).toContain(`[mcp-dots] events/subscribe user=${PERSON} refused:-32011`);
  expect(log).toContain(`[mcp-dots] events/unsubscribe user=${PERSON} ok`);
  expect(log).toContain(`[mcp-dots] events/subscribe user=${PERSON} error`);
  expect(log).toContain(`[mcp-dots] read_task user=${PERSON} ok`);
  expect(log).toContain(`[mcp-dots] finish_task user=${PERSON} failed`);
  for (const hidden of [CALLBACK, "receiver.example.com", WHSEC, SECRET, "oat_ada", BRIEF, RESULT]) expect(log).not.toContain(hidden);
});

test("the other two doors are as they were: no events, their own sign-in, their own tools", async () => {
  const signedOut = await post("/mcp", { jsonrpc: "2.0", id: 1, method: "tools/list" });
  expect(signedOut.status).toBe(401);
  expect(signedOut.headers.get("www-authenticate")).toContain(`resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp"`);
  const metadata = await (await fetch(`${origin}/.well-known/oauth-protected-resource/mcp`)).json();
  expect(metadata).toMatchObject({ resource: `${origin}/mcp`, scopes_supported: ["profile", "email"] });
  expect((await rpc("initialize", hello, { path: "/mcp", token: "oat_mates" })).result.capabilities.events).toBeUndefined();
  expect((await rpc("events/list", undefined, { path: "/mcp", token: "oat_mates" })).error.code).toBe(-32601);
  const own = await connected("oat_mates", async (client) => (await client.listTools()).tools.map((t) => t.name), "/mcp");
  expect(own).toContain("message_mate");
  expect(own).not.toContain("read_task");

  // A person's sign-in opens nothing at the token door, and is not asked for there.
  const agents = await post("/mcp/agents", { jsonrpc: "2.0", id: 1, method: "tools/list" }, { authorization: "Bearer oat_ada" });
  expect(agents.status).toBe(401);
  expect(agents.headers.get("www-authenticate")).toBe('Bearer realm="casuro-tasks", error="invalid_token"');
  expect(called("checkPerson")).toHaveLength(0);
});

test("a token issued for another address opens neither door, and one issued for a door opens that one", async () => {
  const knock = async (door, token) => {
    asClient = `client${door}`; // each door has clients of its own
    const res = await fetch(`${origin}${door}`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${token}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    });
    await res.text();
    return res.status;
  };
  const cases = [
    // [what Clerk says it is for, /mcp, /mcp/dots]
    [["https://core.example.test/mcp"], 401, 401],
    [[`${origin}/mcp`], 200, 401],
    [[`${origin}/mcp/`], 200, 401],
    [[`${origin}/mcp/dots`], 401, 200],
    [["https://core.example.test/mcp", `${origin}/mcp`], 200, 401],
  ];
  let n = 0;
  for (const [aud, mates, dots] of cases) {
    const opaque = `oat_aud${++n}`;
    TOKENS[opaque] = PERSON;
    audiences[opaque] = aud;
    for (const token of [opaque, jwt(aud)]) expect([aud, await knock("/mcp", token), await knock("/mcp/dots", token)]).toEqual([aud, mates, dots]);
  }
  expect([await knock("/mcp", jwt(cases[0][0][0])), await knock("/mcp", jwt(`${origin}/mcp`))]).toEqual([401, 200]);
  // Asked once for each token: what one is for does not change.
  expect(clerkAsked).toHaveLength(cases.length);
  expect(clerkAsked[0]).toBe("POST /v1/oauth_applications/access_tokens/verify Bearer sk_test");

  // Who connected before Clerk said it has a token that names no address, and stays connected until that is switched off.
  Object.assign(TOKENS, { oat_before: PERSON, oat_down: PERSON });
  expect([await knock("/mcp", "oat_before"), await knock("/mcp", jwt())]).toEqual([200, 200]);
  process.env.MCP_REQUIRE_AUDIENCE = "1";
  expect([await knock("/mcp", "oat_before"), await knock("/mcp", jwt()), await knock("/mcp", jwt(`${origin}/mcp`))]).toEqual([401, 401, 200]);
  process.env.MCP_REQUIRE_AUDIENCE = "";
  // Not known is not yes, and is asked again.
  audiences.oat_down = "down";
  expect(await knock("/mcp", "oat_down")).toBe(401);
  audiences.oat_down = [`${origin}/mcp`];
  expect(await knock("/mcp", "oat_down")).toBe(200);
  // The address is the app's own, not the one a request claims.
  process.env.NEXT_PUBLIC_BASE_APP_URL = "https://mates.example.test";
  expect([await knock("/mcp", jwt(`${origin}/mcp`)), await knock("/mcp", jwt("https://mates.example.test/mcp"))]).toEqual([401, 200]);
  process.env.NEXT_PUBLIC_BASE_APP_URL = "";
});
