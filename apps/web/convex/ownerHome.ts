import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, type MutationCtx } from "./_generated/server";
import { insertOrganization } from "./core/organizations/main";
import { syncClerkUser } from "./core/users/main";
import { owner, type Person } from "./lib/ownerToken";
import { storedHash } from "./lib/ownerPassword";
import { firstAdmin, hashOf, serverSettings } from "./lib/signInAccounts";
import { LINK_MS, linkToken } from "./lib/signInLinks";

// The first admin of a server: their row, the organization everybody here is
// in, and their account. Made by the first start in the browser
// (team/server.ts), or from SERVER_PASSWORD where that is set, which is also
// how a server from before there were accounts moves over.

/** What the organization is called until it is given a name. */
export const HOME = { name: "My org", slug: "my-org" } as const;

/**
 * The organization the first admin is in, made when there is none. All of it
 * is read and written in one transaction, so two at once make one: Convex
 * runs the later one again, and it finds the first one's.
 */
async function ensureHome(ctx: MutationCtx, { id: clerkId, email, firstName, lastName }: Person): Promise<{ userId: Id<"users">; organizationId: Id<"organizations"> }> {
  const known = await ctx.db.query("users").withIndex("by_clerk_id", (q) => q.eq("clerkId", clerkId)).first();
  const userId = known?._id ?? (await syncClerkUser(ctx, { clerkId, email, emailVerified: true, firstName, lastName }));
  const seats = await ctx.db.query("memberships").withIndex("by_user", (q) => q.eq("userId", userId)).collect();
  const seat = seats.find(({ status }) => status === "active");
  if (seat) return { userId, organizationId: seat.orgId };
  const user = known ?? (await ctx.db.get(userId));
  if (!user) throw new Error("The first admin's row is gone");
  return { userId, organizationId: await insertOrganization(ctx, user, { ...HOME }) };
}

/** Makes the first admin's account and the server's settings. Only when there is none. */
export async function makeFirstAdmin(ctx: MutationCtx, person: Person, passwordHash: string, step?: Doc<"serverSettings">["step"]): Promise<Doc<"signInAccounts">> {
  const { userId, organizationId } = await ensureHome(ctx, person);
  if (!(await serverSettings(ctx))) await ctx.db.insert("serverSettings", { organizationId, way: "password", step });
  const accountId = await ctx.db.insert("signInAccounts", { subject: person.id, userId, email: person.email, passwordHash });
  return (await ctx.db.get(accountId))!;
}

/**
 * The first admin's account, or null when nobody is here yet. With
 * SERVER_PASSWORD set it is made now, and the sessions of that password
 * become theirs.
 */
export async function ensureFirstAdmin(ctx: MutationCtx): Promise<Doc<"signInAccounts"> | null> {
  const there = await firstAdmin(ctx);
  if (there) return there;
  const passwordHash = storedHash("SERVER_PASSWORD_HASH");
  if (!passwordHash) return null;
  const account = await makeFirstAdmin(ctx, owner(), passwordHash);
  const mark = await hashOf(passwordHash);
  for (const session of await ctx.db.query("ownerSessions").withIndex("by_account", (q) => q.eq("accountId", undefined)).collect()) {
    if (session.passwordMark === mark) await ctx.db.patch(session._id, { accountId: account._id, passwordMark: undefined });
    else await ctx.db.delete(session._id);
  }
  return account;
}

/** For the setup step (scripts/self-host-setup.mjs): whether somebody is here, and the email of one made just now, which they sign in with. */
export const ensure = internalMutation({
  args: {},
  returns: v.object({ started: v.boolean(), made: v.optional(v.string()) }),
  handler: async (ctx) => {
    const there = await firstAdmin(ctx);
    const admin = await ensureFirstAdmin(ctx);
    return { started: admin !== null, ...(admin && !there ? { made: admin.email } : {}) };
  },
});

/** For `self-host-setup.mjs reset-admin`: the token of a link that lets the first admin choose another password. */
export const resetAdmin = internalMutation({
  args: {},
  returns: v.union(v.null(), v.string()),
  handler: async (ctx) => {
    const account = await ensureFirstAdmin(ctx);
    if (!account) return null;
    const id = await ctx.db.insert("signInLinks", { purpose: "password", email: account.email, accountId: account._id, expiresAt: Date.now() + LINK_MS.password });
    return await linkToken(id);
  },
});
