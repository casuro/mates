import { ConvexError, v } from "convex/values";
import { internal } from "../_generated/api";
import { onOwnServer } from "../editionData";
import { mutation, query } from "../_generated/server";
import { requireServerSecret } from "../lib/serverSecret";
import { activeMember, isActiveMember, isLanguageList, isLanguageTag } from "./index";
import { isLocked, requireAllowed } from "./locked";

// The desktop a person's mates share (schema: mateWorkspaces): one computer,
// with a view per mate (mates.screen). The mate agent reports the sandbox it
// started or reconnected to and whether it is up; the mate page reads that
// to know whether a mate's view is live or the computer is asleep.

const status = v.union(v.literal("off"), v.literal("starting"), v.literal("running"));

// The signed-in user's desktop in this organization, or null.
export const getMine = query({
  args: { organizationId: v.id("organizations") },
  handler: async (ctx, { organizationId }) => {
    const user = await activeMember(ctx, organizationId);
    if (!user) return null;
    const workspace = await ctx.db
      .query("mateWorkspaces")
      .withIndex("by_org_user", (q) => q.eq("organizationId", organizationId).eq("userId", user._id))
      .first();
    return workspace ?? { status: "off" as const, streamUrl: undefined, sandboxId: undefined, updatedAt: 0 };
  },
});

// The owner's browser identity (schema: mateWorkspaces.browserIdentity),
// keyed by the mate the agent runs as. Read before a browser comes up,
// written once after the first one generated it.
export const identityForAgent = query({
  args: { mateId: v.id("mates"), secret: v.string() },
  handler: async (ctx, { mateId, secret }) => {
    requireServerSecret(secret);
    const mate = await ctx.db.get(mateId);
    if (!mate || isLocked(mate)) return null;
    const workspace = await ctx.db
      .query("mateWorkspaces")
      .withIndex("by_org_user", (q) => q.eq("organizationId", mate.organizationId).eq("userId", mate.ownerId))
      .first();
    return workspace?.browserIdentity ?? null;
  },
});

// Where Casuro knows nothing of the owner's browser yet (a mate made by
// quick start, before its chat ever opened): said so in the record.
export const DEFAULT_HOME = { timezone: "America/Los_Angeles", locale: "en-US", acceptLanguage: "en-US,en" };

// The rest of the owner's identity (schema: mateWorkspaces.browserHome):
// as recorded with it, or, until then, the owner's timezone and languages
// as their browser last reported them on the mate, else the defaults. A
// home recorded before the owner's browser had reported anything holds
// the defaults, so what it reports later counts there too.
export const homeForAgent = query({
  args: { mateId: v.id("mates"), secret: v.string() },
  handler: async (ctx, { mateId, secret }) => {
    requireServerSecret(secret);
    const mate = await ctx.db.get(mateId);
    if (!mate || isLocked(mate)) return { ...DEFAULT_HOME, recorded: false };
    const workspace = await ctx.db
      .query("mateWorkspaces")
      .withIndex("by_org_user", (q) => q.eq("organizationId", mate.organizationId).eq("userId", mate.ownerId))
      .first();
    const home = workspace?.browserHome;
    if (home) {
      const { screen, engineMajor } = home;
      const timezone = (home.defaulted && mate.timezone) || home.timezone;
      const locale = (home.defaulted && mate.locale) || home.locale;
      const acceptLanguage = (home.defaulted && (mate.acceptLanguage ?? mate.locale)) || home.acceptLanguage;
      return { screen, timezone, locale, acceptLanguage, engineMajor, recorded: true };
    }
    return {
      timezone: mate.timezone ?? DEFAULT_HOME.timezone,
      locale: mate.locale ?? DEFAULT_HOME.locale,
      acceptLanguage: mate.acceptLanguage ?? mate.locale ?? DEFAULT_HOME.acceptLanguage,
      recorded: false,
    };
  },
});

const homeArg = v.object({
  screen: v.string(),
  timezone: v.string(),
  locale: v.string(),
  acceptLanguage: v.string(),
  engineMajor: v.string(),
});

export const setIdentityForAgent = mutation({
  args: { mateId: v.id("mates"), secret: v.string(), identity: v.string(), home: v.optional(homeArg) },
  handler: async (ctx, { mateId, secret, identity, home }) => {
    requireServerSecret(secret);
    const mate = await ctx.db.get(mateId);
    if (!mate) throw new ConvexError("Mate not found");
    requireAllowed(mate);
    // Sanity: a JSON object, not a page's worth of anything.
    if (identity.length > 200_000 || !identity.trim().startsWith("{")) throw new ConvexError("Not an identity");
    if (home && (!isLanguageTag(home.locale) || !isLanguageList(home.acceptLanguage))) throw new ConvexError("Not a language");
    const existing = await ctx.db
      .query("mateWorkspaces")
      .withIndex("by_org_user", (q) => q.eq("organizationId", mate.organizationId).eq("userId", mate.ownerId))
      .first();
    // Recorded once, like the identity: defaulted when the owner's browser
    // had reported nothing to the mate.
    const browserHome = home
      ? { ...home, defaulted: !mate.timezone || !mate.locale, at: Date.now() }
      : undefined;
    // The first one written stays: two mates coming up at once must not
    // leave the owner with two identities. An identity kept from before
    // the record carried a home gets one.
    if (existing?.browserIdentity) {
      if (browserHome && !existing.browserHome) await ctx.db.patch(existing._id, { browserHome, updatedAt: Date.now() });
      return;
    }
    if (existing) {
      await ctx.db.patch(existing._id, {
        browserIdentity: identity,
        ...(browserHome && !existing.browserHome ? { browserHome } : {}),
        updatedAt: Date.now(),
      });
    } else {
      await ctx.db.insert("mateWorkspaces", {
        organizationId: mate.organizationId,
        userId: mate.ownerId,
        status: "off",
        browserIdentity: identity,
        ...(browserHome ? { browserHome } : {}),
        updatedAt: Date.now(),
      });
    }
  },
});

// The agent's report, keyed by the mate it is running as (the owner's
// desktop is the mate owner's). Absent fields are left as they are, so a
// "starting" report does not wipe the previous sandbox id.
export const reportForAgent = mutation({
  args: {
    mateId: v.id("mates"),
    secret: v.string(),
    status,
    sandboxId: v.optional(v.string()),
    streamUrl: v.optional(v.string()),
  },
  handler: async (ctx, { mateId, secret, status, sandboxId, streamUrl }) => {
    requireServerSecret(secret);
    const mate = await ctx.db.get(mateId);
    if (!mate) throw new ConvexError("Mate not found");
    requireAllowed(mate);
    const existing = await ctx.db
      .query("mateWorkspaces")
      .withIndex("by_org_user", (q) => q.eq("organizationId", mate.organizationId).eq("userId", mate.ownerId))
      .first();
    const patch = {
      status,
      updatedAt: Date.now(),
      ...(sandboxId !== undefined ? { sandboxId } : {}),
      // Off means the stream is gone whatever was reported before.
      ...(streamUrl !== undefined ? { streamUrl } : status === "off" ? { streamUrl: undefined } : {}),
    };
    if (existing) {
      await ctx.db.patch(existing._id, patch);
    } else {
      await ctx.db.insert("mateWorkspaces", {
        organizationId: mate.organizationId,
        userId: mate.ownerId,
        ...patch,
      });
    }
    // One that came up as its owner was removed goes too. On an own server alone: elsewhere a seat can be switched off for a while.
    if (sandboxId && (await onOwnServer(ctx)) && !(await isActiveMember(ctx, mate.organizationId, mate.ownerId))) {
      await ctx.scheduler.runAfter(0, internal.mates.leaving.stopOutside, { organizationId: mate.organizationId, userId: mate.ownerId, attempt: 0 });
    }
  },
});
