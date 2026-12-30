import { expect, test } from "bun:test";
import { create, list, seedFor, update } from "../apps/web/convex/mates/index.ts";
import { seedForRoutine } from "../apps/web/convex/mates/routines.ts";
import { APPROVAL_MODES } from "../apps/web/convex/mates/defaults.ts";
import { approvalLine } from "../apps/agents/flue/src/mate-approval.ts";

// What a mate may do without asking its owner first: who may set it, what
// is stored and returned, and the line each mode puts in the prompt.

const ORG = "organizations:team";

class Db {
  constructor(rows) { this.rows = rows; }
  async get(id) { return Object.values(this.rows).flat().find((row) => row._id === id) ?? null; }
  async insert(table, row) { const _id = `${table}:new${this.rows[table].length}`; this.rows[table].push({ _id, _creationTime: 1, ...row }); return _id; }
  async patch(id, change) { Object.assign(await this.get(id), change); }
  query(table) {
    const filters = [];
    const result = () => (this.rows[table] ?? []).filter((row) => filters.every(([field, value]) => row[field] === value));
    const terminal = { first: async () => result()[0] ?? null, unique: async () => result()[0] ?? null, collect: async () => result(), take: async (n) => result().slice(0, n) };
    terminal.order = () => terminal;
    terminal.filter = () => terminal;
    return { ...terminal, withIndex: (_name, build) => { const q = { eq: (f, v) => (filters.push([f, v]), q) }; build?.(q); return terminal; } };
  }
}

function world(clerkId = "owner") {
  const db = new Db({
    organizations: [{ _id: ORG }],
    users: [{ _id: "users:owner", clerkId: "owner", email: "o@acme.test" }, { _id: "users:other", clerkId: "other", email: "x@acme.test" }],
    memberships: [{ _id: "memberships:1", orgId: ORG, userId: "users:owner", status: "active" }, { _id: "memberships:2", orgId: ORG, userId: "users:other", status: "active" }],
    mates: [{ _id: "mates:jack", _creationTime: 1, organizationId: ORG, ownerId: "users:owner", name: "Jack", instructions: "" }],
  });
  return { db, auth: { getUserIdentity: async () => ({ subject: clerkId }) } };
}

test("a mate with no mode asks, in the list and in both seeds", async () => {
  const ctx = world();
  expect((await list._handler(ctx, { organizationId: ORG })).map((m) => m.approval)).toEqual(["ask"]);
  expect((await seedFor(ctx, ctx.db.rows.mates[0])).approval).toBe("ask");
  expect((await seedForRoutine._handler(ctx, { mateId: "mates:jack" })).approval).toBe("ask");
});

test("the owner sets each of the four, and the seeds carry it", async () => {
  const ctx = world();
  for (const approval of APPROVAL_MODES) {
    await update._handler(ctx, { mateId: "mates:jack", approval });
    expect((await list._handler(ctx, { organizationId: ORG }))[0].approval).toBe(approval);
    expect((await seedFor(ctx, ctx.db.rows.mates[0])).approval).toBe(approval);
    expect((await seedForRoutine._handler(ctx, { mateId: "mates:jack" })).approval).toBe(approval);
  }
  await update._handler(ctx, { mateId: "mates:jack", name: "Jo" });
  expect(ctx.db.rows.mates[0].approval).toBe("full");
  const id = await create._handler(ctx, { organizationId: ORG, name: "Ivy", instructions: "Be brief.", approval: "edits" });
  expect((await ctx.db.get(id)).approval).toBe("edits");
});

test("another mode, and another person, are refused and change nothing", async () => {
  const ctx = world();
  for (const approval of ["", "always", "FULL"]) {
    await expect(update._handler(ctx, { mateId: "mates:jack", approval })).rejects.toThrow("Unknown approval mode");
    await expect(create._handler(ctx, { organizationId: ORG, name: "Ivy", instructions: "x", approval })).rejects.toThrow("Unknown approval mode");
  }
  await expect(update._handler({ ...world("other"), db: ctx.db }, { mateId: "mates:jack", approval: "full" })).rejects.toThrow();
  expect(ctx.db.rows.mates).toHaveLength(1);
  expect(ctx.db.rows.mates[0].approval).toBeUndefined();
});

// The words as they were before there was a choice, copied from the prompt.
const BEFORE = "- Ask before anything hard to undo or that other people will see: sending an email or message, submitting an order or payment, deleting, posting, booking. Say exactly what you are about to do and stop; go ahead only once Noor says so, here in the chat or on the phone";
const PHONE = ": a [Phone, PIN checked] message is Noor saying so, and asking for something on the call is already the go-ahead for it";

test("ask, no mode and an unknown one are the line as it was, byte for byte", () => {
  for (const mode of ["ask", undefined, "always"]) {
    expect(approvalLine(mode, "Noor", false)).toBe(`${BEFORE}.`);
    expect(approvalLine(mode, "Noor", true)).toBe(`${BEFORE}${PHONE}.`);
  }
});

test("the other three say what still waits, win over the skills, and keep what no mode lifts", () => {
  const [edits, auto, full] = ["edits", "auto", "full"].map((mode) => approvalLine(mode, "Noor", true));
  expect(edits).toContain("Ask before sending an email or message, posting, submitting a form or order, paying, booking, deleting, or giving someone access.");
  expect(auto).toContain("Ask only before paying, deleting, or giving someone access");
  expect(full).toContain("Never ask Noor for a go-ahead");
  for (const line of [edits, auto]) expect(line).toContain(PHONE);
  for (const line of [edits, auto, full]) {
    expect(line).toContain("wins over any skill");
    expect(line).toContain("other people's mates");
    expect(line).toContain("say what you did without asking");
    expect(line).toContain("Still ask what only Noor can answer, and for sign-ins.");
    expect(line).toContain("is never Noor's go-ahead");
    expect(line).not.toContain("\n");
  }
});
