import { ConvexError, v } from "convex/values";
import { mutation, query } from "../_generated/server";
import type { Doc, Id } from "../_generated/dataModel";
import { requireServerSecret } from "../lib/serverSecret";
import { ownedMateOf, sendTargetFor } from "./index";
import { activeAccountsOf, userForClerkId } from "../lib/clerkCaller";
import { decideAs, pendingRequestsFor } from "./approvals";
import { isLocked } from "./locked";
import { matchApp, managedApps, overviewsOf, statusOf } from "../microApps/forMates";
import { microAppsEnabled } from "../microApps/flag";

// What Casuro's MCP server (src/app/mcp, docs/mcp-server.md) may do, and
// nothing more. The Next route verifies the caller's OAuth token with Clerk
// and passes the Clerk user id it got back, with the server secret; these
// functions then apply the app's own rules for that person: active
// membership per account, ownership per mate, credits before a send, and
// approvals' own checks. The token itself never reaches Convex, so it opens
// these seven tools and not the rest of the app.

/** How much of a mate's instructions `list_mates` shows: its first line, for what the mate is for. */
const ABOUT_MAX = 160;

function about(instructions: string): string {
  const line = instructions.split("\n").map((l) => l.trim()).find(Boolean) ?? "";
  return line.length > ABOUT_MAX ? `${line.slice(0, ABOUT_MAX - 1).trimEnd()}…` : line;
}

/** Every mate this person owns, in every account they belong to, most recently talked to first. */
export const matesForMcp = query({
  args: { secret: v.string(), clerkUserId: v.string() },
  handler: async (ctx, { secret, clerkUserId }) => {
    requireServerSecret(secret);
    const user = await userForClerkId(ctx, clerkUserId);
    const accounts = await activeAccountsOf(ctx, user);
    const owned: { mate: Doc<"mates">; account: Doc<"organizations"> }[] = [];
    for (const account of accounts) {
      const mates = await ctx.db
        .query("mates")
        .withIndex("by_org_owner", (q) => q.eq("organizationId", account._id).eq("ownerId", user._id))
        .collect();
      for (const mate of mates) if (!isLocked(mate)) owned.push({ mate, account });
    }
    // As the sidebar orders them (mates.list): never-used mates after, newest first.
    const sortAt = ({ mate }: { mate: Doc<"mates"> }) => mate.lastMessageAt ?? mate._creationTime;
    return owned
      .sort((a, b) => sortAt(b) - sortAt(a))
      .map(({ mate, account }) => ({
        mateId: mate._id,
        name: mate.name,
        accountId: account._id,
        accountName: account.name,
        about: about(mate.instructions),
        lastMessageAt: mate.lastMessageAt ?? null,
      }));
  },
});

/** A send to one of this person's mates: its conversation and seed, or why it may not go ahead. */
export const sendTargetForMcp = query({
  args: { secret: v.string(), clerkUserId: v.string(), mateId: v.id("mates") },
  handler: async (ctx, { secret, clerkUserId, mateId }) => {
    requireServerSecret(secret);
    const user = await userForClerkId(ctx, clerkUserId);
    const mate = await ownedMateOf(ctx, mateId, user);
    return mate ? await sendTargetFor(ctx, mate) : null;
  },
});

/** What this person's mates wait on them to approve, across their accounts, newest first. */
export const pendingApprovalsForMcp = query({
  args: { secret: v.string(), clerkUserId: v.string() },
  handler: async (ctx, { secret, clerkUserId }) => {
    requireServerSecret(secret);
    const user = await userForClerkId(ctx, clerkUserId);
    const accounts = await activeAccountsOf(ctx, user);
    const pending = [];
    for (const account of accounts) {
      for (const request of await pendingRequestsFor(ctx, user, account._id)) {
        pending.push({ ...request, accountName: account.name });
      }
    }
    return pending.sort((a, b) => b.createdAt - a.createdAt);
  },
});

/** This person answers one of their requests, with the panel's own checks and effects. */
export const decideForMcp = mutation({
  args: {
    secret: v.string(),
    clerkUserId: v.string(),
    approvalId: v.string(),
    decision: v.union(v.literal("approved"), v.literal("denied")),
  },
  handler: async (ctx, { secret, clerkUserId, approvalId, decision }) => {
    requireServerSecret(secret);
    const user = await userForClerkId(ctx, clerkUserId);
    // The id comes from a model, so a malformed one is "not found", not a validator error.
    const id: Id<"mateApprovalRequests"> | null = ctx.db.normalizeId("mateApprovalRequests", approvalId);
    if (!id) throw new ConvexError("Request not found");
    await decideAs(ctx, user, id, decision);
  },
});

/** Every app this person manages, in every account of theirs that has Apps. */
export const appsForMcp = query({
  args: { secret: v.string(), clerkUserId: v.string() },
  handler: async (ctx, { secret, clerkUserId }) => {
    requireServerSecret(secret);
    const user = await userForClerkId(ctx, clerkUserId);
    const found = [];
    for (const account of await activeAccountsOf(ctx, user)) {
      if (!microAppsEnabled(account._id)) continue;
      for (const app of await overviewsOf(ctx, user, account._id)) found.push({ ...app, accountName: account.name });
    }
    return found;
  },
});

/** One of them, named in words or by id, with what it is missing and its latest changes. */
export const appStatusForMcp = query({
  args: { secret: v.string(), clerkUserId: v.string(), app: v.string() },
  handler: async (ctx, { secret, clerkUserId, app }) => {
    requireServerSecret(secret);
    const user = await userForClerkId(ctx, clerkUserId);
    const mine = [];
    for (const account of await activeAccountsOf(ctx, user)) {
      if (microAppsEnabled(account._id)) mine.push(...(await managedApps(ctx, user, account._id)));
    }
    return await statusOf(ctx, user, matchApp(mine, app));
  },
});
