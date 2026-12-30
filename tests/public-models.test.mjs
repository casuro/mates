import { afterEach, beforeEach, expect, mock, setSystemTime, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { list } from "../apps/web/convex/ai/publicModels.ts";
import { PUBLIC_MODELS } from "../apps/web/convex/lib/ai/editionModels.ts";
import { publicModel } from "../apps/web/src/lib/public-models.ts";
import { PROVIDER_NAMES, providerLogoPath } from "../apps/web/src/lib/mate-chat/providers.ts";
import { OWN_SERVER } from "../apps/web/src/lib/edition-settings.ts";

// GET /api/models, the list of the models on offer. A server of one's own
// gives it to whoever is signed in. The route runs against the real Convex
// handler, reached through a stand-in for Convex's address.

const row = (modelId, fields = {}) => ({
  _id: `aiModels:${modelId}`,
  _creationTime: 1,
  modelId,
  name: modelId,
  provider: modelId.split("/")[0],
  inputModalities: ["text"],
  outputModalities: ["text"],
  price1mInput: 1,
  price1mOutput: 2,
  supportsTools: true,
  supportsReasoning: false,
  supportsStructuredOutputs: true,
  inCatalog: true,
  syncedAt: 1,
  ...fields,
});

const OPUS = row("anthropic/claude-opus-5", {
  name: "Anthropic: Claude Opus 5",
  description: "Opus 5 is [Anthropic](https://anthropic.com)'s strongest model. It is good at long work.",
  tier: "frontier",
  releasedAt: Date.UTC(2026, 6, 2),
  contextLength: 1_000_000,
  price1mInput: 5.000000000000001,
  price1mOutput: 25,
  supportsReasoning: true,
  intelligence: 40,
  aaSlug: "claude-opus-5",
  costPerTask: 0.08,
  marginNote: "private",
});

let tables, signedIn;
// Bun's module mocks last for the whole run, so this one also has what a later test's routes ask for.
const clerk = () => ({ currentUser: async () => null, clerkClient: async () => ({ users: { deleteUser: async () => undefined } }), auth: async () => ({ userId: "owner", getToken: async () => "the-token" }) });
mock.module("@clerk/nextjs/server", clerk);
mock.module(Bun.resolveSync("@clerk/nextjs/server", `${import.meta.dir}/../apps/web/src`), clerk);
const ctx = {
  auth: { getUserIdentity: async () => (signedIn ? { subject: "owner" } : null) },
  db: {
    query: (table) => {
      let rows = tables[table] ?? [];
      const chain = {
        withIndex: (_name, build) => {
          build({ eq: (field, value) => void (rows = rows.filter((r) => r[field] === value)) });
          return chain;
        },
        collect: async () => rows,
      };
      return chain;
    },
  },
};

const realFetch = globalThis.fetch;
const realError = console.error;
const realEnv = { url: process.env.NEXT_PUBLIC_CONVEX_URL, site: process.env.NEXT_PUBLIC_BASE_APP_URL };
const setEnv = (name, value) => (value === undefined ? delete process.env[name] : (process.env[name] = value));
let down, reads, GET, loaded = 0;

beforeEach(async () => {
  tables = { aiModels: [OPUS, row("acme/alpha", { inCatalog: false }), row("google/gemini-3.7-flash")], modelBenchmarks: [] };
  down = false;
  signedIn = true;
  reads = 0;
  process.env.NEXT_PUBLIC_CONVEX_URL = "https://stand-in.convex.cloud";
  process.env.NEXT_PUBLIC_BASE_APP_URL = "https://mates.example/";
  console.error = () => {};
  globalThis.fetch = async (_url, init) => {
    const { path } = JSON.parse(init.body);
    reads++;
    expect(new Headers(init.headers).get("authorization")).toBe("Bearer the-token");
    expect(path).toBe("ai/publicModels:list");
    if (down) return new Response("down", { status: 500 });
    return Response.json({ status: "success", value: await list._handler(ctx, {}), logLines: [] });
  };
  // A server that has answered nobody yet.
  ({ GET } = await import(`../apps/web/src/app/api/models/route.ts?${++loaded}`));
});
afterEach(() => {
  globalThis.fetch = realFetch;
  console.error = realError;
  setEnv("NEXT_PUBLIC_CONVEX_URL", realEnv.url);
  setEnv("NEXT_PUBLIC_BASE_APP_URL", realEnv.site);
  setSystemTime();
});

test("the models on offer, and only those, kept by no cache on the way", async () => {
  const response = await GET();
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  const body = await response.json();
  expect(Number.isNaN(Date.parse(body.readAt))).toBe(false);
  expect(body.models.map((m) => m.id)).toEqual(["acme/alpha", "anthropic/claude-opus-5", "google/gemini-3.7-flash"]);
});

test("the query behind it answers nobody who is signed out", async () => {
  signedIn = false;
  await expect(list._handler(ctx, {})).rejects.toThrow();
});

test("a row is exactly the public shape: no private column, no unknown value", async () => {
  tables.modelBenchmarks = [{ modelId: OPUS.modelId, intelligence: 54, outputTokensPerSecond: 61, costPerTask: 0.08 }];
  const { models } = await (await GET()).json();
  expect(models[1]).toEqual({
    id: "anthropic/claude-opus-5",
    name: "Claude Opus 5",
    maker: { id: "anthropic", name: "Anthropic" },
    logo: { url: "https://mates.example/providers/anthropic.svg", mono: true },
    description: "Opus 5 is Anthropic's strongest model.",
    tier: "frontier",
    released: "2026-07-02",
    context: 1_000_000,
    input: ["text"],
    output: ["text"],
    tools: true,
    thinking: true,
    price: { input: 5, output: 25 },
    speed: { tokensPerSecond: 61 },
    scores: { intelligence: 54 },
  });
  expect(models[2]).not.toHaveProperty("scores");
  expect(models[2]).not.toHaveProperty("speed");
});

test("the query behind it holds a private column back as well", async () => {
  const [, opus] = await list._handler(ctx, {});
  for (const field of ["marginNote", "costPerTask", "aaSlug", "syncedAt", "_id"]) expect(opus).not.toHaveProperty(field);
});

test("every row has a logo that opens: a file we serve, or initials that need no site", () => {
  const files = join(import.meta.dir, "../apps/web/public");
  for (const maker of Object.keys(PROVIDER_NAMES)) {
    if (maker === "casuro" && OWN_SERVER) continue; // Auto's, which an own server does not have
    expect(existsSync(join(files, providerLogoPath(maker)))).toBe(true);
    expect(publicModel(row(`${maker}/x`), "https://a.b").logo.url).toBe(`https://a.b${providerLogoPath(maker)}`);
  }
  const { url } = publicModel(row("acme-<labs>/x"), "https://a.b").logo;
  expect(url).toStartWith("data:image/svg+xml,");
  expect(decodeURIComponent(url)).toContain(">A</text>");
});

test("a failed or empty read is an error, not an empty list", async () => {
  down = true;
  const failed = await GET();
  expect(failed.status).toBe(503);
  expect(failed.headers.get("cache-control")).toBe("no-store");
  expect(await failed.json()).toEqual({ error: "models_unavailable" });
  down = false;
  tables.aiModels = [];
  expect((await GET()).status).toBe(503);
});

test("a read is kept five minutes, and stands in for a failed one for a day", async () => {
  const start = Date.now();
  setSystemTime(start);
  const first = await (await GET()).json();
  await GET();
  expect(reads).toBe(1);

  down = true;
  setSystemTime(start + 60 * 60_000);
  const kept = await GET();
  expect(kept.status).toBe(200);
  expect(await kept.json()).toEqual(first);

  setSystemTime(start + 25 * 60 * 60_000);
  expect((await GET()).status).toBe(503);
});

test("another site's page may read it only where the list is public", async () => {
  expect((await GET()).headers.get("access-control-allow-origin")).toBe(PUBLIC_MODELS ? "*" : null);
});
