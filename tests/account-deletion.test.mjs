import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  ACCOUNT_PURGE,
  KEPT,
  check,
  deleteByClerkId,
  deleteMine,
  purgeStep,
} from "../apps/web/convex/core/users/deletion.ts";

// Deleting an account (apps/web/convex/core/users/deletion.ts) against an
// in-memory database: what goes, what stays, and when it is refused.

class MemoryDb {
  constructor(rows) {
    this.rows = Object.fromEntries(Object.entries(rows).map(([table, values]) => [table, values.map((row) => ({ ...row }))]));
  }
  tableOf(id) {
    return id.split(":")[0];
  }
  async get(id) {
    return (this.rows[this.tableOf(id)] ?? []).find((row) => row._id === id) ?? null;
  }
  async patch(id, value) {
    const row = await this.get(id);
    for (const [key, field] of Object.entries(value)) {
      if (field === undefined) delete row[key];
      else row[key] = field;
    }
  }
  async delete(id) {
    const table = this.tableOf(id);
    this.rows[table] = (this.rows[table] ?? []).filter((row) => row._id !== id);
  }
  query(table) {
    const filters = [];
    const result = () => (this.rows[table] ?? []).filter((row) => filters.every(([key, value]) => row[key] === value));
    const reads = {
      collect: async () => result(),
      take: async (n) => result().slice(0, n),
      first: async () => result()[0] ?? null,
      unique: async () => result()[0] ?? null,
    };
    return {
      withIndex: (_name, range) => {
        const q = { eq: (key, value) => (filters.push([key, value]), q) };
        range?.(q);
        return reads;
      },
      ...reads,
    };
  }
}

function context(db, clerkId) {
  const scheduled = [];
  const deletedFiles = [];
  return {
    ctx: {
      db,
      auth: { getUserIdentity: async () => (clerkId ? { subject: clerkId } : null) },
      scheduler: { runAfter: async (_ms, _fn, args) => scheduled.push(args), runAt: async () => {} },
      storage: { delete: async (id) => deletedFiles.push(id) },
    },
    scheduled,
    deletedFiles,
  };
}

/** Run the purge to its end, as the scheduler would. */
async function runPurges(ctx, scheduled) {
  for (let guard = 0; guard < 1000; guard++) {
    const next = scheduled.findIndex((args) => args && "step" in args);
    if (next === -1) return;
    const [args] = scheduled.splice(next, 1);
    await purgeStep._handler(ctx, args);
  }
  throw new Error("purge did not finish");
}

function world() {
  return {
    users: [
      { _id: "users:pat", clerkId: "clerk-pat", email: "pat@gmail.com", firstName: "Pat", lastName: "Lee", syncedAt: 1 },
      { _id: "users:sam", clerkId: "clerk-sam", email: "sam@acme.com", firstName: "Sam", syncedAt: 1 },
    ],
    organizations: [
      { _id: "organizations:personal", name: "Pat Lee", memberCount: 1, plan: "start" },
      { _id: "organizations:acme", name: "Acme", kind: "organization", memberCount: 2 },
    ],
    memberships: [
      { _id: "memberships:1", orgId: "organizations:personal", userId: "users:pat", role: "owner", status: "active" },
      { _id: "memberships:2", orgId: "organizations:acme", userId: "users:pat", role: "member", status: "active" },
      { _id: "memberships:3", orgId: "organizations:acme", userId: "users:sam", role: "owner", status: "active" },
    ],
    mates: [
      { _id: "mates:ea", organizationId: "organizations:personal", ownerId: "users:pat", name: "EA" },
      { _id: "mates:patAtAcme", organizationId: "organizations:acme", ownerId: "users:pat", name: "Pat's" },
      { _id: "mates:samAtAcme", organizationId: "organizations:acme", ownerId: "users:sam", name: "Sam's" },
    ],
    mateRoutines: [{ _id: "mateRoutines:1", mateId: "mates:ea" }],
    matePhoneNumbers: [],
    microApps: [{ _id: "microApps:1", organizationId: "organizations:personal", status: "live", name: "Cafe" }],
    storage: [{ _id: "storage:1", organizationId: "organizations:personal", storageId: "_storage:file" }],
    aiCostEvents: [{ _id: "aiCostEvents:1", organizationId: "organizations:personal", userId: "users:pat" }],
    matePluginConnections: [
      { _id: "matePluginConnections:pat", organizationId: "organizations:acme", ownerId: "users:pat", pluginId: "github" },
      { _id: "matePluginConnections:sam", organizationId: "organizations:acme", ownerId: "users:sam", pluginId: "github" },
    ],
    homeGreetings: [],
  };
}

test("deleting an organization they are alone in removes it and its data, leaves a shared team, and keeps the cost ledger", async () => {
  const db = new MemoryDb(world());
  const { ctx, scheduled, deletedFiles } = context(db, "clerk-pat");

  expect(await check._handler(ctx, {})).toEqual({
    blocked: null,
    removes: [{ name: "Pat Lee" }],
    leaves: ["Acme"],
  });
  await deleteMine._handler(ctx, {});
  await runPurges(ctx, scheduled);

  expect(await db.get("organizations:personal")).toBeNull();
  expect(db.rows.storage).toHaveLength(0);
  expect(deletedFiles).toEqual(["_storage:file"]);
  expect(db.rows.mateRoutines).toHaveLength(0);
  expect(db.rows.aiCostEvents).toHaveLength(1);
  // The app goes through its own removal: marked deleted, its teardown scheduled.
  expect(db.rows.microApps[0].status).toBe("deleted");

  // The team stays, without Pat or Pat's things in it.
  expect(await db.get("organizations:acme")).toMatchObject({ memberCount: 1 });
  expect(db.rows.memberships.map((m) => m._id)).toEqual(["memberships:3"]);
  expect(db.rows.mates.map((m) => m._id)).toEqual(["mates:samAtAcme"]);
  expect(db.rows.matePluginConnections.map((c) => c._id)).toEqual(["matePluginConnections:sam"]);

  // The person is gone from the row; it stays for the team data that points at it.
  const pat = await db.get("users:pat");
  expect(pat.clerkId).toBeUndefined();
  expect(pat.firstName).toBeUndefined();
  expect(pat.email).toBe("deleted-users:pat@deleted.invalid");
  expect(pat.deletedAt).toBeNumber();

  // Clerk's user.deleted afterwards finds nobody.
  await deleteByClerkId._handler(ctx, { clerkId: "clerk-pat" });
  expect(await db.get("users:sam")).toMatchObject({ clerkId: "clerk-sam", email: "sam@acme.com" });
});

test("the only owner of a team others are in is told to hand it over, and nothing changes", async () => {
  const rows = world();
  rows.memberships[1].role = "owner";
  rows.memberships[2].role = "member";
  const db = new MemoryDb(rows);
  const { ctx } = context(db, "clerk-pat");

  expect((await check._handler(ctx, {})).blocked).toBe("You're the only owner of Acme. Make someone else an owner there first.");
  await expect(deleteMine._handler(ctx, {})).rejects.toThrow("only owner of Acme");
  expect(db.rows.memberships).toHaveLength(3);
  expect(await db.get("users:pat")).toMatchObject({ clerkId: "clerk-pat" });
});

test("on an own server the first admin is told what they can do about it", async () => {
  const rows = world();
  rows.serverSettings = [{ _id: "serverSettings:1", organizationId: "organizations:acme" }];
  const { ctx } = context(new MemoryDb(rows), "clerk-sam");
  expect((await check._handler(ctx, {})).blocked).toBe("You set this server up. Remove everybody else first.");
  await expect(deleteMine._handler(ctx, {})).rejects.toThrow("Remove everybody else first.");
});

test("a team nobody else is in goes with the person; Clerk's deletion runs the same cleanup", async () => {
  const rows = world();
  rows.memberships = rows.memberships.filter((m) => m.userId === "users:pat");
  rows.memberships[1].role = "owner";
  const db = new MemoryDb(rows);
  const { ctx, scheduled } = context(db, null);

  await deleteByClerkId._handler(ctx, { clerkId: "clerk-pat" });
  await runPurges(ctx, scheduled);

  expect(await db.get("organizations:acme")).toBeNull();
  expect(await db.get("organizations:personal")).toBeNull();
  expect(db.rows.memberships).toHaveLength(0);
});

test("every table keyed by an account is purged or kept on purpose", () => {
  const schema = readFileSync(join(import.meta.dir, "../apps/web/convex/schema.ts"), "utf8");
  const blocks = schema.split(/\n  (\w+): defineTable\(/);
  const byAccount = new Map();
  for (let i = 1; i < blocks.length; i += 2) {
    for (const [, name, fields] of blocks[i + 1].matchAll(/\.index\("(\w+)",\s*\[([^\]]*)\]/g)) {
      if (fields.split(",")[0].trim() === '"organizationId"' && !byAccount.has(blocks[i])) byAccount.set(blocks[i], name);
    }
  }
  const purged = new Set(ACCOUNT_PURGE.map(({ table }) => table));
  const unaccounted = [...byAccount.keys()].filter((table) => !purged.has(table) && !(table in KEPT));
  expect(unaccounted).toEqual([]);
  for (const { table, index } of ACCOUNT_PURGE) {
    const indexes = [...(blocks[blocks.indexOf(table) + 1] ?? "").matchAll(/\.index\("(\w+)",\s*\[\s*"organizationId"/g)].map((m) => m[1]);
    expect({ table, ok: indexes.includes(index) }).toEqual({ table, ok: true });
  }
});
