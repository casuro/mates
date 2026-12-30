import { test, expect } from "bun:test";
import { linkForAgent, resolveForAgent, startLink, switchForAgent, unlink } from "../apps/web/convex/mates/telegram.ts";

class Db {
  constructor() {
    this.rows = {
      users: [{ _id: "users:owner", clerkId: "clerk-owner" }],
      organizations: [{ _id: "organizations:team" }],
      memberships: [{ _id: "memberships:owner", orgId: "organizations:team", userId: "users:owner", status: "active" }],
      mateTelegramCodes: [{ _id: "mateTelegramCodes:old", organizationId: "organizations:team", ownerId: "users:owner", code: "OLDCODE", expiresAt: Date.now() + 60_000 }],
      mateTelegramChats: [{ _id: "mateTelegramChats:old", organizationId: "organizations:team", ownerId: "users:owner", chatId: 123, linkedAt: Date.now() }],
      matePlugins: [{ _id: "matePlugins:telegram", organizationId: "organizations:team", ownerId: "users:owner", pluginId: "telegram", status: "added" }],
      mates: [],
      aiModels: [],
    };
  }
  async get(id) { return Object.values(this.rows).flat().find((row) => row._id === id) ?? null; }
  async delete(id) {
    for (const rows of Object.values(this.rows)) {
      const i = rows.findIndex((row) => row._id === id);
      if (i >= 0) rows.splice(i, 1);
    }
  }
  async insert(table, row) {
    const id = `${table}:new`;
    this.rows[table].push({ _id: id, ...row });
    return id;
  }
  query(table) {
    const filters = [];
    const result = () => this.rows[table].filter((row) => filters.every(([field, value]) => row[field] === value));
    const terminal = { first: async () => result()[0] ?? null, collect: async () => result() };
    return {
      ...terminal,
      withIndex: (_name, build) => {
        const q = { eq: (field, value) => (filters.push([field, value]), q) };
        build(q);
        return terminal;
      },
    };
  }
}

function context() {
  return { auth: { getUserIdentity: async () => ({ subject: "clerk-owner" }) }, db: new Db() };
}

test("disconnecting Telegram invalidates unused link codes", async () => {
  const ctx = context();
  await unlink._handler(ctx, { organizationId: "organizations:team" });
  expect(ctx.db.rows.mateTelegramChats).toHaveLength(0);
  expect(ctx.db.rows.mateTelegramCodes).toHaveLength(0);
});

test("requesting a new Telegram QR invalidates the previous code", async () => {
  const ctx = context();
  const saved = process.env.TELEGRAM_BOT_USERNAME;
  process.env.TELEGRAM_BOT_USERNAME = "testbot";
  try {
    const result = await startLink._handler(ctx, { organizationId: "organizations:team" });
    expect(result.code).not.toBe("OLDCODE");
    expect(ctx.db.rows.mateTelegramCodes.map((row) => row.code)).toEqual([result.code]);
  } finally {
    if (saved === undefined) delete process.env.TELEGRAM_BOT_USERNAME;
    else process.env.TELEGRAM_BOT_USERNAME = saved;
  }
});

test("a removed organization member cannot use an old Telegram link", async () => {
  const ctx = context();
  ctx.db.rows.memberships[0].status = "inactive";
  const saved = process.env.FLUE_AGENT_SECRET;
  process.env.FLUE_AGENT_SECRET = "glue";
  try {
    expect(await resolveForAgent._handler(ctx, { secret: "glue", chatId: 123 })).toBeNull();
    expect(await switchForAgent._handler(ctx, { secret: "glue", chatId: 123, name: "Mate" })).toBeNull();
    expect(await linkForAgent._handler(ctx, { secret: "glue", code: "OLDCODE", chatId: 456 })).toEqual({ ok: false, reason: "expired" });
  } finally {
    if (saved === undefined) delete process.env.FLUE_AGENT_SECRET;
    else process.env.FLUE_AGENT_SECRET = saved;
  }
});
