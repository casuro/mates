import { test, expect, beforeAll } from "bun:test";
import { matchMate } from "../apps/web/src/lib/mcp/mates.ts";
import { clerkIssuer } from "../apps/web/src/lib/mcp/auth.ts";
import { decideForMcp, matesForMcp, sendTargetForMcp } from "../apps/web/convex/mates/mcp.ts";

// Casuro's MCP server (docs/mcp-server.md) reaches a person's own mates and
// nothing else: the Convex side applies the app's membership and ownership
// rules to the Clerk user the token was verified as, and a mate is named in
// words, never guessed when the words mean two.

const SECRET = "test-secret";
beforeAll(() => {
  process.env.FLUE_AGENT_SECRET = SECRET;
});

class Db {
  constructor(rows) { this.rows = rows; }
  async get(id) { return Object.values(this.rows).flat().find((row) => row._id === id) ?? null; }
  normalizeId(table, id) { return id.startsWith(`${table}:`) ? id : null; }
  query(table) {
    const filters = [];
    const result = () => this.rows[table].filter((row) => filters.every(([field, value]) => row[field] === value));
    const terminal = { first: async () => result()[0] ?? null, collect: async () => result() };
    return { ...terminal, withIndex: (_name, build) => { const q = { eq: (f, v) => (filters.push([f, v]), q) }; build(q); return terminal; } };
  }
}

function world() {
  return {
    db: new Db({
      users: [
        { _id: "users:noor", clerkId: "user_noor" },
        { _id: "users:vera", clerkId: "user_vera" },
      ],
      organizations: [
        { _id: "organizations:acme", name: "Acme" },
        { _id: "organizations:solo", name: "Personal" },
      ],
      memberships: [
        { _id: "memberships:1", orgId: "organizations:acme", userId: "users:noor", status: "active" },
        { _id: "memberships:2", orgId: "organizations:solo", userId: "users:noor", status: "active" },
        { _id: "memberships:3", orgId: "organizations:acme", userId: "users:vera", status: "active" },
      ],
      mates: [
        { _id: "mates:cos", _creationTime: 1, organizationId: "organizations:acme", ownerId: "users:noor", name: "Chief of Staff", instructions: "Runs my calendar.\nAnd more.", lastMessageAt: 50 },
        { _id: "mates:scout", _creationTime: 2, organizationId: "organizations:solo", ownerId: "users:noor", name: "Scout", instructions: "", lastMessageAt: 90 },
        { _id: "mates:veras", _creationTime: 3, organizationId: "organizations:acme", ownerId: "users:vera", name: "Vera's helper", instructions: "x" },
      ],
    }),
  };
}

const list = (ctx, clerkUserId) => matesForMcp._handler(ctx, { secret: SECRET, clerkUserId });

test("a person sees their own mates in every account, most recently talked to first", async () => {
  const mates = await list(world(), "user_noor");
  expect(mates.map((m) => [m.name, m.accountName, m.about])).toEqual([
    ["Scout", "Personal", ""],
    ["Chief of Staff", "Acme", "Runs my calendar."],
  ]);
});

test("another member's mates in the same account are never listed or reachable", async () => {
  const ctx = world();
  expect((await list(ctx, "user_vera")).map((m) => m.name)).toEqual(["Vera's helper"]);
  expect(await sendTargetForMcp._handler(ctx, { secret: SECRET, clerkUserId: "user_noor", mateId: "mates:veras" })).toBeNull();
});

test("a removed member loses that account's mates at once", async () => {
  const ctx = world();
  ctx.db.rows.memberships[0].status = "disabled";
  expect((await list(ctx, "user_noor")).map((m) => m.name)).toEqual(["Scout"]);
  expect(await sendTargetForMcp._handler(ctx, { secret: SECRET, clerkUserId: "user_noor", mateId: "mates:cos" })).toBeNull();
});

test("nothing answers without the server secret or for an unknown sign-in", async () => {
  await expect(matesForMcp._handler(world(), { secret: "wrong", clerkUserId: "user_noor" })).rejects.toThrow();
  await expect(list(world(), "user_nobody")).rejects.toThrow();
});

test("an approval id a model made up is not found, not a crash", async () => {
  const args = { secret: SECRET, clerkUserId: "user_noor", decision: "approved" };
  await expect(decideForMcp._handler(world(), { ...args, approvalId: "nonsense" })).rejects.toThrow("Request not found");
  await expect(decideForMcp._handler({ db: new Db({ ...world().db.rows, mateApprovalRequests: [] }) }, { ...args, approvalId: "mateApprovalRequests:gone" })).rejects.toThrow("Request not found");
});

const mate = (name, accountName, mateId = `mates:${name}`) => ({ mateId, name, accountId: accountName, accountName, about: "", lastMessageAt: null });

test("a mate is named in words, without regard to case, or by id", () => {
  const mates = [mate("Chief of Staff", "Acme"), mate("Scout", "Personal")];
  expect(matchMate(mates, "chief of staff")).toMatchObject({ ok: true, mate: { name: "Chief of Staff" } });
  expect(matchMate(mates, "mates:Scout")).toMatchObject({ ok: true, mate: { name: "Scout" } });
});

test("a name that means two mates is refused with both, and an account settles it", () => {
  const mates = [mate("Scout", "Acme", "mates:a"), mate("Scout", "Personal", "mates:b")];
  const both = matchMate(mates, "Scout");
  expect(both.ok).toBe(false);
  expect(both.error).toContain("Scout (Acme), Scout (Personal)");
  expect(matchMate(mates, "Scout", "personal")).toMatchObject({ ok: true, mate: { mateId: "mates:b" } });
});

test("an unknown name or account lists what there is", () => {
  const mates = [mate("Scout", "Acme")];
  expect(matchMate(mates, "Jack").error).toContain("Your mates: Scout (Acme)");
  expect(matchMate(mates, "Scout", "Globex").error).toContain("Your accounts: Acme");
  expect(matchMate([], "Scout").error).toContain("no mates yet");
});

test("the Clerk issuer is read from the publishable key", () => {
  const key = `pk_live_${Buffer.from("clerk.acme.example$").toString("base64")}`;
  expect(clerkIssuer(key)).toBe("https://clerk.acme.example");
  expect(() => clerkIssuer("nonsense")).toThrow();
});
