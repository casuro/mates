import { ConvexError, v } from "convex/values";
import { internalQuery, mutation } from "../_generated/server";
import { botVendor, browserOutcome } from "../lib/browserOutcomes";
import { requireServerSecret } from "../lib/serverSecret";

// What a mate's browser met on each page it reached (schema: browserOutcomes),
// written by the Flue host after its daemon reports a navigation
// (apps/agents/flue src/sandboxes/browser-outcomes.ts): how often each domain
// refuses, and how often the owner is asked to step in, by configuration.
//
// A domain only. A value that carries a path, a query, a scheme, a port or
// credentials is refused rather than trimmed, so a caller that starts
// sending URLs fails loudly instead of quietly storing them.

const DOMAIN = /^(?=.{1,253}$)[a-z0-9-]+(?:\.[a-z0-9-]+)*$/;

/** A registrable domain as stored, or null when the value is anything more. */
export function storedDomain(value: string): string | null {
  const domain = value.trim().toLowerCase();
  return DOMAIN.test(domain) ? domain : null;
}

export const record = mutation({
  args: {
    secret: v.string(),
    workspaceKey: v.string(),
    mateId: v.id("mates"),
    configId: v.string(),
    domain: v.string(),
    outcome: browserOutcome,
    vendor: v.optional(botVendor),
    handoff: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    requireServerSecret(args.secret);
    const domain = storedDomain(args.domain);
    if (!domain) throw new ConvexError("A browser outcome takes a domain, not a URL");
    const mate = await ctx.db.get(args.mateId);
    if (!mate) return null;
    return await ctx.db.insert("browserOutcomes", {
      workspaceKey: args.workspaceKey,
      mateId: args.mateId,
      organizationId: mate.organizationId,
      configId: args.configId,
      domain,
      outcome: args.outcome,
      ...(args.vendor ? { vendor: args.vendor } : {}),
      ...(args.handoff !== undefined ? { handoff: args.handoff } : {}),
      at: Date.now(),
    });
  },
});

/** An organization's outcomes since `since`, newest first. */
export const forOrganization = internalQuery({
  args: { organizationId: v.id("organizations"), since: v.number(), limit: v.optional(v.number()) },
  handler: async (ctx, { organizationId, since, limit }) =>
    await ctx.db
      .query("browserOutcomes")
      .withIndex("by_org_time", (q) => q.eq("organizationId", organizationId).gte("at", since))
      .order("desc")
      .take(Math.min(limit ?? 500, 1000)),
});

/** One domain's outcomes since `since`, newest first, across organizations. */
export const forDomain = internalQuery({
  args: { domain: v.string(), since: v.number(), limit: v.optional(v.number()) },
  handler: async (ctx, { domain, since, limit }) =>
    await ctx.db
      .query("browserOutcomes")
      .withIndex("by_domain_time", (q) => q.eq("domain", domain.toLowerCase()).gte("at", since))
      .order("desc")
      .take(Math.min(limit ?? 500, 1000)),
});
