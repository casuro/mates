import { expect, test } from "bun:test";
import {
  accept,
  create,
  issueLink,
  loadForEmail,
  pendingForOrg,
  recordEmail,
  resend,
} from "../apps/web/convex/communication/emails/invites.ts";

// The invitation email is sent by the server after invites.create, the token
// never reaches the browser, and an admin can fetch a join link or resend the
// email for an invite that did not land.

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

  query(table) {
    const filters = [];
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
  const scheduled = [];
  return {
    // As from Clerk: the subject with its verified email.
    auth: { getUserIdentity: async () => (subject ? { subject, email: (rows.users ?? []).find((u) => u.clerkId === subject)?.email } : null) },
    db,
    scheduled,
    scheduler: {
      runAfter: async (_delay, fn, args) => {
        scheduled.push({ fn, args });
      },
      runAt: async () => {},
    },
  };
}

const owner = { _id: "users:owner", clerkId: "clerk-owner", email: "owner@example.com", firstName: "Olive", lastName: "Owner" };
const outsider = { _id: "users:outsider", clerkId: "clerk-outsider", email: "outsider@example.com" };
const organization = { _id: "organizations:team", name: "Team", memberCount: 1, plan: "start" };
const ownerMembership = { _id: "memberships:owner", orgId: organization._id, userId: owner._id, role: "owner", status: "active" };

const emailSend = (ctx) => ctx.scheduled.filter((s) => s.args && "inviteId" in s.args);

test("creating an invite schedules the email on the server and keeps the token there", async () => {
  const ctx = context({ users: [owner], organizations: [organization], memberships: [ownerMembership] });

  const result = await create._handler(ctx, {
    orgId: organization._id,
    email: "New@Example.com",
    role: "recruiter",
    invitedByUserId: owner._id,
  });

  expect(result).not.toHaveProperty("token");
  const [invite] = ctx.db.rows.invites;
  expect(invite).toMatchObject({ email: "new@example.com", role: "recruiter", status: "open", emailStatus: "pending" });
  expect(invite.token.length).toBeGreaterThan(10);
  expect(emailSend(ctx)).toEqual([expect.objectContaining({ args: { inviteId: invite._id } })]);
  expect(ctx.db.rows.memberships).toContainEqual(expect.objectContaining({ role: "recruiter", status: "invited" }));
});

test("inviting the same address again reuses the open invite instead of adding a link", async () => {
  const ctx = context({ users: [owner], organizations: [organization], memberships: [ownerMembership] });
  const args = { orgId: organization._id, email: "new@example.com", invitedByUserId: owner._id };

  await create._handler(ctx, { ...args, role: "member" });
  const firstToken = ctx.db.rows.invites[0].token;
  await create._handler(ctx, { ...args, role: "admin" });

  expect(ctx.db.rows.invites).toHaveLength(1);
  expect(ctx.db.rows.invites[0]).toMatchObject({ role: "admin", token: firstToken });
  expect(ctx.db.rows.memberships).toContainEqual(expect.objectContaining({ role: "admin", status: "invited" }));
  expect(emailSend(ctx)).toHaveLength(2);
});

const openInvite = (overrides = {}) => ({
  _id: "invites:1",
  orgId: organization._id,
  email: "new@example.com",
  role: "member",
  token: "invite-token",
  status: "open",
  expiresAt: Date.now() + 60_000,
  invitedByUserId: owner._id,
  invitedUserId: "users:new",
  membershipId: "memberships:new",
  createdAt: 1,
  ...overrides,
});
const invitedUser = { _id: "users:new", email: "new@example.com" };
const invitedMembership = { _id: "memberships:new", orgId: organization._id, userId: invitedUser._id, role: "member", status: "invited" };

test("admins list open invites without tokens; others cannot", async () => {
  const rows = {
    users: [owner, outsider, invitedUser],
    organizations: [organization],
    memberships: [ownerMembership, invitedMembership],
    invites: [openInvite(), openInvite({ _id: "invites:2", status: "accepted" })],
  };

  const listed = await pendingForOrg._handler(context(rows), { orgId: organization._id });
  expect(listed).toEqual([
    expect.objectContaining({ _id: "invites:1", email: "new@example.com", membershipId: "memberships:new", expired: false }),
  ]);
  expect(listed[0]).not.toHaveProperty("token");

  await expect(
    pendingForOrg._handler(context(rows, outsider.clerkId), { orgId: organization._id }),
  ).rejects.toThrow("Only organization admins");
  await expect(
    pendingForOrg._handler(context(rows, null), { orgId: organization._id }),
  ).rejects.toThrow();
});

test("an admin can fetch the join link; an expired invite is renewed first", async () => {
  const rows = {
    users: [owner, outsider, invitedUser],
    organizations: [organization],
    memberships: [ownerMembership, invitedMembership],
    invites: [openInvite({ expiresAt: Date.now() - 1 })],
  };
  const ctx = context(rows);

  const { token, email } = await issueLink._handler(ctx, { inviteId: "invites:1" });
  expect(email).toBe("new@example.com");
  expect(token).not.toBe("invite-token");
  expect(ctx.db.rows.invites[0]).toMatchObject({ token, status: "open" });
  expect(ctx.db.rows.invites[0].expiresAt).toBeGreaterThan(Date.now());

  await expect(
    issueLink._handler(context(rows, outsider.clerkId), { inviteId: "invites:1" }),
  ).rejects.toThrow("Only organization admins");
});

test("a live invite keeps its link when resent, and the email goes out again", async () => {
  const ctx = context({
    users: [owner, invitedUser],
    organizations: [organization],
    memberships: [ownerMembership, invitedMembership],
    invites: [openInvite({ emailStatus: "failed", emailError: "boom" })],
  });

  await resend._handler(ctx, { inviteId: "invites:1" });

  expect(ctx.db.rows.invites[0]).toMatchObject({ token: "invite-token", emailStatus: "pending", emailError: undefined });
  expect(emailSend(ctx)).toEqual([expect.objectContaining({ args: { inviteId: "invites:1" } })]);
});

test("an accepted invite yields neither a link nor a resend", async () => {
  const rows = {
    users: [owner, invitedUser],
    organizations: [organization],
    memberships: [ownerMembership, invitedMembership],
    invites: [openInvite({ status: "accepted" })],
  };
  await expect(issueLink._handler(context(rows), { inviteId: "invites:1" })).rejects.toThrow("no longer open");
  await expect(resend._handler(context(rows), { inviteId: "invites:1" })).rejects.toThrow("no longer open");
});

test("the send action reads what it needs and records the outcome on the invite", async () => {
  const ctx = context({
    users: [owner, invitedUser],
    organizations: [organization],
    memberships: [ownerMembership, invitedMembership],
    invites: [openInvite({ role: "hiring_manager" })],
  });

  expect(await loadForEmail._handler(ctx, { inviteId: "invites:1" })).toEqual({
    email: "new@example.com",
    role: "hiring_manager",
    token: "invite-token",
    orgName: "Team",
    inviterName: "Olive Owner",
  });

  await recordEmail._handler(ctx, { inviteId: "invites:1", status: "failed", error: "Failed to send email: 403 Forbidden" });
  expect(ctx.db.rows.invites[0]).toMatchObject({ emailStatus: "failed", emailError: "Failed to send email: 403 Forbidden" });

  await recordEmail._handler(ctx, { inviteId: "invites:1", status: "sent" });
  expect(ctx.db.rows.invites[0]).toMatchObject({ emailStatus: "sent", emailError: undefined });
  expect(ctx.db.rows.invites[0].emailSentAt).toBeGreaterThan(0);
});

test("accepting an invite grants the invited role, not a downgraded one", async () => {
  const ctx = context(
    {
      users: [owner, { ...invitedUser, clerkId: "clerk-new" }],
      organizations: [organization],
      memberships: [ownerMembership, invitedMembership],
      invites: [openInvite({ role: "hiring_manager" })],
    },
    "clerk-new",
  );

  await accept._handler(ctx, { token: "invite-token", acceptUserId: invitedUser._id });

  expect(ctx.db.rows.memberships).toContainEqual(
    expect.objectContaining({ _id: "memberships:new", role: "hiring_manager", status: "active" }),
  );
  expect(ctx.db.rows.invites[0].status).toBe("accepted");
});
