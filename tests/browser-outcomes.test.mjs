import { afterAll, beforeAll, expect, test } from "bun:test";
import schema from "../apps/web/convex/schema.ts";
import { forDomain, forOrganization, record, storedDomain } from "../apps/web/convex/mates/browserOutcomes.ts";
import { registrableDomain } from "../apps/agents/flue/src/sandboxes/browser-outcomes.ts";
import { backend } from "./events-reads-db.mjs";

// Every page a mate's browser reaches is one browserOutcomes row: the
// registrable domain and the verdict, under the mate's organization and the
// browser configuration, never a path or page text.

const SECRET = "test-secret";
let saved;
beforeAll(() => {
  saved = process.env.FLUE_AGENT_SECRET;
  process.env.FLUE_AGENT_SECRET = SECRET;
});
afterAll(() => {
  if (saved === undefined) delete process.env.FLUE_AGENT_SECRET;
  else process.env.FLUE_AGENT_SECRET = saved;
});

function world() {
  const db = backend({ organizations: [{ name: "Acme" }, { name: "Other" }] });
  const [acme, other] = db.tables.organizations;
  const mate = db.add("mates", { name: "Jo", organizationId: acme._id, ownerId: "users:owner" });
  const stranger = db.add("mates", { name: "Ann", organizationId: other._id, ownerId: "users:else" });
  return { db, acme, other, mate, stranger };
}

const outcome = (mate, extra = {}) => ({
  secret: SECRET,
  workspaceKey: `${mate.organizationId}:${mate.ownerId}`,
  mateId: mate._id,
  configId: "427547ca",
  domain: "example.com",
  outcome: "ok",
  ...extra,
});

test("a row takes the mate's organization and keeps the domain only", async () => {
  const { db, acme, mate } = world();
  const id = await record._handler(db.execution(), outcome(mate, { domain: "Shop.Example.co.uk", outcome: "challenge", vendor: "cloudflare" }));
  const row = db.tables.browserOutcomes.find((r) => r._id === id);
  expect(row.organizationId).toBe(acme._id);
  expect(row.domain).toBe("shop.example.co.uk");
  expect(row.vendor).toBe("cloudflare");
  expect(row.configId).toBe("427547ca");
  expect(Object.keys(row).sort()).toEqual(
    ["_creationTime", "_id", "at", "configId", "domain", "mateId", "organizationId", "outcome", "vendor", "workspaceKey"].sort()
  );
});

test("a URL, a path, a query or a port is refused, not trimmed", async () => {
  const { db, mate } = world();
  for (const domain of ["https://example.com", "example.com/orders/123", "example.com?q=1", "example.com:8080", "user@example.com", "", "exa mple.com"]) {
    await expect(record._handler(db.execution(), outcome(mate, { domain }))).rejects.toThrow("domain, not a URL");
  }
  expect(db.tables.browserOutcomes ?? []).toHaveLength(0);
  expect(storedDomain("example.com/a")).toBeNull();
  expect(storedDomain("example.com")).toBe("example.com");
});

test("the server secret is required", async () => {
  const { db, mate } = world();
  await expect(record._handler(db.execution(), outcome(mate, { secret: "nope" }))).rejects.toThrow("Invalid server secret");
});

test("a deleted mate records nothing", async () => {
  const { db } = world();
  expect(await record._handler(db.execution(), outcome({ _id: "mates:gone", organizationId: "o", ownerId: "u" }))).toBeNull();
});

test("the Flue side reduces a host to its registrable domain", () => {
  expect(registrableDomain("www.shop.example.co.uk")).toBe("example.co.uk");
  expect(registrableDomain("accounts.google.com")).toBe("google.com");
  expect(registrableDomain("8.8.8.8")).toBe("8.8.8.8");
  expect(registrableDomain("WWW.Example.COM.")).toBe("example.com");
});

test("the table is indexed by organization and time, and by domain and time", async () => {
  const indexes = Object.fromEntries(schema.tables.browserOutcomes.indexes.map((i) => [i.indexDescriptor, i.fields]));
  expect(indexes.by_org_time).toEqual(["organizationId", "at"]);
  expect(indexes.by_domain_time).toEqual(["domain", "at"]);

  const { db, acme, other, mate, stranger } = world();
  let now = 1_000;
  const clock = Date.now;
  Date.now = () => now;
  try {
    await record._handler(db.execution(), outcome(mate, { domain: "a.com" }));
    now = 2_000;
    await record._handler(db.execution(), outcome(mate, { domain: "b.com", outcome: "block" }));
    now = 3_000;
    await record._handler(db.execution(), outcome(stranger, { domain: "a.com", outcome: "challenge", vendor: "datadome" }));
  } finally {
    Date.now = clock;
  }

  const acmeRows = await forOrganization._handler(db.execution(), { organizationId: acme._id, since: 0 });
  expect(acmeRows.map((r) => r.domain)).toEqual(["b.com", "a.com"]);
  const recent = await forOrganization._handler(db.execution(), { organizationId: acme._id, since: 1_500 });
  expect(recent.map((r) => r.domain)).toEqual(["b.com"]);
  const otherRows = await forOrganization._handler(db.execution(), { organizationId: other._id, since: 0 });
  expect(otherRows.map((r) => r.outcome)).toEqual(["challenge"]);

  const aRows = await forDomain._handler(db.execution(), { domain: "A.com", since: 0 });
  expect(aRows.map((r) => r.organizationId)).toEqual([other._id, acme._id]);
});
