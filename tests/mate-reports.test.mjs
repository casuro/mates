import { expect, test } from "bun:test";
import { notify, report } from "../apps/web/convex/mates/reports.ts";
import { SUPPORT_EMAIL } from "../apps/web/convex/lib/instance.ts";
import { acceptAiNotice } from "../apps/web/convex/core/users/main.ts";

// Reporting a mate's reply, and agreeing to the AI notice (App Store
// guidelines 1.2 and 5.1.2(i)), against an in-memory database.

function world() {
  const rows = {
    users: [
      { _id: "users:pat", clerkId: "clerk-pat", email: "pat@example.com" },
      { _id: "users:sam", clerkId: "clerk-sam", email: "sam@example.com" },
    ],
    mates: [{ _id: "mates:ea", name: "Melon", model: "casuro/auto", ownerId: "users:pat", organizationId: "organizations:1" }],
    memberships: [{ _id: "memberships:1", orgId: "organizations:1", userId: "users:pat", status: "active", role: "owner" }],
    organizations: [{ _id: "organizations:1" }],
    mateReplyReports: [],
  };
  const scheduled = [];
  const db = {
    get: async (id) => rows[id.split(":")[0]].find((row) => row._id === id) ?? null,
    insert: async (table, value) => {
      const row = { _id: `${table}:${rows[table].length + 1}`, ...value };
      rows[table].push(row);
      return row._id;
    },
    patch: async (id, value) => Object.assign(rows[id.split(":")[0]].find((row) => row._id === id), value),
    query: (table) => {
      const filters = [];
      const result = () => rows[table].filter((row) => filters.every(([key, value]) => row[key] === value));
      const reads = { first: async () => result()[0] ?? null, unique: async () => result()[0] ?? null, collect: async () => result() };
      return {
        withIndex: (_name, range) => {
          const q = { eq: (key, value) => (filters.push([key, value]), q) };
          range(q);
          return reads;
        },
        ...reads,
      };
    },
  };
  const ctx = (clerkId) => ({
    db,
    auth: { getUserIdentity: async () => (clerkId ? { subject: clerkId } : null) },
    scheduler: { runAfter: async (_ms, _fn, args) => scheduled.push(args) },
  });
  return { rows, scheduled, ctx };
}

test("an owner's report is kept and sent on to support with who, which mate and why", async () => {
  const { rows, scheduled, ctx } = world();
  await report._handler(ctx("clerk-pat"), { mateId: "mates:ea", text: "  Something offensive.  ", reason: " rude " });
  expect(rows.mateReplyReports).toEqual([
    expect.objectContaining({
      organizationId: "organizations:1",
      userId: "users:pat",
      mateId: "mates:ea",
      model: "casuro/auto",
      text: "Something offensive.",
      reason: "rude",
    }),
  ]);
  expect(scheduled).toEqual([
    expect.objectContaining({ from: "pat@example.com", mateName: "Melon", text: "Something offensive.", reason: "rude" }),
  ]);
});

test("someone else's mate cannot be reported on, and an empty reply is nothing to report", async () => {
  const { rows, ctx } = world();
  await expect(report._handler(ctx("clerk-sam"), { mateId: "mates:ea", text: "x" })).rejects.toThrow("Not authorized");
  await expect(report._handler(ctx("clerk-pat"), { mateId: "mates:ea", text: "   " })).rejects.toThrow("nothing to report");
  expect(rows.mateReplyReports).toHaveLength(0);
});

test("agreeing to the AI notice is recorded once, with when", async () => {
  const { rows, ctx } = world();
  await acceptAiNotice._handler(ctx("clerk-pat"), {});
  const first = rows.users[0].aiConsentAt;
  expect(first).toBeNumber();
  await acceptAiNotice._handler(ctx("clerk-pat"), {});
  expect(rows.users[0].aiConsentAt).toBe(first);
  await expect(acceptAiNotice._handler(ctx(null), {})).rejects.toThrow("signed in");
});

// An edition that names somebody has nothing to show here.
test.skipIf(SUPPORT_EMAIL)("with nobody named to read reports, none is mailed", async () => {
  // NEXT_PUBLIC_SUPPORT_EMAIL is not set here, and a mail would need RESEND_API_KEY and throw.
  expect(await notify._handler({}, { reportId: "mateReplyReports:1", from: "pat@example.com", mateName: "Melon", text: "private words" })).toBeNull();
});
