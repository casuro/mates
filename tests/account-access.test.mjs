import { expect, test } from "bun:test";
import { accept as acceptInvite, create as createInvite } from "../apps/web/convex/communication/emails/invites.ts";
import { setEnabled } from "../apps/web/convex/ai/models.ts";
import { getProxyAccess, getProxyTarget } from "../apps/web/convex/mates/index.ts";

class MemoryDb {
  constructor(rows = {}) {
    this.rows = Object.fromEntries(
      Object.entries(rows).map(([table, values]) => [table, values.map((row) => ({ ...row }))]),
    );
    this.nextId = 1;
  }

  async get(id) {
    return Object.values(this.rows).flat().find((row) => row._id === id) ?? null;
  }

  // Convex's normalizeId: the id when it is one of this table's, known or not, else null.
  normalizeId(table, id) {
    return id.startsWith(`${table}:`) ? id : null;
  }

  async insert(table, value) {
    const row = { _id: `${table}:new-${this.nextId++}`, _creationTime: 1, ...value };
    (this.rows[table] ??= []).push(row);
    return row._id;
  }

  async patch(id, value) {
    const row = await this.get(id);
    if (!row) throw new Error(`Missing row: ${id}`);
    Object.assign(row, value);
  }

  async delete(id) {
    for (const rows of Object.values(this.rows)) {
      const index = rows.findIndex((row) => row._id === id);
      if (index >= 0) rows.splice(index, 1);
    }
  }

  query(table) {
    let filters = [];
    const result = () =>
      (this.rows[table] ?? []).filter((row) =>
        filters.every(([field, value]) => row[field] === value),
      );
    const terminal = {
      first: async () => result()[0] ?? null,
      unique: async () => result()[0] ?? null,
      collect: async () => result(),
    };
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

function context(rows, subject = "clerk-owner") {
  const db = new MemoryDb(rows);
  return {
    auth: { getUserIdentity: async () => (subject ? { subject } : null) },
    db,
    scheduler: { runAfter: async () => {}, runAt: async () => {} },
  };
}

const owner = { _id: "users:owner", clerkId: "clerk-owner", email: "owner@example.com" };
const attacker = { _id: "users:attacker", clerkId: "clerk-attacker", email: "attacker@example.com" };
const own = { _id: "organizations:own", memberCount: 1, plan: "start" };
const organization = { _id: "organizations:team", memberCount: 1, plan: "start" };

test("organization invitations require the authenticated admin, not a passed user id", async () => {
  const ctx = context(
    {
      users: [owner, attacker],
      organizations: [organization],
      memberships: [
        { _id: "memberships:owner", orgId: organization._id, userId: owner._id, role: "owner", status: "active" },
      ],
    },
    attacker.clerkId,
  );

  await expect(
    createInvite._handler(ctx, {
      orgId: organization._id,
      email: "new@example.com",
      role: "member",
      invitedByUserId: owner._id,
    }),
  ).rejects.toThrow("Only organization admins");
  expect(ctx.db.rows.users).toEqual([owner, attacker]);
});

test("organization admins can still invite members", async () => {
  const ctx = context({
    users: [owner],
    organizations: [organization],
    memberships: [
      { _id: "memberships:owner", orgId: organization._id, userId: owner._id, role: "owner", status: "active" },
    ],
  });

  await createInvite._handler(ctx, {
    orgId: organization._id,
    email: "new@example.com",
    role: "member",
    invitedByUserId: owner._id,
  });
  expect(ctx.db.rows.invites).toHaveLength(1);
  expect(ctx.db.rows.memberships).toContainEqual(
    expect.objectContaining({ orgId: organization._id, role: "member", status: "invited" }),
  );
});

test("invite acceptance rejects a forged accepting user id", async () => {
  const ctx = context({
    users: [owner, attacker],
    organizations: [organization],
    invites: [{
      _id: "invites:1",
      orgId: organization._id,
      email: attacker.email,
      role: "member",
      token: "invite-token",
      status: "open",
      expiresAt: Date.now() + 60_000,
      invitedByUserId: owner._id,
    }],
    memberships: [],
  });

  await expect(
    acceptInvite._handler(ctx, { token: "invite-token", acceptUserId: attacker._id }),
  ).rejects.toThrow("authenticated user");
  expect(ctx.db.rows.memberships).toHaveLength(0);
});

test("organization model controls remain available to organization admins", async () => {
  const ctx = context({
    users: [owner],
    organizations: [organization],
    memberships: [
      { _id: "memberships:owner", orgId: organization._id, userId: owner._id, role: "owner", status: "active" },
    ],
    aiModels: [{ _id: "aiModels:1", modelId: "openai/gpt-5", inCatalog: true }],
  });

  await setEnabled._handler(ctx, {
    organizationId: organization._id,
    modelId: "openai/gpt-5",
    enabled: false,
  });
  expect(ctx.db.rows.orgModelAccess).toContainEqual(
    expect.objectContaining({ organizationId: organization._id, modelId: "openai/gpt-5", enabled: false }),
  );
});

test("the Mate proxy enforces the selected account id", async () => {
  const memberships = [
    { _id: "memberships:own", orgId: own._id, userId: owner._id, role: "owner", status: "active" },
    { _id: "memberships:team", orgId: organization._id, userId: owner._id, role: "owner", status: "active" },
  ];
  const mates = [
    { _id: "mates:own", organizationId: own._id, ownerId: owner._id },
    { _id: "mates:team", organizationId: organization._id, ownerId: owner._id },
  ];
  const ctx = context({ users: [owner], organizations: [own, organization], memberships, mates });

  expect(
    await getProxyAccess._handler(ctx, { mateId: "mates:own", selectedAccountId: own._id }),
  ).toEqual({ conversationId: "mates:own" });
  expect(
    await getProxyAccess._handler(ctx, { mateId: "mates:team", selectedAccountId: own._id }),
  ).toBeNull();
  expect(
    await getProxyAccess._handler(ctx, { mateId: "mates:own", selectedAccountId: organization._id }),
  ).toBeNull();
  expect(
    await getProxyAccess._handler(ctx, { mateId: "mates:team", selectedAccountId: organization._id }),
  ).toEqual({ conversationId: "mates:team" });
  expect(
    await getProxyTarget._handler(ctx, { mateId: "mates:team", selectedAccountId: own._id }),
  ).toBeNull();
  expect(
    await getProxyTarget._handler(ctx, { mateId: "mates:own", selectedAccountId: organization._id }),
  ).toBeNull();
});

test("another server's account in the shared cookie does not refuse the owner's mate, and lets nobody else in", async () => {
  const other = { _id: "users:other", clerkId: "clerk-other", email: "other@example.com" };
  const ctx = context({
    users: [owner, other],
    organizations: [own],
    memberships: [
      { _id: "memberships:own", orgId: own._id, userId: owner._id, role: "owner", status: "active" },
      { _id: "memberships:other", orgId: own._id, userId: other._id, role: "admin", status: "active" },
    ],
    mates: [
      { _id: "mates:own", organizationId: own._id, ownerId: owner._id },
      { _id: "mates:other", organizationId: own._id, ownerId: other._id },
    ],
  });
  for (const selectedAccountId of ["mateMacCalls:1", "organizations:of-another-server", "nonsense"]) {
    expect(await getProxyAccess._handler(ctx, { mateId: "mates:own", selectedAccountId })).toEqual({ conversationId: "mates:own" });
    expect(await getProxyAccess._handler(ctx, { mateId: "mates:other", selectedAccountId })).toBeNull();
  }
});

test("a first-time invitee is linked to the email-only user row the invite created", async () => {
  const invitee = { _id: "users:invitee", email: "New@Acme.com" };
  const ctx = context({
    users: [owner, invitee],
    organizations: [organization],
    memberships: [
      { _id: "memberships:owner", orgId: organization._id, userId: owner._id, role: "owner", status: "active" },
      { _id: "memberships:invitee", orgId: organization._id, userId: invitee._id, role: "member", status: "invited" },
    ],
    invites: [{
      _id: "invites:1",
      token: "invite-token",
      status: "open",
      expiresAt: Date.now() + 60_000,
      orgId: organization._id,
      role: "member",
      email: "new@acme.com",
      invitedByUserId: owner._id,
      invitedUserId: invitee._id,
      membershipId: "memberships:invitee",
    }],
  });
  ctx.auth.getUserIdentity = async () => ({ subject: "clerk-new", email: "new@acme.com" });
  const orgId = await acceptInvite._handler(ctx, { token: "invite-token", acceptUserId: invitee._id });
  expect(orgId).toBe(organization._id);
  expect(ctx.db.rows.users.find((user) => user._id === invitee._id).clerkId).toBe("clerk-new");
  expect(ctx.db.rows.memberships.find((m) => m.userId === invitee._id)).toMatchObject({ status: "active", role: "member" });
});

test("a signed-in user cannot accept an invite for an email-only row with another email", async () => {
  const invitee = { _id: "users:invitee", email: "new@acme.com" };
  const ctx = context({
    users: [owner, invitee],
    organizations: [organization],
    memberships: [
      { _id: "memberships:owner", orgId: organization._id, userId: owner._id, role: "owner", status: "active" },
    ],
    invites: [{
      _id: "invites:1",
      token: "invite-token",
      status: "open",
      expiresAt: Date.now() + 60_000,
      orgId: organization._id,
      role: "member",
      email: "new@acme.com",
      invitedByUserId: owner._id,
    }],
  });
  ctx.auth.getUserIdentity = async () => ({ subject: "clerk-stranger", email: "stranger@example.com" });
  await expect(acceptInvite._handler(ctx, { token: "invite-token", acceptUserId: invitee._id }))
    .rejects.toThrow("accepted by the authenticated user");
  expect(ctx.db.rows.users.find((user) => user._id === invitee._id).clerkId).toBeUndefined();
});
