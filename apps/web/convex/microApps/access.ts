import { ConvexError, v } from "convex/values";
import { internalMutation, mutation } from "../_generated/server";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import type { Doc, Id } from "../_generated/dataModel";
import { internal } from "../_generated/api";
import { authenticatedUser } from "../lib/auth";
import { microAppsEnabled, requireMicroApps } from "./flag";

// Who may do what with an app.
// Two questions, kept apart:
//
// - managing it (build, release, secrets, people): an active owner or admin
//   of the app's organization, or the person who created it while they are
//   still an active member.
// - opening it through the gateway: a manager as admin, an invited person
//   with the role they were given, and any active member of the app's
//   organization as member.

type Ctx = QueryCtx | MutationCtx;
export type AppRole = "admin" | "member";

const HANDOFF_TTL_MS = 60_000;

async function activeMembership(ctx: Ctx, organizationId: Id<"organizations">, userId: Id<"users">) {
  const membership = await ctx.db
    .query("memberships")
    .withIndex("by_org_user", (q) => q.eq("orgId", organizationId).eq("userId", userId))
    .unique();
  return membership?.status === "active" ? membership : null;
}

/** Whether this person may manage the app, by the app's own list. */
export async function isAppManager(ctx: Ctx, app: Doc<"microApps">, userId: Id<"users">): Promise<boolean> {
  const membership = await activeMembership(ctx, app.organizationId, userId);
  if (!membership) return false;
  return membership.role === "owner" || membership.role === "admin" || app.createdBy === userId;
}

/**
 * The app and the signed-in person when they may manage it; throws
 * otherwise. Checks the flag first, and treats a deleted app as gone.
 */
export async function requireAppManager(
  ctx: Ctx,
  appId: Id<"microApps">
): Promise<{ app: Doc<"microApps">; user: Doc<"users"> }> {
  const user = await authenticatedUser(ctx);
  const app = await ctx.db.get(appId);
  if (!app || app.status === "deleted") throw new ConvexError("App not found");
  requireMicroApps(app.organizationId);
  if (!(await isAppManager(ctx, app, user._id))) throw new ConvexError("Not authorized for this app");
  return { app, user };
}

/**
 * For a page's live queries: null once the app is gone (deleted, or never
 * there), so a page open on an app that is deleted, by this person or
 * anyone, can leave quietly rather than fail. Anyone else is refused as by
 * requireAppManager.
 */
export async function appManagerOrGone(
  ctx: Ctx,
  appId: Id<"microApps">
): Promise<{ app: Doc<"microApps">; user: Doc<"users"> } | null> {
  const app = await ctx.db.get(appId);
  if (!app || app.status === "deleted") return null;
  return await requireAppManager(ctx, appId);
}

/** The role this person would have inside the app, or null when they may not open it. */
export async function canOpenApp(ctx: Ctx, app: Doc<"microApps">, userId: Id<"users">): Promise<AppRole | null> {
  if (app.status === "deleted") return null;
  if (await isAppManager(ctx, app, userId)) return "admin";
  const user = await ctx.db.get(userId);
  if (user?.email) {
    const invited = await ctx.db
      .query("microAppMembers")
      .withIndex("by_app_email", (q) => q.eq("appId", app._id).eq("email", user.email.trim().toLowerCase()))
      .unique();
    if (invited) return invited.role;
  }
  if (await activeMembership(ctx, app.organizationId, userId)) {
    return "member";
  }
  return null;
}

// ---------------------------------------------------------------------------
// Small crypto helpers shared by the other microApps files.

export function base64url(bytes: Uint8Array): string {
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** 32 random bytes, base64url: app tokens, gateway secrets, handoff codes. */
export function randomToken(): string {
  return base64url(crypto.getRandomValues(new Uint8Array(32)));
}

export async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

export function appsDomain(): string | null {
  return process.env.APPS_DOMAIN?.trim().replace(/^\.+|\.+$/g, "") || null;
}

// ---------------------------------------------------------------------------
// The handoff from the web app to the gateway: a code is bound to the
// browser that started the sign-in.

export type HandoffSpace = "live" | "preview";
const spaceArg = v.union(v.literal("live"), v.literal("preview"));

/** The gateway's state cookie value: 16 random bytes, base64url, so 22 characters; some room either way. */
const STATE = /^[A-Za-z0-9_-]{16,128}$/;

/** The host a space of an app is served on. Slugs never contain "--" (slugs.ts), so a preview host never names another app. */
export function spaceHost(slug: string, space: HandoffSpace, domain: string): string {
  return space === "preview" ? `${slug}--preview.${domain}` : `${slug}.${domain}`;
}

/**
 * A one-time code for the signed-in person to carry to the app's gateway.
 * Only its sha256 is kept, with the sha256 of the state the gateway set in
 * the browser that was sent here; it works once, for 60 s, for this app
 * and this space only, and only alongside that state. The preview space is
 * the builder's sandbox: only the app's managers open it, as admin.
 */
export const issueHandoff = mutation({
  args: { slug: v.string(), space: v.optional(spaceArg), state: v.string() },
  handler: async (ctx, { slug, space = "live", state }): Promise<{ code: string; callbackUrl: string }> => {
    const user = await authenticatedUser(ctx);
    if (!STATE.test(state)) throw new ConvexError("This sign-in link is not valid; open the app again");
    const app = await ctx.db
      .query("microApps")
      .withIndex("by_slug", (q) => q.eq("slug", slug))
      .unique();
    if (!app || app.status === "deleted") throw new ConvexError("App not found");
    requireMicroApps(app.organizationId);
    let role: AppRole | null;
    if (space === "preview") {
      role = (await isAppManager(ctx, app, user._id)) ? "admin" : null;
      if (!role) throw new ConvexError("Only the people who manage this app may open its preview");
    } else {
      if (app.status !== "live") throw new ConvexError("This app is not live");
      role = await canOpenApp(ctx, app, user._id);
      if (!role) throw new ConvexError("You may not open this app");
    }
    const domain = appsDomain();
    if (!domain) throw new ConvexError("APPS_DOMAIN is not configured");

    const code = randomToken();
    await ctx.db.insert("microAppHandoffs", {
      codeHash: await sha256Hex(code),
      appId: app._id,
      userId: user._id,
      role,
      space,
      stateHash: await sha256Hex(state),
      expiresAt: Date.now() + HANDOFF_TTL_MS,
    });
    // The page adds `&return=<url>`; the code is already in the address.
    const callbackUrl = `https://${spaceHost(app.slug, space, domain)}/_casuro/callback?code=${encodeURIComponent(code)}`;
    return { code, callbackUrl };
  },
});

/**
 * The gateway's side of the handoff (http.ts, POST handoff.redeem): the
 * visitor the code names, or null when the code is unknown, used, expired,
 * for another app or space, carried with a missing or different state, or
 * the person may no longer open the app. A code is spent by its first
 * redeem whatever the answer, so a stolen code tried with the wrong state
 * is dead for its owner too, and cannot be tried again.
 */
export const redeemHandoff = internalMutation({
  args: { slug: v.string(), space: v.optional(spaceArg), code: v.string(), state: v.optional(v.string()) },
  handler: async (
    ctx,
    { slug, space = "live", code, state }
  ): Promise<{ visitor: { id: string; email: string; name: string | null; role: AppRole } } | null> => {
    const codeHash = await sha256Hex(code);
    const handoff = await ctx.db
      .query("microAppHandoffs")
      .withIndex("by_code_hash", (q) => q.eq("codeHash", codeHash))
      .unique();
    if (!handoff || handoff.usedAt !== undefined) return null;
    const now = Date.now();
    await ctx.db.patch(handoff._id, { usedAt: now });
    if (handoff.expiresAt < now) return null;
    if ((handoff.space ?? "live") !== space) return null;
    if (!handoff.stateHash || !state || handoff.stateHash !== (await sha256Hex(state))) return null;

    const app = await ctx.db.get(handoff.appId);
    if (!app || app.slug !== slug || app.status === "deleted") return null;
    if (!microAppsEnabled(app.organizationId)) return null;
    const user = await ctx.db.get(handoff.userId);
    if (!user) return null;

    // Asked again: an invitation or membership may have ended in the 60 s.
    let role: AppRole | null;
    if (space === "preview") {
      role = (await isAppManager(ctx, app, user._id)) ? "admin" : null;
    } else {
      if (app.status !== "live") return null;
      role = await canOpenApp(ctx, app, user._id);
    }
    if (!role) return null;

    if (space === "live") {
      // An invited person is linked to their account the first time they come in.
      const invited = await ctx.db
        .query("microAppMembers")
        .withIndex("by_app_email", (q) => q.eq("appId", app._id).eq("email", user.email.trim().toLowerCase()))
        .unique();
      if (invited && !invited.userId) await ctx.db.patch(invited._id, { userId: user._id });
    }

    const name = [user.firstName, user.lastName].filter(Boolean).join(" ") || null;
    return { visitor: { id: user._id, email: user.email, name, role } };
  },
});

const DAY_MS = 24 * 60 * 60 * 1000;
const SWEEP_PAGE = 500;

/**
 * Deletes handoff rows that expired more than a day ago (daily cron), a
 * page at a time by `by_expires` so one run never reads more than a
 * mutation may; it schedules itself again while a full page came back.
 */
export const sweepHandoffs = internalMutation({
  args: {},
  handler: async (ctx): Promise<{ deleted: number; more: boolean }> => {
    const before = Date.now() - DAY_MS;
    const rows = await ctx.db
      .query("microAppHandoffs")
      .withIndex("by_expires", (q) => q.lt("expiresAt", before))
      .take(SWEEP_PAGE);
    for (const row of rows) await ctx.db.delete(row._id);
    const more = rows.length === SWEEP_PAGE;
    if (more) await ctx.scheduler.runAfter(0, internal.microApps.access.sweepHandoffs, {});
    return { deleted: rows.length, more };
  },
});
