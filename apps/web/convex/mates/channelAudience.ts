import type { MutationCtx, QueryCtx } from "../_generated/server";
import type { Doc, Id } from "../_generated/dataModel";
import type { Audience } from "../lib/mateChannels";
import { audienceFor, type AudienceMember } from "../lib/matePolicy";

// Who a mate is talking to in a channel, from the members as they are now:
// the data tools and the approval wakes ask on
// every share, never trusting an audience someone passed in.

type Ctx = QueryCtx | MutationCtx;

// As the room service bounds its member reads (mates/channels.ts).
const MEMBERS_READ_MAX = 500;

/** A principal's member row in a channel, or null when they are not in it. */
export async function channelMember(
  ctx: Ctx,
  channelId: Id<"mateChannels">,
  principalId: string,
): Promise<Doc<"mateChannelMembers"> | null> {
  return await ctx.db
    .query("mateChannelMembers")
    .withIndex("by_channel_principal", (q) => q.eq("channelId", channelId).eq("principalId", principalId))
    .first();
}

/**
 * audienceFor over the channel's members now. A member whose user or mate
 * cannot be read is no one the owner vouched for: it makes the audience
 * `org_member`.
 */
export async function channelAudience(ctx: Ctx, channelId: Id<"mateChannels">, ownerId: Id<"users">): Promise<Audience> {
  const rows = await ctx.db
    .query("mateChannelMembers")
    .withIndex("by_channel", (q) => q.eq("channelId", channelId))
    .take(MEMBERS_READ_MAX);
  const members: AudienceMember[] = [];
  for (const row of rows) {
    if (row.kind === "user") {
      if (!row.userId) return "org_member";
      members.push({ kind: "user", userId: row.userId });
    } else {
      const mate = row.mateId ? await ctx.db.get(row.mateId) : null;
      if (!mate) return "org_member";
      members.push({ kind: "agent", ownerId: mate.ownerId });
    }
  }
  return audienceFor(members, ownerId);
}
