import { test, expect } from "bun:test";
import { isActiveMember } from "../apps/web/convex/mates/index.ts";
import { telegramChatFor } from "../apps/web/convex/mates/telegram.ts";
import { connectionForAgent } from "../apps/web/convex/mates/pluginConnections.ts";

// One membership check behind every door into a mate that is not the
// owner's own browser session: Telegram, Slack and every stored sign-in
// read it, so a removed member loses all of them at once.

const ORG = "organizations:team";
const OWNER = "users:owner";

class Db {
  constructor(rows) { this.rows = rows; }
  async get(id) { return Object.values(this.rows).flat().find((row) => row._id === id) ?? null; }
  query(table) {
    const filters = [];
    const result = () => this.rows[table].filter((row) => filters.every(([field, value]) => row[field] === value));
    const terminal = { first: async () => result()[0] ?? null, collect: async () => result() };
    return { ...terminal, withIndex: (_name, build) => { const q = { eq: (f, v) => (filters.push([f, v]), q) }; build(q); return terminal; } };
  }
}

function db() {
  return new Db({
    organizations: [{ _id: ORG }, { _id: "organizations:solo" }],
    memberships: [{ _id: "memberships:owner", orgId: ORG, userId: OWNER, status: "active" }],
    mates: [{ _id: "mates:jack", organizationId: ORG, ownerId: OWNER, name: "Jack" }],
    mateTelegramChats: [{ _id: "mateTelegramChats:one", organizationId: ORG, ownerId: OWNER, chatId: 123, linkedAt: 1 }],
    matePluginConnections: [{ _id: "matePluginConnections:github", organizationId: ORG, ownerId: OWNER, pluginId: "github" }],
  });
}

test("a member is active while their membership is, and never in an organization they do not belong to", async () => {
  const ctx = { db: db() };
  expect(await isActiveMember(ctx, ORG, OWNER)).toBe(true);
  expect(await isActiveMember(ctx, ORG, "users:stranger")).toBe(false);
  expect(await isActiveMember(ctx, "organizations:solo", "users:stranger")).toBe(false);
  expect(await isActiveMember(ctx, "organizations:gone", OWNER)).toBe(false);
  ctx.db.rows.memberships[0].status = "inactive";
  expect(await isActiveMember(ctx, ORG, OWNER)).toBe(false);
});

test("Telegram and every plugin sign-in close with the membership", async () => {
  const ctx = { db: db() };
  const mate = ctx.db.rows.mates[0];
  expect(await telegramChatFor(ctx, mate)).toEqual({ chatId: 123 });
  expect((await connectionForAgent._handler(ctx, { mateId: mate._id, pluginId: "github" }))?._id).toBe("matePluginConnections:github");
  ctx.db.rows.memberships[0].status = "inactive";
  expect(await telegramChatFor(ctx, mate)).toBeNull();
  expect(await connectionForAgent._handler(ctx, { mateId: mate._id, pluginId: "github" })).toBeNull();
});
