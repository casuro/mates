import { ConvexError } from "convex/values";
import type { Doc } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { isActiveMember } from "../mates/index";
import { PRODUCT_NAME } from "./product";

// The person behind a call from one of Casuro's own servers that verified
// a Clerk token itself (the MCP server, docs/mcp-server.md) and passes the Clerk user id with the server
// secret. The token never reaches Convex; these resolve whom it was for and
// where they belong, by the app's own rules.

type Ctx = QueryCtx | MutationCtx;

/** The Casuro user a verified Clerk user id names. */
export async function userForClerkId(ctx: Ctx, clerkUserId: string): Promise<Doc<"users">> {
  const user = await ctx.db
    .query("users")
    .withIndex("by_clerk_id", (q) => q.eq("clerkId", clerkUserId))
    .first();
  if (!user) throw new ConvexError(`No ${PRODUCT_NAME} account for this sign-in.`);
  return user;
}

/** The accounts this person is an active member of. */
export async function activeAccountsOf(ctx: Ctx, user: Doc<"users">): Promise<Doc<"organizations">[]> {
  const memberships = await ctx.db
    .query("memberships")
    .withIndex("by_user", (q) => q.eq("userId", user._id))
    .collect();
  const accounts: Doc<"organizations">[] = [];
  for (const membership of memberships) {
    if (membership.status !== "active") continue;
    if (!(await isActiveMember(ctx, membership.orgId, user._id))) continue;
    const account = await ctx.db.get(membership.orgId);
    if (account) accounts.push(account);
  }
  return accounts;
}
