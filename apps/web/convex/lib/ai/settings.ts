/**
 * Admin-facing reads and writes for per-organization model overrides.
 *
 * Write access is restricted to org admins and owners: changing a site's
 * model changes it for everyone in the organization.
 */

import { v } from "convex/values";
import {
  internalQuery,
  mutation,
  query,
  type QueryCtx,
} from "../../_generated/server";
import { ConvexError } from "convex/values";
import { Id } from "../../_generated/dataModel";
import {
  MODEL_CATALOG,
  getCatalogModel,
  hasCapabilities,
  isRouter,
  meetsMinimumTier,
  type CatalogModel,
} from "./catalog";
import { REGISTRY, getGroup, getSite, isGroupKey, isSiteKey } from "./registry";
import { readExtraModels } from "./dynamicModels";
import { OFFERS_ALL_MODELS } from "./editionModels";
import { readAllowedById } from "./modelAccess";
import { routingSeedFor, siteFit } from "./routable";
import { overrideRejectionReason, resolveSite, type OverrideRow } from "./resolution";

/** Read every override for an organization. */
async function readOverrides(
  ctx: QueryCtx,
  organizationId: Id<"organizations">
): Promise<OverrideRow[]> {
  const rows = await ctx.db
    .query("orgModelOverrides")
    .withIndex("by_org", (q) => q.eq("organizationId", organizationId))
    .collect();
  return rows.map((r) => ({ key: r.key, model: r.model }));
}

/**
 * Internal read used by the runtime client. Deliberately not access-controlled:
 * it runs inside background actions on behalf of the system, not a user.
 */
/** The non-catalog models the org's overrides name and it allows, for the runtime resolver. */
export const getExtraModelsForOrg = internalQuery({
  args: { organizationId: v.id("organizations") },
  handler: async (ctx, { organizationId }) => {
    const overrides = await readOverrides(ctx, organizationId);
    const extras = await readExtraModels(ctx, organizationId, overrides.map((o) => o.model));
    return [...extras.values()];
  },
});

/**
 * What a registry site set to Casuro Auto may choose between: the org's
 * allowed models that fit the site (lib/ai/routable.ts). Read by the
 * runtime client right before a routed call.
 */
export const getRoutingForSite = internalQuery({
  args: { organizationId: v.id("organizations"), siteKey: v.string() },
  handler: async (ctx, { organizationId, siteKey }) => {
    return await routingSeedFor(ctx, organizationId, siteFit(siteKey));
  },
});

export const getOverridesForOrg = internalQuery({
  args: { organizationId: v.id("organizations") },
  handler: async (ctx, { organizationId }): Promise<OverrideRow[]> => {
    return await readOverrides(ctx, organizationId);
  },
});

/**
 * The caller's place in the organization: an active member, and whether
 * they are an admin or owner. Anyone in it may see which models it runs
 * on (Settings > Models); only its admins change them.
 */
async function requireOrgMember(
  ctx: QueryCtx,
  organizationId: Id<"organizations">
): Promise<{ userId: Id<"users">; isAdmin: boolean }> {
  const identity = await ctx.auth.getUserIdentity();
  if (!identity) throw new ConvexError("Unauthorized");

  const user = await ctx.db
    .query("users")
    .withIndex("by_clerk_id", (q) => q.eq("clerkId", identity.subject))
    .first();
  if (!user) throw new ConvexError("Unauthorized");

  const membership = await ctx.db
    .query("memberships")
    .withIndex("by_org_user", (q) =>
      q.eq("orgId", organizationId).eq("userId", user._id)
    )
    .unique();

  if (!membership || membership.status !== "active") {
    throw new ConvexError("Not authorized for this account");
  }
  return { userId: user._id, isAdmin: membership.role === "admin" || membership.role === "owner" };
}

/** Caller must be an active admin or owner of the organization. */
async function requireOrgAdmin(
  ctx: QueryCtx,
  organizationId: Id<"organizations">
): Promise<Id<"users">> {
  const { userId, isAdmin } = await requireOrgMember(ctx, organizationId);
  if (!isAdmin) throw new ConvexError("Only organization admins can change AI models");
  return userId;
}

function serializeModel(m: CatalogModel) {
  return {
    id: m.id,
    label: m.label,
    provider: m.provider,
    tier: m.tier,
    capabilities: m.capabilities,
    costPer1MInput: m.costPer1MInput,
    costPer1MOutput: m.costPer1MOutput,
    ...(m.older ? { older: true as const } : {}),
    deprecated: m.deprecated ?? false,
  };
}

/**
 * Everything the settings page renders: each group, each site beneath it, the
 * effective model, where it came from, and which models may be selected.
 */
export const getEffectiveModelConfig = query({
  args: { organizationId: v.id("organizations") },
  handler: async (ctx, { organizationId }) => {
    // Read by any active member; `canEdit` says whether to offer the
    // pickers. setOverride and clearOverride enforce it.
    const { isAdmin } = await requireOrgMember(ctx, organizationId);
    const overrides = await readOverrides(ctx, organizationId);
    const byKey = new Map(overrides.map((o) => [o.key, o.model]));

    // What this organization allows (lib/ai/modelAccess.ts): the catalog
    // unless an admin turned a model off, plus what they enabled from the
    // wider registry, which stands beside the catalog in every picker and
    // is checked against a site's requirements the same way. A model
    // already chosen for a task stays offered there, so turning one off
    // never leaves that task's picker showing something it cannot select
    // back; setOverride takes it nowhere else.
    const allowedById = await readAllowedById(ctx, organizationId);
    const extras = await readExtraModels(ctx, organizationId);
    const known = [...MODEL_CATALOG, ...extras.values()];
    // Where all of OpenRouter's are offered, as every picker lists them.
    const everything = OFFERS_ALL_MODELS ? [...allowedById.values(), ...known.filter((m) => !allowedById.has(m.id))] : known;
    // The router is never on the access list (it is a choice over it), so
    // it is offered on its own account.
    const allowedAt = (key: string) => (m: CatalogModel) =>
      m.router === true || allowedById.has(m.id) || m.id === byKey.get(key);

    return {
      canEdit: isAdmin,
      catalog: everything.map(serializeModel),
      groups: REGISTRY.map((group) => ({
        key: group.key,
        label: group.label,
        description: group.description,
        override: byKey.get(group.key) ?? null,
        // A group-level choice must be usable by at least one member site, so
        // offer the intersection of what its sites can accept.
        selectable: everything.filter(
          (m) =>
            !m.deprecated &&
            allowedAt(group.key)(m) &&
            meetsMinimumTier(m, group.minimumTier) &&
            group.sites.some(
              (s) =>
                hasCapabilities(m, s.requires) && meetsMinimumTier(m, s.minimumTier)
            )
        ).map(serializeModel),
        sites: group.sites.map((site) => {
          const resolved = resolveSite(site.key, overrides, extras);
          return {
            key: site.key,
            label: site.label,
            description: site.description,
            defaultModel: site.defaultModel,
            requires: site.requires,
            minimumTier: site.minimumTier,
            perOrg: site.perOrg !== false,
            override: byKey.get(site.key) ?? null,
            effectiveModel: resolved.model,
            source: resolved.source,
            ignoredOverride: resolved.ignoredOverride ?? null,
            selectable: everything
              .filter(
                (m) =>
                  !m.deprecated &&
                  hasCapabilities(m, site.requires) &&
                  meetsMinimumTier(m, site.minimumTier) &&
                  allowedAt(site.key)(m),
              )
              .map(serializeModel),
          };
        }),
      })),
    };
  },
});

/**
 * Set an override at either level. Validated against the models the
 * organization allows, so a bad model is rejected here, at the point a human
 * can see the error, rather than later inside a background job.
 */
export const setOverride = mutation({
  args: {
    organizationId: v.id("organizations"),
    key: v.string(),
    model: v.string(),
  },
  handler: async (ctx, { organizationId, key, model }) => {
    const userId = await requireOrgAdmin(ctx, organizationId);

    const existing = await ctx.db
      .query("orgModelOverrides")
      .withIndex("by_org_key", (q) =>
        q.eq("organizationId", organizationId).eq("key", key)
      )
      .unique();
    // Already this task's model: nothing to decide, even if it has been
    // turned off since.
    if (existing?.model === model) return { key, model, created: false };

    // Casuro Auto, or a model the organization allows: the catalog unless
    // an admin turned it off, plus what they enabled from the wider
    // registry. The page offers exactly these, described the same way.
    const picked = isRouter(model)
      ? getCatalogModel(model)
      : (await readAllowedById(ctx, organizationId)).get(model);
    if (!picked) {
      throw new ConvexError(
        `${getCatalogModel(model)?.label ?? `"${model}"`} is not enabled for this organization`
      );
    }

    if (isSiteKey(key)) {
      const site = getSite(key)!;
      if (site.perOrg === false) {
        throw new ConvexError(
          `${site.label} runs outside an organization and cannot be overridden`
        );
      }
      const reason = overrideRejectionReason(site, picked, model);
      if (reason) throw new ConvexError(reason);
    } else if (isGroupKey(key)) {
      const group = getGroup(key)!;
      if (!meetsMinimumTier(picked, group.minimumTier)) {
        throw new ConvexError(
          `${picked.label} is below the ${group.minimumTier} tier required for ${group.label}`
        );
      }
      // A group override that no member site can use is always a mistake.
      const usable = group.sites.some(
        (s) =>
          hasCapabilities(picked, s.requires) &&
          meetsMinimumTier(picked, s.minimumTier)
      );
      if (!usable) {
        throw new ConvexError(
          `No task in ${group.label} can run on ${picked.label}`
        );
      }
    } else {
      throw new ConvexError(`Unknown AI task key: ${key}`);
    }

    if (existing) {
      await ctx.db.patch(existing._id, {
        model,
        updatedBy: userId,
        updatedAt: Date.now(),
      });
      return { key, model, created: false };
    }

    await ctx.db.insert("orgModelOverrides", {
      organizationId,
      key,
      model,
      updatedBy: userId,
      updatedAt: Date.now(),
    });
    return { key, model, created: true };
  },
});

/** Clear an override, falling back to the group override or the code default. */
export const clearOverride = mutation({
  args: { organizationId: v.id("organizations"), key: v.string() },
  handler: async (ctx, { organizationId, key }) => {
    await requireOrgAdmin(ctx, organizationId);

    const existing = await ctx.db
      .query("orgModelOverrides")
      .withIndex("by_org_key", (q) =>
        q.eq("organizationId", organizationId).eq("key", key)
      )
      .unique();

    if (!existing) return { key, cleared: false };
    await ctx.db.delete(existing._id);
    return { key, cleared: true };
  },
});
