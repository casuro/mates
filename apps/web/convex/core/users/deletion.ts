import { ConvexError, v } from "convex/values";
import { internalMutation, mutation, query, type MutationCtx, type QueryCtx } from "../../_generated/server";
import type { Doc, Id, TableNames } from "../../_generated/dataModel";
import { internal } from "../../_generated/api";
import { endBillingOf } from "../../billing/periods";
import { stillPays } from "../../billing/plans";
import { authenticatedUser } from "../../lib/auth";
import { EDITION_ACCOUNT_TABLES, deleteEditionRowsOf } from "../../editionData";
import { dropLessonsOf } from "../../lessons/lessons";
import { deleteAvatar } from "../../lib/mateAvatar";
import { dropSubscriptionsOf } from "../../mates/dotSubscriptions";
import { removeMateRecords } from "../../mates/index";
import { dropMateLinksOf } from "../../mates/links";
import { forgetAccount, forgetPerson } from "../../mates/leaving";
import { removeApp } from "../../microApps/apps";
import { dropPlaybooksOf } from "../../microApps/playbooks";
import { closeInvitesTo, withdrawInvitesBy } from "./openInvites";

// A person deleting their account here (App Store guideline 5.1.1(v): an
// app that makes accounts lets them be deleted). Asked from the iPhone app
// through the web's POST /api/account/delete. The Clerk login is not
// deleted: a Clerk application can sign people in to more than one service.
// When the login itself is deleted (in Clerk's dashboard), Clerk's user.deleted webhook runs the same
// cleanup here.
//
// - An account the person is alone in (an organization nobody else is
//   in) is deleted with everything in it: each mate and app
//   the way their own Remove does it, then every row keyed by the account,
//   a batch at a time (purgeStep), except what KEPT names.
// - A team others are in keeps its data; the person leaves it, and their
//   own mates, connections and settings there go.
// - Outside this database go, for each mate that goes, its chats on the agent
//   server (its own and in channels) with their pictures and steps, the
//   computer a person's mates share, and the browser profiles saved from it;
//   for an account also its app builders' chats, and the playbooks nobody
//   else could use. Done after this, and tried again until it is
//   (mates/leaving.ts, forget).
// - Refused, with the reason, while they are the only owner of a team
//   others are in, or an account that would go has a paid plan.
// - The users row stays, its personal details removed, because team data
//   (mates, apps, the cost ledger) points at it. Its Clerk id goes with
//   them, so signing in again with the same login makes a new, empty one.

/** Every table keyed by an account, by the index whose first field is organizationId. */
export const ACCOUNT_PURGE: ReadonlyArray<{ table: TableNames; index: string }> = [
  { table: "storage", index: "by_organization_id" },
  { table: "orgModelOverrides", index: "by_org_key" },
  { table: "userExternalAccounts", index: "by_org" },
  { table: "apiKeys", index: "by_organization" },
  { table: "skills", index: "by_org" },
  { table: "mates", index: "by_org" },
  { table: "orgModelAccess", index: "by_org" },
  { table: "removedMateClients", index: "by_owner_client" },
  { table: "mateAvatars", index: "by_org_user" },
  { table: "mateTelegramCodes", index: "by_owner" },
  { table: "mateTelegramChats", index: "by_owner" },
  { table: "mateWorkspaces", index: "by_org_user" },
  { table: "matePlugins", index: "by_owner" },
  { table: "matePluginConnections", index: "by_owner_plugin" },
  { table: "matePhoneRequests", index: "by_org_status" },
  { table: "mateReplyReports", index: "by_org" },
  { table: "mateChannels", index: "by_org_type" },
  { table: "mateChannelEvents", index: "by_org_time" },
  { table: "mateSharingPolicies", index: "by_org_user" },
  { table: "mateChannelMembers", index: "by_org" },
  { table: "mateChannelWakes", index: "by_org" },
  { table: "mateApprovalRequests", index: "by_org" },
  { table: "mateRequests", index: "by_org" },
  { table: "mateOutsideAgents", index: "by_org_owner" },
  { table: "mateOutsideTasks", index: "by_org" },
  { table: "mateBoardCards", index: "by_org_waiting" },
  { table: "mateProjects", index: "by_org_private" },
  { table: "mateFeedItems", index: "by_org" },
  { table: "mateWakeDeliveries", index: "by_org" },
  { table: "mateNotices", index: "by_org_owner" },
  { table: "mateInterests", index: "by_org_user" },
  { table: "matePluginTools", index: "by_owner_plugin" },
  { table: "browserOutcomes", index: "by_org_time" },
  // What this edition keeps besides (editionData.ts).
  ...EDITION_ACCOUNT_TABLES,
];

/** Account-keyed tables a deletion leaves, and why (tests/account-deletion.test.mjs holds the two lists to the schema). */
export const KEPT: Readonly<Record<string, string>> = {
  aiCostEvents: "the cost ledger: what providers billed us, kept as a billing record",
  microApps: "removeApp marks each app deleted and its teardown reads the row",
  matePhoneNumbers: "the release job reads the row and marks it released",
};

/** The person's own rows in a team they leave, by an index starting (organizationId, person). */
const PERSONAL_IN_TEAM: ReadonlyArray<{ table: TableNames; index: string; field: string }> = [
  { table: "removedMateClients", index: "by_owner_client", field: "ownerId" },
  { table: "mateAvatars", index: "by_org_user", field: "userId" },
  { table: "mateTelegramCodes", index: "by_owner", field: "ownerId" },
  { table: "mateTelegramChats", index: "by_owner", field: "ownerId" },
  { table: "mateWorkspaces", index: "by_org_user", field: "userId" },
  { table: "matePlugins", index: "by_owner", field: "ownerId" },
  { table: "matePluginConnections", index: "by_owner_plugin", field: "ownerId" },
  { table: "matePluginTools", index: "by_owner_plugin", field: "ownerId" },
  { table: "mateSharingPolicies", index: "by_org_user", field: "userId" },
  { table: "mateInterests", index: "by_org_user", field: "userId" },
  { table: "mateNotices", index: "by_org_owner", field: "ownerId" },
  // Their tasks go with the person's mates (removeMateRecords).
  { table: "mateOutsideAgents", index: "by_org_owner", field: "ownerId" },
];

const PURGE_BATCH = 100;

type Row = { _id: Id<TableNames>; storageId?: Id<"_storage"> };
// The tables differ and their row types with them; what this reads is the
// same in each: an index whose leading fields are the account and, for a
// team, the person. One cast, here, instead of one per table.
type Indexed = {
  withIndex(
    index: string,
    range: (q: { eq(field: string, value: unknown): { eq(field: string, value: unknown): unknown } }) => unknown,
  ): { take(n: number): Promise<Row[]> };
};
const indexed = (ctx: QueryCtx, table: TableNames) => ctx.db.query(table) as unknown as Indexed;

/** One row and the files it holds: most tables that hold any hold one, an avatar several. */
async function deleteRow(ctx: MutationCtx, table: TableNames, row: Row): Promise<void> {
  if (table === "mateAvatars") return await deleteAvatar(ctx, row as Doc<"mateAvatars">);
  if (row.storageId) await ctx.storage.delete(row.storageId).catch(() => undefined);
  await ctx.db.delete(row._id);
}

interface Plan {
  /** Why the account cannot be deleted yet, said to the person. */
  blocked?: string;
  /** Accounts the person is alone in: deleted. */
  remove: Doc<"organizations">[];
  /** Teams others are in: the person leaves. */
  leave: Doc<"organizations">[];
}

async function planFor(ctx: QueryCtx, user: Doc<"users">): Promise<Plan> {
  const memberships = await ctx.db
    .query("memberships")
    .withIndex("by_user", (q) => q.eq("userId", user._id))
    .collect();
  const plan: Plan = { remove: [], leave: [] };
  for (const membership of memberships) {
    const org = await ctx.db.get(membership.orgId);
    if (!org) continue;
    const others = (
      await ctx.db
        .query("memberships")
        .withIndex("by_org_status", (q) => q.eq("orgId", org._id).eq("status", "active"))
        .collect()
    ).filter((m) => m.userId !== user._id);
    if (others.length === 0) {
      if (stillPays(org)) {
        plan.blocked ??= `${org.name} has a paid plan. Cancel it before deleting your account.`;
      }
      plan.remove.push(org);
      continue;
    }
    if (membership.status === "active" && membership.role === "owner" && !others.some((m) => m.role === "owner")) {
      plan.blocked ??= `You're the only owner of ${org.name}. Make someone else an owner there first.`;
    }
    plan.leave.push(org);
  }
  return plan;
}

/** What deleting the signed-in person's account would do, or why it can't yet. */
export const check = query({
  args: {},
  handler: async (ctx) => {
    const user = await authenticatedUser(ctx);
    const plan = await planFor(ctx, user);
    return {
      blocked: plan.blocked ?? null,
      removes: plan.remove.map((org) => ({ name: org.name })),
      leaves: plan.leave.map((org) => org.name),
    };
  },
});

/** Delete the signed-in person's account here; their Clerk login stays. */
export const deleteMine = mutation({
  args: {},
  handler: async (ctx) => {
    const user = await authenticatedUser(ctx);
    const plan = await planFor(ctx, user);
    if (plan.blocked) throw new ConvexError(plan.blocked);
    await deleteAccount(ctx, user, plan);
    return null;
  },
});

/**
 * Clerk's user.deleted: the login is gone already, so nothing is refused.
 * A team whose only owner this was keeps its other members, owner-less,
 * and the billing of an account that goes is ended (billing/periods.ts).
 */
export const deleteByClerkId = internalMutation({
  args: { clerkId: v.string() },
  handler: async (ctx, { clerkId }) => {
    const user = await ctx.db
      .query("users")
      .withIndex("by_clerk_id", (q) => q.eq("clerkId", clerkId))
      .first();
    if (!user) return null;
    await deleteAccount(ctx, user, await planFor(ctx, user));
    return null;
  },
});

/** Mates that go with their owner's account: what removing one takes, and the calls it had. */
async function dropMates(ctx: MutationCtx, mates: Doc<"mates">[]): Promise<void> {
  for (const { _id: mateId } of mates) {
    await removeMateRecords(ctx, mateId);
    await ctx.scheduler.runAfter(0, internal.mates.phone.dropCalls, { mateId });
  }
}

async function deleteAccount(ctx: MutationCtx, user: Doc<"users">, plan: Plan) {
  for (const org of plan.remove) {
    await endBillingOf(ctx, org);
    // Mates and apps first, through their own removal, for what they hold
    // outside this database (phone numbers, pictures, hosting).
    const mates = await ctx.db
      .query("mates")
      .withIndex("by_org", (q) => q.eq("organizationId", org._id))
      .collect();
    const apps = await ctx.db
      .query("microApps")
      .withIndex("by_organization", (q) => q.eq("organizationId", org._id))
      .collect();
    // Reads who had what, so before any of it goes.
    await forgetAccount(ctx, org._id, mates, apps);
    await dropPlaybooksOf(ctx, apps);
    await dropMates(ctx, mates);
    for (const app of apps) if (app.status !== "deleted") await removeApp(ctx, app);
    const memberships = await ctx.db
      .query("memberships")
      .withIndex("by_org", (q) => q.eq("orgId", org._id))
      .collect();
    for (const membership of memberships) await ctx.db.delete(membership._id);
    await ctx.scheduler.runAfter(0, internal.core.users.deletion.purgeStep, { organizationId: org._id, step: 0 });
  }

  for (const org of plan.leave) {
    const mates = (
      await ctx.db
        .query("mates")
        .withIndex("by_org", (q) => q.eq("organizationId", org._id))
        .collect()
    ).filter((mate) => mate.ownerId === user._id);
    await forgetPerson(ctx, org._id, user._id, mates);
    await dropMates(ctx, mates);
    for (const { table, index, field } of PERSONAL_IN_TEAM) {
      for (const row of await indexed(ctx, table)
        .withIndex(index, (q) => q.eq("organizationId", org._id).eq(field, user._id))
        .take(1000)) {
        await deleteRow(ctx, table, row);
      }
    }
    // Their own projects go, and what their chats left on the team's cards.
    await ctx.scheduler.runAfter(0, internal.mates.boardWork.personGone, { organizationId: org._id, userId: user._id });
    const membership = await ctx.db
      .query("memberships")
      .withIndex("by_org_user", (q) => q.eq("orgId", org._id).eq("userId", user._id))
      .unique();
    await closeInvitesTo(ctx, org._id, user._id, "closed");
    await withdrawInvitesBy(ctx, org._id, user._id);
    if (membership) {
      await ctx.db.delete(membership._id);
      if (membership.status === "active") {
        await ctx.db.patch(org._id, { memberCount: Math.max(0, (org.memberCount ?? 1) - 1), syncedAt: Date.now() });
      }
      await ctx.scheduler.runAfter(0, internal.billing.actions.syncSeatQuantity, { organizationId: org._id });
    }
  }

  await deleteEditionRowsOf(ctx, user._id);
  for (const device of await ctx.db
    .query("pushDevices")
    .withIndex("by_user", (q) => q.eq("userId", user._id))
    .collect()) {
    await ctx.db.delete(device._id);
  }
  await dropSubscriptionsOf(ctx, user._id);
  await dropLessonsOf(ctx, user._id);
  await dropMateLinksOf(ctx, user._id);
  for (const greeting of await ctx.db
    .query("homeGreetings")
    .withIndex("by_user_org", (q) => q.eq("userId", user._id))
    .collect()) {
    await ctx.db.delete(greeting._id);
  }

  await ctx.db.patch(user._id, {
    clerkId: undefined,
    email: `deleted-${user._id}@deleted.invalid`,
    firstName: undefined,
    lastName: undefined,
    imageUrl: undefined,
    aiConsentAt: undefined,
    deletedAt: Date.now(),
    syncedAt: Date.now(),
  });
}

/**
 * One batch of an account's rows, table by table through ACCOUNT_PURGE;
 * the account's own row last. Each run schedules the next, so a large
 * account is never one oversized mutation, and a failed run is simply
 * run again from where it stopped.
 */
export const purgeStep = internalMutation({
  args: { organizationId: v.id("organizations"), step: v.number() },
  handler: async (ctx, { organizationId, step }) => {
    if (step >= ACCOUNT_PURGE.length) {
      if (await ctx.db.get(organizationId)) await ctx.db.delete(organizationId);
      return null;
    }
    const { table, index } = ACCOUNT_PURGE[step];
    const rows = await indexed(ctx, table)
      .withIndex(index, (q) => q.eq("organizationId", organizationId))
      .take(PURGE_BATCH);
    for (const row of rows) await deleteRow(ctx, table, row);
    await ctx.scheduler.runAfter(0, internal.core.users.deletion.purgeStep, {
      organizationId,
      step: rows.length === PURGE_BATCH ? step : step + 1,
    });
    return null;
  },
});
