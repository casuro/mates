import { afterAll, beforeEach, expect, mock, test } from "bun:test";
import { NextRequest } from "../apps/web/node_modules/next/server.js";

const calls = [];
const PROXY = "../apps/web/src/lib/flue/proxy.ts"; // by its file: a stand-in for "@/..." could not be put back
const realProxy = { ...(await import(PROXY)) };
afterAll(() => mock.module(PROXY, () => realProxy)); // for the test files after this one
mock.module(PROXY, () => ({
  ...realProxy,
  convexAsCaller: async () => ({
    query: async (_query, args) => (calls.push(args), { conversationId: args.mateId }),
  }),
  flueUpstream: () => ({ url: "https://flue.example", token: "secret" }),
  proxyError: (status, error) => Response.json({ error }, { status }),
  proxyFlueConversation: async () => new Response("proxied"),
}));

const { GET } = await import("../apps/web/src/app/api/flue/mates/[mateId]/[[...path]]/route.ts");
const { GET: STEPS } = await import("../apps/web/src/app/api/flue/mates/[mateId]/steps/route.ts");

beforeEach(() => calls.splice(0));

async function request(hostname, headers = {}) {
  return await GET(new NextRequest(`https://${hostname}/api/flue/mates/mates:1`, {
    headers: { cookie: "convex_org_id=organizations%3Aselected", ...headers },
  }), {
    params: Promise.resolve({ mateId: "mates:1" }),
  });
}

test("the Mates proxy selects the account from the cookie", async () => {
  expect((await request("localhost")).status).toBe(200);
  expect(calls).toEqual([{ mateId: "mates:1", selectedAccountId: "organizations:selected" }]);
});

test("the Mates proxy serves any host the app is deployed on", async () => {
  for (const hostname of ["app.acme.example", "main.d1234.host.example", "192.168.1.10:3000"]) {
    calls.splice(0);
    expect((await request(hostname)).status).toBe(200);
    expect(calls).toEqual([{ mateId: "mates:1", selectedAccountId: "organizations:selected" }]);
  }
});

test("a forwarded host does not change the selected account", async () => {
  expect((await request("localhost", { "x-forwarded-host": "other.acme.example" })).status).toBe(200);
  expect(calls).toEqual([{ mateId: "mates:1", selectedAccountId: "organizations:selected" }]);
});

test("a client without cookies names the account in a header", async () => {
  const response = await GET(new NextRequest("https://app.acme.example/api/flue/mates/mates:1", {
    headers: { "x-casuro-account": "organizations:phone" },
  }), {
    params: Promise.resolve({ mateId: "mates:1" }),
  });
  expect(response.status).toBe(200);
  expect(calls).toEqual([{ mateId: "mates:1", selectedAccountId: "organizations:phone" }]);
});

test("the cookie wins over the header", async () => {
  expect((await request("app.acme.example", { "x-casuro-account": "organizations:other" })).status).toBe(200);
  expect(calls).toEqual([{ mateId: "mates:1", selectedAccountId: "organizations:selected" }]);
});

test("a mate's steps take the account from the header too", async () => {
  const fetched = globalThis.fetch;
  globalThis.fetch = async () => Response.json({ steps: [{ id: "s1" }] });
  try {
    const response = await STEPS(new NextRequest("https://app.acme.example/api/flue/mates/mates:1/steps", {
      headers: { "x-casuro-account": "organizations:phone" },
    }), {
      params: Promise.resolve({ mateId: "mates:1" }),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ steps: [{ id: "s1" }] });
    expect(calls).toEqual([{ mateId: "mates:1", selectedAccountId: "organizations:phone" }]);
  } finally {
    globalThis.fetch = fetched;
  }
});

test("the Mates proxy rejects a request without a selected account", async () => {
  const response = await GET(new NextRequest("https://app.acme.example/api/flue/mates/mates:1"), {
    params: Promise.resolve({ mateId: "mates:1" }),
  });
  expect(response.status).toBe(403);
  expect(calls).toHaveLength(0);
});
