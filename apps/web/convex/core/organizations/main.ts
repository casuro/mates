import { v } from "convex/values";
import { ConvexError } from "convex/values";
import { query, mutation, internalMutation, internalQuery, type MutationCtx } from "../../_generated/server";
import type { Doc, Id } from "../../_generated/dataModel";
import type { WithoutSystemFields } from "convex/server";
import { internal } from "../../_generated/api";
import { classifyEmail } from "../../lib/email";
import { newOrganizationFields } from "../../billing/plans";
import { authenticatedUser, requireActiveMember, requireOrganizationAdmin } from "../../lib/auth";
import { beforeFirstOrganization, newOrganizationArgs, organizationRefused } from "../../abuse";
import { isSuspended, SIGNUP_REFUSED } from "../../lib/accountHold";
import { endBillingOf, ensureOrganizationPeriod } from "../../billing/periods";
import { activateMembership } from "../users/memberships";
import { releaseLinesForOwner } from "../../mates/phone";
import { defaultProjectFor } from "../../mates/projects";
import { onOwnServer } from "../../editionData";

/**
 * The whole organization row (its settings included) is for its
 * active members; anyone else gets null. A candidate's page shows the
 * organization's name and logo from getOrganizationFace instead.
 */
export const getOrganizationById = query({
  args: { id: v.id("organizations") },
  handler: async (ctx, { id }) => {
    try {
      await requireActiveMember(ctx, id);
    } catch (error) {
      if (error instanceof ConvexError) return null;
      throw error;
    }
    return await ctx.db.get(id);
  },
});

/** What a candidate or a visitor is shown of an organization: its name and logo. */
export const getOrganizationFace = query({
  args: { id: v.id("organizations") },
  handler: async (ctx, { id }) => {
    const organization = await ctx.db.get(id);
    if (!organization) return null;
    return { _id: organization._id, name: organization.name, imageUrl: organization.imageUrl };
  },
});

/** The organization row, for the server's own work (billing). */
export const getOrganizationInternal = internalQuery({
  args: { id: v.id("organizations") },
  handler: async (ctx, { id }) => {
    return await ctx.db.get(id);
  },
});

/**
 * Make an organization and seat its creator as owner: the one way an
 * organization comes to be, whether someone names it (createOrganization)
 * or it is made for them at sign-up (ensureOwnOrganization). What else its
 * row starts with is the edition's (billing/plans.ts newOrganizationFields).
 * Seating the creator here, in the same transaction, is what lets membership mutations require an admin with no
 * bootstrap exception (core/users/memberships.ts); it also brings their
 * default mate. The default project is made here too.
 */
export async function insertOrganization(
  ctx: MutationCtx,
  creator: Doc<"users">,
  fields: Omit<WithoutSystemFields<Doc<"organizations">>, "syncedAt">,
): Promise<Id<"organizations">> {
  const now = Date.now();
  await beforeFirstOrganization(ctx, creator);
  const orgId = await ctx.db.insert("organizations", {
    ...fields,
    // Counted as people are seated (activateMembership), never taken from the request.
    syncedAt: now,
    ...newOrganizationFields(fields, now),
  });
  const organization = await ctx.db.get(orgId);
  if (organization) await ensureOrganizationPeriod(ctx, organization, null, now);
  await activateMembership(ctx, {
    orgId,
    userId: creator._id,
    role: "owner",
    invitedByUserId: creator._id,
  });
  await defaultProjectFor(ctx, orgId, creator._id);
  return orgId;
}

/** An own server has one organization, made with its first admin: nobody makes, or deletes, another. */
const ONE_ORGANIZATION = "This server has one organization.";

/** What an organization made for someone at sign-up is called, always; they can rename it. */
export const OWN_ORGANIZATION_NAME = "Default organization";

/**
 * Everybody starts with an organization. Someone signed in who belongs to
 * none gets one of their own, as its owner, made the way any organization
 * is (insertOrganization). Idempotent: anyone already active somewhere gets
 * that organization back, so a second call makes nothing.
 */
export const ensureOwnOrganization = mutation({
  args: {},
  returns: v.id("organizations"),
  handler: async (ctx) => {
    const user = await authenticatedUser(ctx);
    const memberships = await ctx.db
      .query("memberships")
      .withIndex("by_user", (q) => q.eq("userId", user._id))
      .collect();
    const active = memberships.find((membership) => membership.status === "active");
    if (active) return active.orgId;
    // Somebody removed: they would otherwise be back in with an organization of their own.
    if (await onOwnServer(ctx)) throw new ConvexError("You are not on this server any more. Ask its admin for an invitation.");
    if (isSuspended(user)) throw new ConvexError(SIGNUP_REFUSED);
    const refused = organizationRefused(user, "own");
    if (refused) throw new ConvexError(refused);
    return await insertOrganization(ctx, user, { name: OWN_ORGANIZATION_NAME });
  },
});

// Mutation functions
export const createOrganization = mutation({
  args: {
    name: v.string(),
    slug: v.optional(v.string()),
    domain: v.optional(v.string()),
    imageUrl: v.optional(v.string()),
    memberCount: v.optional(v.number()),
    website: v.optional(v.string()),
    ...newOrganizationArgs,
  },
  handler: async (ctx, { memberCount: _counted, ...args }) => {
    if (await onOwnServer(ctx)) throw new ConvexError(ONE_ORGANIZATION);
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) {
      throw new ConvexError({
        code: "UNAUTHENTICATED",
        message: "You must be signed in to create an organization.",
      });
    }
    const currentUser = await ctx.db
      .query("users")
      .withIndex("by_clerk_id", (q) => q.eq("clerkId", identity.subject))
      .first();
    const callerEmail = (currentUser?.email || identity.email || "").toString();
    if (!currentUser) {
      throw new ConvexError("User not found. Sync the signed-in user first.");
    }
    if (isSuspended(currentUser)) throw new ConvexError(SIGNUP_REFUSED);
    const refused = organizationRefused(currentUser, "named");
    if (refused) throw new ConvexError(refused);

    // The domain decides who the first-run page sends to this organization
    // and who it refuses a create form, so only the creator's own email
    // domain may be claimed. A shared provider's domain (gmail.com) is
    // never claimed.
    let domain: string | undefined;
    if (args.domain) {
      const requested = args.domain.trim().toLowerCase();
      const own = callerEmail.trim().toLowerCase().split("@")[1];
      if (!own || requested !== own) {
        throw new ConvexError("An organization can only claim your own email's domain.");
      }
      domain = classifyEmail(callerEmail).isWorkEmail ? requested : undefined;
    }

    const orgId = await insertOrganization(ctx, currentUser, {
      ...args,
      domain,
      brandingStatus: args.website ? "pending" : undefined,
    });

    // Schedule branding scrape if website is provided
    if (args.website) {
      await ctx.scheduler.runAfter(
        0,
        internal.core.organizations.actions.scrapeOrganizationBranding,
        { orgId, websiteUrl: args.website }
      );
    }

    return orgId;
  },
});

export const updateOrganization = mutation({
  args: {
    id: v.id("organizations"),
    name: v.optional(v.string()),
    slug: v.optional(v.string()),
    imageUrl: v.optional(v.string()),
    memberCount: v.optional(v.number()),
  },
  handler: async (ctx, { id, ...updates }) => {
    await requireOrganizationAdmin(ctx, id);
    await ctx.db.patch(id, {
      ...updates,
      syncedAt: Date.now(),
    });

    return id;
  },
});

export const removeOrganization = mutation({
  args: { id: v.id("organizations") },
  handler: async (ctx, { id }) => {
    // Check authentication
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) {
      throw new Error("Unauthorized: User not authenticated");
    }

    // Get the current user
    const currentUser = await ctx.db
      .query("users")
      .withIndex("by_clerk_id", (q) => q.eq("clerkId", identity.subject))
      .first();

    if (!currentUser) {
      throw new Error("Unauthorized: User not found");
    }

    // Check if the organization exists
    const organization = await ctx.db.get(id);
    if (!organization) {
      throw new Error("Organization not found");
    }

    // Check user's membership and role in this organization
    const membership = await ctx.db
      .query("memberships")
      .withIndex("by_org_user", (q) =>
        q.eq("orgId", id).eq("userId", currentUser._id)
      )
      .unique();

    if (!membership) {
      throw new Error("Unauthorized: User is not a member of this organization");
    }

    // Only owners can delete the organization
    if (membership.role !== "owner") {
      throw new Error("Unauthorized: Only organization owners can delete the organization");
    }

    // Check if user is active member
    if (membership.status !== "active") {
      throw new Error("Unauthorized: User membership is not active");
    }

    if (await onOwnServer(ctx)) throw new ConvexError(ONE_ORGANIZATION);

    await endBillingOf(ctx, organization);

    // Delete all memberships for this organization first
    const memberships = await ctx.db
      .query("memberships")
      .withIndex("by_org", (q) => q.eq("orgId", id))
      .collect();

    for (const membershipToDelete of memberships) {
      await releaseLinesForOwner(ctx, id, membershipToDelete.userId);
      await ctx.db.delete(membershipToDelete._id);
    }

    // Delete the organization
    await ctx.db.delete(id);

    return id;
  },
});

// Check if current user can delete organization (is owner)
export const canDeleteOrganization = query({
  args: { id: v.id("organizations") },
  handler: async (ctx, { id }) => {
    // Check authentication
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) {
      return false;
    }

    // Get the current user
    const currentUser = await ctx.db
      .query("users")
      .withIndex("by_clerk_id", (q) => q.eq("clerkId", identity.subject))
      .first();

    if (!currentUser) {
      return false;
    }

    // Check user's membership and role in this organization
    const membership = await ctx.db
      .query("memberships")
      .withIndex("by_org_user", (q) =>
        q.eq("orgId", id).eq("userId", currentUser._id)
      )
      .unique();

    if (!membership) {
      return false;
    }

    // Only owners can delete the organization
    return membership.role === "owner" && membership.status === "active" && !(await onOwnServer(ctx));
  },
});

export const getOrganizationByDomain = query({
  args: { domain: v.string() },
  handler: async (ctx, { domain }) => {
    const domainLower = domain.toLowerCase();

    // Try exact domain match using index
    const byDomain = await ctx.db
      .query("organizations")
      .withIndex("by_domain", (q) => q.eq("domain", domainLower))
      .first();

    // The sign-in page only needs to know which organization a domain
    // belongs to; the rest of the row is its members'.
    return byDomain ? { _id: byDomain._id, name: byDomain.name, slug: byDomain.slug } : null;
  },
});

// Internal mutation for updating branding data from Firecrawl scrape
export const updateOrganizationBranding = internalMutation({
  args: {
    id: v.id("organizations"),
    imageUrl: v.optional(v.string()),
    brandingStatus: v.optional(v.string()),
  },
  handler: async (ctx, { id, ...updates }) => {
    // Filter out undefined values
    const patch: Record<string, string | number> = { syncedAt: Date.now() };
    for (const [key, value] of Object.entries(updates)) {
      if (value !== undefined) {
        patch[key] = value;
      }
    }
    await ctx.db.patch(id, patch);
    return id;
  },
});
