import type { Doc, Id } from "../../_generated/dataModel";
import type { MutationCtx } from "../../_generated/server";

// An invitation is good for one thing: taking the seat it was sent for. It
// ends when that seat is taken, switched off or taken away, and when the
// admin who sent it is no longer one. A link left open would let somebody
// back in, with the role they were first given.

async function openInvites(ctx: MutationCtx, orgId: Id<"organizations">): Promise<Doc<"invites">[]> {
  const all = await ctx.db.query("invites").withIndex("by_org", (q) => q.eq("orgId", orgId)).collect();
  return all.filter((invite) => invite.status === "open");
}

/** The open invitations of one person to one organization: by their row, or by their address. */
export async function openInvitesTo(ctx: MutationCtx, orgId: Id<"organizations">, userId: Id<"users">): Promise<Doc<"invites">[]> {
  const email = (await ctx.db.get(userId))?.email.toLowerCase();
  return (await openInvites(ctx, orgId)).filter((invite) => invite.invitedUserId === userId || invite.email.toLowerCase() === email);
}

/** "accepted" when the seat was taken, "closed" when it no longer can be. */
export async function closeInvitesTo(ctx: MutationCtx, orgId: Id<"organizations">, userId: Id<"users">, status: "accepted" | "closed"): Promise<void> {
  for (const invite of await openInvitesTo(ctx, orgId, userId)) {
    await ctx.db.patch(invite._id, { status, updatedAt: Date.now() });
  }
}

/** Takes back what somebody invited who is no longer an admin, with the seats nobody has taken yet. */
export async function withdrawInvitesBy(ctx: MutationCtx, orgId: Id<"organizations">, userId: Id<"users">): Promise<void> {
  for (const invite of await openInvites(ctx, orgId)) {
    if (invite.invitedByUserId !== userId) continue;
    await ctx.db.patch(invite._id, { status: "closed", updatedAt: Date.now() });
    const seat = await ctx.db.get(invite.membershipId);
    if (seat?.status === "invited") await ctx.db.delete(seat._id);
  }
}
