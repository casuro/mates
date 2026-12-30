import { expect, test } from "bun:test";
import { setOverride } from "../apps/web/convex/lib/ai/settings.ts";
import { modelOptions } from "../apps/web/convex/mates/index.ts";

// Every agent a person picks a model for runs on what the organization
// allows under Settings > Models: an app's builder, the registry's tasks,
// and mates. The pickers offer it, the saves hold a choice to it, and a
// choice whose model was turned off since is kept rather than rewritten.

class MemoryDb {
  constructor(rows = {}) {
    this.rows = Object.fromEntries(
      Object.entries(rows).map(([table, values]) => [table, values.map((row) => ({ ...row }))]),
    );
    this.next = 0;
  }

  async get(id) {
    return Object.values(this.rows).flat().find((row) => row._id === id) ?? null;
  }

  normalizeId(table, id) {
    return id.startsWith(`${table}:`) ? id : null;
  }

  async patch(id, value) {
    const row = await this.get(id);
    if (!row) throw new Error(`Missing row: ${id}`);
    for (const [key, v] of Object.entries(value)) {
      if (v === undefined) delete row[key];
      else row[key] = v;
    }
  }

  async insert(table, value) {
    const row = { _id: `${table}:${++this.next}`, ...value };
    (this.rows[table] ??= []).push(row);
    return row._id;
  }

  async replace(id, value) {
    for (const rows of Object.values(this.rows)) {
      const at = rows.findIndex((row) => row._id === id);
      if (at !== -1) rows[at] = { _id: id, ...value };
    }
  }

  async delete(id) {
    for (const [table, rows] of Object.entries(this.rows)) {
      this.rows[table] = rows.filter((row) => row._id !== id);
    }
  }

  query(table) {
    const tests = [];
    const result = () => (this.rows[table] ?? []).filter((row) => tests.every((t) => t(row)));
    const chain = {
      first: async () => result()[0] ?? null,
      unique: async () => result()[0] ?? null,
      collect: async () => result(),
      take: async (n) => result().slice(0, n),
      order: () => chain,
      withIndex: (_name, build) => {
        const q = {
          eq: (field, value) => (tests.push((row) => row[field] === value), q),
          gt: (field, value) => (tests.push((row) => row[field] > value), q),
        };
        build?.(q);
        return chain;
      },
    };
    return chain;
  }
}

const admin = { _id: "users:admin", clerkId: "clerk-admin" };
const org = { _id: "organizations:team", name: "Team" };

const GEMINI = "google/gemini-3.7-flash";
const AUTO = "casuro/auto";
// Beyond the catalog: in the registry, and on only where an admin said so.
const DEEPSEEK = "deepseek/deepseek-v4";
const TEXT_ONLY = "acme/plain-chat";
const NEVER_ENABLED = "mistralai/mistral-large-3";

const registry = (modelId, name, provider, more = {}) => ({
  _id: `aiModels:${modelId}`,
  modelId,
  name,
  provider,
  contextLength: 256_000,
  inputModalities: ["text"],
  outputModalities: ["text"],
  price1mInput: 0.5,
  price1mOutput: 2,
  supportsTools: true,
  supportsReasoning: false,
  supportsStructuredOutputs: true,
  inCatalog: false,
  syncedAt: 0,
  ...more,
});

const access = (modelId, enabled) => ({
  _id: `orgModelAccess:${modelId}`,
  organizationId: org._id,
  modelId,
  enabled,
  updatedAt: 0,
});

/** An organization with DeepSeek and a tool-less model enabled, and whatever else the test turns on or off. */
function context({ off = [], overrides = [] } = {}) {
  const db = new MemoryDb({
    users: [admin],
    organizations: [org],
    memberships: [{ _id: "memberships:1", orgId: org._id, userId: admin._id, role: "owner", status: "active" }],
    aiModels: [
      registry(DEEPSEEK, "DeepSeek: DeepSeek V4", "deepseek"),
      registry(TEXT_ONLY, "Acme: Plain Chat", "acme", { supportsTools: false }),
      registry(NEVER_ENABLED, "Mistral: Mistral Large 3", "mistralai"),
      registry(GEMINI, "Google: Gemini 3.7 Flash", "google", { inCatalog: true }),
    ],
    orgModelAccess: [access(DEEPSEEK, true), access(TEXT_ONLY, true), ...off.map((id) => access(id, false))],
    orgModelOverrides: overrides.map((o, i) => ({ _id: `orgModelOverrides:${i}`, organizationId: org._id, ...o })),
  });
  return {
    auth: { getUserIdentity: async () => ({ subject: admin.clerkId }) },
    db,
    scheduler: { runAfter: async () => undefined },
  };
}

test("a task cannot be pointed at a model the organization turned off, but keeps the one it has", async () => {
  const ctx = context({ off: [GEMINI], overrides: [{ key: "apps.builder", model: GEMINI }] });
  const override = (key, model) => setOverride._handler(ctx, { organizationId: org._id, key, model });

  await expect(override("apps.ai", GEMINI)).rejects.toThrow(
    "Gemini 3.7 Flash is not enabled for this organization",
  );
  await expect(override("apps", GEMINI)).rejects.toThrow("is not enabled for this organization");
  // Saving the task's own model again changes nothing and is not refused.
  expect(await override("apps.builder", GEMINI)).toEqual({
    key: "apps.builder",
    model: GEMINI,
    created: false,
  });
  // The router is the hosted product's.
  await expect(override("apps.builder", AUTO)).rejects.toThrow("is not enabled for this organization");
});

test("a task can be overridden to an enabled registry model, if it fits the task", async () => {
  const ctx = context({ off: [NEVER_ENABLED] });
  const override = (model) =>
    setOverride._handler(ctx, { organizationId: org._id, key: "apps.builder", model });

  expect(await override(DEEPSEEK)).toEqual({ key: "apps.builder", model: DEEPSEEK, created: true });
  await expect(override(NEVER_ENABLED)).rejects.toThrow("is not enabled for this organization");
  await expect(override(TEXT_ONLY)).rejects.toThrow("Plain Chat does not support tools");

});

test("mates are offered the same list, with no router", async () => {
  const ctx = context({ off: [GEMINI] });
  const list = await modelOptions._handler(ctx, { organizationId: org._id, current: GEMINI });
  expect(list.map((o) => o.id)).not.toContain(AUTO);
  // A mate asks nothing of a model beyond its being allowed.
  expect(list.map((o) => o.id)).toContain(TEXT_ONLY);
  expect(list.at(-1)).toEqual({ id: GEMINI, label: "Gemini 3.7 Flash", provider: "google", unavailable: true });
});

// ---------------------------------------------------------------------------
// An organization's AI model configuration is for its active members only.
test("the models an organization runs on, allows and counts are for its active members", async () => {
  const { backend } = await import("./events-reads-db.mjs");
  const { inUse, access: modelAccess } = await import("../apps/web/convex/ai/models.ts");
  const b = backend({ organizations: [{ name: "Acme" }, { name: "Evil" }] });
  const [acme, evil] = b.tables.organizations.map((o) => o._id);
  for (const [clerkId, orgId, status] of [["clerk_member", acme, "active"], ["clerk_gone", acme, "disabled"], ["clerk_attacker", evil, "active"]]) {
    const userId = b.add("users", { clerkId, email: `${clerkId}@test` })._id;
    b.add("memberships", { orgId, userId, status, role: "admin" });
  }
  const as = (subject) => ({ ...b.execution(), auth: { getUserIdentity: async () => (subject ? { subject, email: `${subject}@test` } : null) } });
  for (const fn of [inUse, modelAccess]) {
    for (const subject of [null, "clerk_attacker", "clerk_gone"]) {
      await expect(fn._handler(as(subject), { organizationId: acme }), String(subject)).rejects.toThrow();
    }
  }
  expect(await modelAccess._handler(as("clerk_member"), { organizationId: acme })).toBeObject();
});
