import { afterAll, expect, mock, test } from "bun:test";
import { getFunctionName } from "../apps/web/node_modules/convex/dist/esm/server/index.js";
import { backend } from "./events-reads-db.mjs";

// The Home quick-create box (convex/mates/quickStart.ts route) makes model
// calls billed to the organization named in the request. Membership is
// checked before any of them, so nobody spends an organization's credits
// by knowing its id.

const spent = [];
const CLIENT = "../apps/web/convex/lib/ai/client.ts";
const METER = "../apps/web/convex/lib/ai/meter.ts";
const real = { client: { ...(await import(CLIENT)) }, meter: { ...(await import(METER)) } };
afterAll(() => {
  mock.module(CLIENT, () => real.client); // for the test files after this one
  mock.module(METER, () => real.meter);
});
mock.module(CLIENT, () => ({
  ...real.client,
  aiComplete: async (_ctx, call) => (spent.push(call), { parsed: { name: "Researcher", instructions: "You research." } }),
}));
mock.module(METER, () => ({
  ...real.meter,
  meter: async (_ctx, call, work) => (spent.push(call), (await work()).value),
}));
const { route } = await import("../apps/web/convex/mates/quickStart.ts");

function world(subject) {
  const identity = subject ? { subject, email: `${subject}@test.com` } : null;
  const b = backend({ organizations: [{ name: "Acme" }, { name: "Evil" }] }, { identity });
  const [acme, evil] = b.tables.organizations.map((o) => o._id);
  const person = (clerkId, orgId) => {
    const userId = b.add("users", { clerkId, email: `${clerkId}@test.com` })._id;
    b.add("memberships", { orgId, userId, status: "active", role: "member" });
    return userId;
  };
  const member = person("clerk_acme", acme);
  person("clerk_evil", evil);
  // An action as this person: each query and mutation it runs is its own execution, as them.
  const run = async (fn, args) => {
    const [path, name] = getFunctionName(fn).split(":");
    const functions = await import(`../apps/web/convex/${path}.ts`);
    return functions[name]._handler(b.execution(), args);
  };
  return { b, acme, member, ctx: { ...b.action, runQuery: run, runMutation: run } };
}

test("nobody outside the organization gets a model call billed to it", async () => {
  for (const subject of [null, "clerk_evil"]) {
    spent.length = 0;
    const w = world(subject);
    await expect(route._handler(w.ctx, { organizationId: w.acme, prompt: "x".repeat(50_000) })).rejects.toThrow();
    expect(spent).toEqual([]);
    expect(w.b.tables.mates ?? []).toHaveLength(0);
  }
});

test("a member's first quick-create drafts a mate billed to them", async () => {
  spent.length = 0;
  const w = world("clerk_acme");
  const result = await route._handler(w.ctx, { organizationId: w.acme, prompt: "Watch our competitors" });
  expect(result.created).toBe(true);
  expect(spent.map((c) => [c.siteKey, c.organizationId, c.userId])).toEqual([["generation.mate_router", w.acme, w.member]]);
  expect(w.b.tables.mates[0]).toMatchObject({ organizationId: w.acme, ownerId: w.member, name: "Researcher" });
});

test("a member's long paste reaches the model cut to the cap", async () => {
  spent.length = 0;
  const w = world("clerk_acme");
  await route._handler(w.ctx, { organizationId: w.acme, prompt: "  " + "x".repeat(50_000) });
  const typed = spent[0].messages.find((m) => m.role === "user").content;
  expect(typed).toBe(`They typed:\n${"x".repeat(2_000)}`);
});
