// The rows of editionTables.ts, where shared code has to reach them. The
// community edition has none (EDITIONS.md).
import { ConvexError } from "convex/values";
import type { Id, TableNames } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { OWNER_ID } from "./lib/ownerToken";
import { endSessions, serverSettings } from "./lib/signInAccounts";

/** Tables of editionTables.ts keyed by an account, purged with it (core/users/deletion.ts). */
export const EDITION_ACCOUNT_TABLES: ReadonlyArray<{ table: TableNames; index: string }> = [];

/** A person's own rows in those tables, removed with their account. The first admin stays while others are here: the server is theirs. */
export async function deleteEditionRowsOf(ctx: MutationCtx, userId: Id<"users">): Promise<void> {
  const account = await ctx.db.query("signInAccounts").withIndex("by_user", (q) => q.eq("userId", userId)).unique();
  if (!account) return;
  if (account.subject === OWNER_ID) {
    if ((await ctx.db.query("signInAccounts").take(2)).length > 1) throw new ConvexError("Remove everybody else first.");
    const settings = await serverSettings(ctx);
    if (settings) await ctx.db.delete(settings._id);
  }
  await endSessions(ctx, account._id);
  for (const link of await ctx.db.query("signInLinks").withIndex("by_account", (q) => q.eq("accountId", account._id)).collect()) await ctx.db.delete(link._id);
  await ctx.db.delete(account._id);
}

/**
 * Whether this is an own server that somebody has started. It has the one
 * organization, and its people come, change and go in team/people.ts only:
 * the ways the hosted product has for that are closed. False in an edition
 * without a server of its own.
 */
export const onOwnServer = async (ctx: Pick<QueryCtx, "db">): Promise<boolean> => (await serverSettings(ctx)) !== null;
