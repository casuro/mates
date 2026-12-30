import { query, mutation, type MutationCtx, type QueryCtx } from "../../_generated/server";
import { grantSignupCredits } from "../../billing/credits";
import { ensureDefaultMate } from "../../mates/index";
import { releaseLinesForOwner } from "../../mates/phone";
import { ConvexError, v } from "convex/values";
import { isSuspended, SIGNUP_REFUSED } from "../../lib/accountHold";
import { internal } from "../../_generated/api";
import type { Doc, Id } from "../../_generated/dataModel";
import { isAdminRole, requireActiveMember, requireOrganizationAdmin } from "../../lib/auth";
import { closeInvitesTo, openInvitesTo, withdrawInvitesBy } from "./openInvites";
import { scheduleSignupEvent } from "../../notifications/loops";
import { onOwnServer } from "../../editionData";
import { organizationProperties, scheduleProductEvent } from "../../analytics/events";

const NOT_JOINED = "They have not joined yet.";
type MembershipRole = Doc<"memberships">["role"];

/** Members are managed by an organization's admins; on an own server, in team/people.ts, which also ends their sessions and keeps the first admin. */
async function requireMembershipManager(ctx: MutationCtx, orgId: Id<"organizations">) {
  const { membership } = await requireOrganizationAdmin(ctx, orgId);
  if (await onOwnServer(ctx)) throw new ConvexError("People are managed in the server's settings, under Members.");
  return membership;
}

/** Owners are made, changed and removed by owners only. `after`: the role the seat keeps, null when it goes or is switched off. */
async function requireMayChange(ctx: MutationCtx, mine: Doc<"memberships">, seat: Doc<"memberships">, after: MembershipRole | null) {
  if ((seat.role === "owner" || after === "owner") && mine.role !== "owner") {
    throw new ConvexError("Only an owner can do this.");
  }
  if (seat.role !== "owner" || seat.status !== "active" || after === "owner") return;
  const active = await ctx.db
    .query("memberships")
    .withIndex("by_org_status", (q) => q.eq("orgId", seat.orgId).eq("status", "active"))
    .collect();
  if (!active.some((other) => other.role === "owner" && other._id !== seat._id)) {
    throw new ConvexError("An organization needs an owner. Make somebody else one first.");
  }
}

/**
 * Make someone an active member and run everything a new seat entails:
 * signup credits, their default Mate, the count of seats and the
 * notifications. For a seat its person asked for: the owner's of an
 * organization they make, and one on an own server, taken with a link or
 * through the provider (lib/signInAccounts.ts). Never on an admin's word
 * alone: whoever is invited takes their seat themself (invites.ts join).
 */
export async function activateMembership(
  ctx: MutationCtx,
  { orgId, userId, role, invitedByUserId }: {
    orgId: Id<"organizations">;
    userId: Id<"users">;
    role: MembershipRole;
    invitedByUserId: Id<"users">;
  },
): Promise<Id<"memberships">> {
  // Nobody seats an account that is shut out.
  if (isSuspended(await ctx.db.get(userId))) throw new ConvexError(SIGNUP_REFUSED);
  const now = Date.now();
  const existing = await ctx.db
    .query("memberships")
    .withIndex("by_org_user", (q) =>
      q.eq("orgId", orgId).eq("userId", userId)
    )
    .unique();
  if (existing && existing.status === "active") return existing._id;
  if (existing) await ctx.db.delete(existing._id);

  const id = await ctx.db.insert("memberships", {
    orgId,
    userId,
    role,
    status: "active",
    createdAt: now,
    invitedByUserId,
  });
  await closeInvitesTo(ctx, orgId, userId, "accepted");
  await grantSignupCredits(ctx, orgId, userId);
  await ensureDefaultMate(ctx, orgId, userId);
  // The subscription is priced per seat (billing/actions.ts).
  await ctx.scheduler.runAfter(0, internal.billing.actions.syncSeatQuantity, { organizationId: orgId });
  await ctx.scheduler.runAfter(
    0,
    internal.notifications.slack.sendMembershipAlert,
    { membershipId: id }
  );

  // The welcome email (notifications/loops.ts). createOrganization seats the
  // creator as inviting themself; anyone else here was added by an admin.
  const signupEvent = invitedByUserId === userId ? "owner_registered" : "user_registered";
  await scheduleSignupEvent(ctx, id, signupEvent);

  const org = await ctx.db.get(orgId);
  await ctx.db.patch(orgId, {
    memberCount: (org?.memberCount ?? 0) + 1,
    syncedAt: now,
  });
  await scheduleProductEvent(ctx, {
    userId,
    accountId: orgId,
    event: "account_created",
    properties: { signup_event: signupEvent, role, ...organizationProperties(org) },
  });
  return id;
}

/** The signed-in person's row, or null when signed out or not synced yet. */
async function signedInUser(ctx: QueryCtx): Promise<Doc<"users"> | null> {
  const identity = await ctx.auth.getUserIdentity();
  if (!identity) return null;
  return await ctx.db
    .query("users")
    .withIndex("by_clerk_id", (q) => q.eq("clerkId", identity.subject))
    .first();
}

/**
 * A person's seat in an organization: the caller's own, or anyone's to an
 * active member of that organization.
 */
export const getForUser = query({
  args: { orgId: v.id("organizations"), userId: v.id("users") },
  handler: async (ctx, { orgId, userId }) => {
    const me = await signedInUser(ctx);
    if (!me) return null;
    if (me._id !== userId) await requireActiveMember(ctx, orgId);
    return ctx.db
      .query("memberships")
      .withIndex("by_org_user", (q) =>
        q.eq("orgId", orgId).eq("userId", userId)
      )
      .unique();
  },
});

/** The caller's own seats; `userId` must be theirs. */
export const listMembershipsForUser = query({
  args: { userId: v.id("users") },
  handler: async (ctx, { userId }) => {
    const me = await signedInUser(ctx);
    if (!me || me._id !== userId) throw new ConvexError("Not authorized");
    return ctx.db
      .query("memberships")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .collect();
  },
});

export const checkCanDelete = query({
  args: { orgId: v.id("organizations") },
  handler: async (ctx, { orgId }) => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) {
      return false;
    }

    // Get the current user
    const user = await ctx.db
      .query("users")
      .withIndex("by_clerk_id", (q) => q.eq("clerkId", identity.subject))
      .first();

    if (!user) {
      return false;
    }

    // Get user's membership in the organization
    const membership = await ctx.db
      .query("memberships")
      .withIndex("by_org_user", (q) =>
        q.eq("orgId", orgId).eq("userId", user._id)
      )
      .unique();

    if (!membership || membership.status !== "active") {
      return false;
    }

    // Check if user has admin or owner role
    return membership.role === "admin" || membership.role === "owner";
  },
});

/** An organization's members, for its active members. */
export const listForOrg = query({
  args: { orgId: v.id("organizations") },
  handler: async (ctx, { orgId }) => {
    await requireActiveMember(ctx, orgId);
    const memberships = await ctx.db
      .query("memberships")
      .withIndex("by_org", (q) => q.eq("orgId", orgId))
      .collect();

    // Filter out external users that are candidates (not users)
    const filteredMemberships = [];
    for (const membership of memberships) {
      // If it's not an external membership, include it
      if (membership.status !== "external") {
        filteredMemberships.push(membership);
        continue;
      }

      // For external memberships, check if the user has externalObject: "user"
      const externalAccount = await ctx.db
        .query("userExternalAccounts")
        .withIndex("by_user", (q) => q.eq("userId", membership.userId))
        .filter((q) =>
          q.and(
            q.eq(q.field("organizationId"), orgId),
            q.eq(q.field("externalObject"), "user")
          )
        )
        .first();

      // Only include if there's a matching external account with externalObject: "user"
      if (externalAccount) {
        filteredMemberships.push(membership);
      }
    }

    return filteredMemberships;
  },
});

/** An organization's active and ATS-synced members, for its active members. */
export const listActiveAndExternalForOrg = query({
  args: { orgId: v.id("organizations") },
  handler: async (ctx, { orgId }) => {
    await requireActiveMember(ctx, orgId);
    const memberships = await ctx.db
      .query("memberships")
      .withIndex("by_org", (q) => q.eq("orgId", orgId))
      .collect();

    // Filter for active and external memberships, but exclude external candidates
    const filteredMemberships = [];
    for (const membership of memberships) {
      // Include active memberships
      if (membership.status === "active") {
        filteredMemberships.push(membership);
        continue;
      }

      // For external memberships, check if the user has externalObject: "user"
      if (membership.status === "external") {
        const externalAccount = await ctx.db
          .query("userExternalAccounts")
          .withIndex("by_user", (q) => q.eq("userId", membership.userId))
          .filter((q) =>
            q.and(
              q.eq(q.field("organizationId"), orgId),
              q.eq(q.field("externalObject"), "user")
            )
          )
          .first();

        // Only include if there's a matching external account with externalObject: "user"
        if (externalAccount) {
          filteredMemberships.push(membership);
        }
      }
    }

    return filteredMemberships;
  },
});

export const updateRole = mutation({
  args: {
    orgId: v.id("organizations"),
    userId: v.id("users"),
    role: v.union(
      // OR keep string but validate in code
      v.literal("owner"),
      v.literal("admin"),
      v.literal("recruiter"),
      v.literal("hiring_manager"),
      v.literal("interviewer"),
      v.literal("member"), // generic collaborator
      v.literal("viewer")
    ),
  },
  handler: async (ctx, { orgId, userId, role }) => {
    const mine = await requireMembershipManager(ctx, orgId);
    const membership = await ctx.db
      .query("memberships")
      .withIndex("by_org_user", (q) =>
        q.eq("orgId", orgId).eq("userId", userId)
      )
      .unique();

    if (!membership) {
      throw new Error("Membership not found");
    }

    await requireMayChange(ctx, mine, membership, role);
    if (role === "owner" && membership.status !== "active") throw new ConvexError(NOT_JOINED);
    await ctx.db.patch(membership._id, { role });
    // The invitation still out gives this role too.
    for (const invite of await openInvitesTo(ctx, orgId, userId)) await ctx.db.patch(invite._id, { role });
    if (!isAdminRole(role)) await withdrawInvitesBy(ctx, orgId, userId);
    return membership._id;
  },
});

export const toggleDisabled = mutation({
  args: {
    orgId: v.id("organizations"),
    userId: v.id("users"),
  },
  handler: async (ctx, { orgId, userId }) => {
    const mine = await requireMembershipManager(ctx, orgId);
    const membership = await ctx.db
      .query("memberships")
      .withIndex("by_org_user", (q) =>
        q.eq("orgId", orgId).eq("userId", userId)
      )
      .unique();

    if (!membership) {
      throw new Error("Membership not found");
    }

    if (membership.status !== "active" && membership.status !== "disabled") throw new ConvexError(NOT_JOINED);
    const newStatus = membership.status === "disabled" ? "active" : "disabled";
    await requireMayChange(ctx, mine, membership, newStatus === "active" ? membership.role : null);
    await ctx.db.patch(membership._id, {
      status: newStatus,
      updatedAt: Date.now(),
    });
    if (newStatus === "disabled") {
      await closeInvitesTo(ctx, orgId, userId, "closed");
      await withdrawInvitesBy(ctx, orgId, userId);
      // A disabled member's mates stop answering their phone numbers too.
      await releaseLinesForOwner(ctx, orgId, userId);
    }
    await ctx.scheduler.runAfter(0, internal.billing.actions.syncSeatQuantity, { organizationId: orgId });
    return membership._id;
  },
});

export const remove = mutation({
  args: { orgId: v.id("organizations"), userId: v.id("users") },
  handler: async (ctx, { orgId, userId }) => {
    const mine = await requireMembershipManager(ctx, orgId);
    const m = await ctx.db
      .query("memberships")
      .withIndex("by_org_user", (q) =>
        q.eq("orgId", orgId).eq("userId", userId)
      )
      .unique();
    if (m) await requireMayChange(ctx, mine, m, null);
    await closeInvitesTo(ctx, orgId, userId, "closed");
    await withdrawInvitesBy(ctx, orgId, userId);
    if (!m) return;
    await releaseLinesForOwner(ctx, orgId, userId);
    await ctx.db.delete(m._id);
    await ctx.scheduler.runAfter(0, internal.billing.actions.syncSeatQuantity, { organizationId: orgId });
    const org = await ctx.db.get(orgId);
    // Decrement memberCount only if the removed membership was active
    const shouldDecrement = m.status === "active";
    await ctx.db.patch(orgId, {
      memberCount: shouldDecrement
        ? Math.max(0, (org?.memberCount ?? 1) - 1)
        : (org?.memberCount ?? 0),
      syncedAt: Date.now(),
    });
  },
});
