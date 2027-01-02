import { ConvexError, v } from "convex/values";
import { internalMutation, internalQuery, mutation, query, type QueryCtx } from "../_generated/server";
import type { Doc, Id } from "../_generated/dataModel";
import { internal } from "../_generated/api";
import { requireBillingAdmin } from "../lib/auth";
import { needsApproval } from "./phone";
import { ownedMate } from "./index";
import { phoneBill, phoneChargeNote, phonePaidUntil, phonePayer } from "../billing/phonePrice";
import { isAreaCode, normalizeUsNumber } from "../lib/matePhone";
import { requireAllowed } from "./locked";

// Asking an admin for a mate's phone number.
// An organization either lets members buy on their own
// (phoneNumberApproval "auto", the default) or has them ask ("admin"). A
// request holds the number picked and nothing else: no number is held at
// the carrier and nothing is charged until an admin approves, which runs the
// same purchase the member would have (phoneActions.ts approve).

export const nameOf = (user: Doc<"users"> | null): string =>
  [user?.firstName, user?.lastName].filter(Boolean).join(" ").trim() || user?.email || "A member";

async function signedInUser(ctx: QueryCtx): Promise<Doc<"users"> | null> {
  const subject = (await ctx.auth.getUserIdentity())?.subject;
  if (!subject) return null;
  return await ctx.db.query("users").withIndex("by_clerk_id", (q) => q.eq("clerkId", subject)).first();
}

async function openRequestFor(ctx: QueryCtx, mateId: Id<"mates">): Promise<Doc<"matePhoneRequests"> | null> {
  const rows = await ctx.db.query("matePhoneRequests").withIndex("by_mate", (q) => q.eq("mateId", mateId)).collect();
  return rows.find((row) => row.status === "pending") ?? null;
}

// --- The member's side ---

/** The mate's open request, or the last one declined, for the phone tab. */
export const forMate = query({
  args: { mateId: v.id("mates") },
  handler: async (ctx, { mateId }) => {
    const owned = await ownedMate(ctx, mateId);
    if (!owned) return null;
    // In creation order, so of two decided at the same moment the later wins.
    const rows = await ctx.db.query("matePhoneRequests").withIndex("by_mate", (q) => q.eq("mateId", mateId)).collect();
    const latest =
      rows.find((row) => row.status === "pending") ??
      rows.reduce<Doc<"matePhoneRequests"> | null>(
        (last, row) => (!last || (row.decidedAt ?? row.requestedAt) >= (last.decidedAt ?? last.requestedAt) ? row : last),
        null,
      );
    if (!latest || (latest.status !== "pending" && latest.status !== "declined")) return null;
    return {
      id: latest._id,
      status: latest.status,
      phoneNumber: latest.phoneNumber,
      requestedAt: latest.requestedAt,
      declineReason: latest.declineReason ?? null,
    };
  },
});

/** Take back a request still waiting. */
export const cancel = mutation({
  args: { requestId: v.id("matePhoneRequests") },
  handler: async (ctx, { requestId }) => {
    const request = await ctx.db.get(requestId);
    if (!request) throw new ConvexError("Request not found");
    const owned = await ownedMate(ctx, request.mateId);
    if (!owned || owned.user._id !== request.requesterId) throw new ConvexError("Not authorized");
    if (request.status !== "pending") return;
    await ctx.db.patch(requestId, { status: "cancelled", decidedAt: Date.now() });
  },
});

/**
 * Who is asking and whether it is a request at all, as the signed-in owner
 * of the mate (phoneActions.ts request).
 */
export const requestContext = internalQuery({
  args: { mateId: v.id("mates") },
  handler: async (ctx, { mateId }) => {
    const owned = await ownedMate(ctx, mateId);
    if (!owned) return null;
    requireAllowed(owned.mate);
    const org = await ctx.db.get(owned.mate.organizationId);
    if (!org) return null;
    return {
      organizationId: org._id,
      requesterId: owned.user._id,
      needsApproval: await needsApproval(ctx, org, owned.user._id),
      pending: Boolean(await openRequestFor(ctx, mateId)),
    };
  },
});

export const insertRequest = internalMutation({
  args: {
    organizationId: v.id("organizations"),
    mateId: v.id("mates"),
    requesterId: v.id("users"),
    phoneNumber: v.string(),
    areaCode: v.string(),
    /** When the member agreed to the price, before asking. */
    agreedAt: v.number(),
  },
  handler: async (ctx, args) => {
    const number = normalizeUsNumber(args.phoneNumber);
    if (!number || !isAreaCode(args.areaCode)) throw new ConvexError("Pick one of the numbers offered");
    // Serialised, so of two clicks only one request is written.
    if (await openRequestFor(ctx, args.mateId)) throw new ConvexError("A request for this mate is already waiting");
    const id = await ctx.db.insert("matePhoneRequests", { ...args, phoneNumber: number, status: "pending", requestedAt: Date.now() });
    await ctx.scheduler.runAfter(0, internal.mates.phoneActions.notifyRequest, { requestId: id, kind: "requested" });
    return id;
  },
});

// --- The admin's side ---

/** The billing page's Phone numbers section: the setting, what waits, what is live. */
export const orgOverview = query({
  args: { organizationId: v.id("organizations") },
  handler: async (ctx, { organizationId }) => {
    let org: Doc<"organizations">;
    try {
      org = await requireBillingAdmin(ctx, organizationId);
    } catch {
      return null;
    }
    const pending = await ctx.db
      .query("matePhoneRequests")
      .withIndex("by_org_status", (q) => q.eq("organizationId", organizationId).eq("status", "pending"))
      .collect();
    const lines = (
      await ctx.db
        .query("matePhoneNumbers")
        .withIndex("by_owner", (q) => q.eq("organizationId", organizationId))
        .collect()
    ).filter((line) => line.status === "active" || line.status === "releasing");
    const mateName = async (id: Id<"mates">) => (await ctx.db.get(id))?.name ?? "A deleted mate";
    return {
      approval: org.phoneNumberApproval ?? "auto",
      pending: await Promise.all(
        pending
          .sort((a, b) => a.requestedAt - b.requestedAt)
          .map(async (request) => ({
            id: request._id,
            mateName: await mateName(request.mateId),
            requesterName: nameOf(await ctx.db.get(request.requesterId)),
            phoneNumber: request.phoneNumber,
            requestedAt: request.requestedAt,
          })),
      ),
      lines: await Promise.all(
        lines.map(async (line) => ({
          id: line._id,
          mateName: await mateName(line.mateId),
          ownerName: nameOf(await ctx.db.get(line.ownerId)),
          phoneNumber: line.phoneNumber,
          status: line.status,
          releaseAt: line.releaseAt ?? null,
          billed: phoneBill(line) !== null,
        })),
      ),
    };
  },
});

/** Decline a request, with a reason the member sees. Nothing was charged. */
export const decline = mutation({
  args: { requestId: v.id("matePhoneRequests"), reason: v.optional(v.string()) },
  handler: async (ctx, { requestId, reason }) => {
    const request = await ctx.db.get(requestId);
    if (!request) throw new ConvexError("Request not found");
    await requireBillingAdmin(ctx, request.organizationId);
    if (request.status !== "pending") throw new ConvexError("This request was already decided");
    const admin = await signedInUser(ctx);
    await ctx.db.patch(requestId, {
      status: "declined",
      decidedAt: Date.now(),
      ...(admin ? { decidedBy: admin._id } : {}),
      ...(reason?.trim() ? { declineReason: reason.trim().slice(0, 300) } : {}),
    });
    await ctx.scheduler.runAfter(0, internal.mates.phoneActions.notifyRequest, { requestId, kind: "declined" });
  },
});

/** The billing admin and the request, for approve (an action). */
export const approveContext = internalQuery({
  args: { requestId: v.id("matePhoneRequests") },
  handler: async (ctx, { requestId }) => {
    const request = await ctx.db.get(requestId);
    if (!request) return null;
    await requireBillingAdmin(ctx, request.organizationId);
    const admin = await signedInUser(ctx);
    return { request, adminId: admin?._id ?? null };
  },
});

export const markApproved = internalMutation({
  args: { requestId: v.id("matePhoneRequests"), adminId: v.optional(v.id("users")), boughtNumber: v.string() },
  handler: async (ctx, { requestId, adminId, boughtNumber }) => {
    const request = await ctx.db.get(requestId);
    if (!request || request.status !== "pending") return;
    await ctx.db.patch(requestId, {
      status: "approved",
      decidedAt: Date.now(),
      ...(adminId ? { decidedBy: adminId } : {}),
      ...(boughtNumber !== request.phoneNumber ? { boughtNumber } : {}),
    });
    // The member hears of it from the purchase's own notice (phoneActions.ts notifyPurchase).
  },
});

/** The billing admin of an organization, for the actions that need one. */
export const adminContext = internalQuery({
  args: { organizationId: v.id("organizations") },
  handler: async (ctx, { organizationId }) => {
    const org = await requireBillingAdmin(ctx, organizationId);
    return {
      payer: phonePayer(org),
      paidUntil: phonePaidUntil(org),
    };
  },
});

export const setApproval = internalMutation({
  args: { organizationId: v.id("organizations"), mode: v.union(v.literal("auto"), v.literal("admin")) },
  handler: async (ctx, { organizationId, mode }) => {
    await ctx.db.patch(organizationId, { phoneNumberApproval: mode });
  },
});

/** A line in an organization, for an admin switching it off. */
export const lineForAdmin = internalQuery({
  args: { numberId: v.id("matePhoneNumbers") },
  handler: async (ctx, { numberId }) => {
    const line = await ctx.db.get(numberId);
    if (!line) return null;
    await requireBillingAdmin(ctx, line.organizationId);
    return line;
  },
});

/** Who manages billing for an organization, by email: its owners and admins. */
export async function billingAdminEmails(ctx: QueryCtx, organizationId: Id<"organizations">): Promise<string[]> {
  const memberships = await ctx.db
    .query("memberships")
    .withIndex("by_org", (q) => q.eq("orgId", organizationId))
    .collect();
  const admins = await Promise.all(
    memberships.filter((m) => m.status === "active" && (m.role === "admin" || m.role === "owner")).map((m) => ctx.db.get(m.userId)),
  );
  return [...new Set(admins.flatMap((admin) => (admin?.email ? [admin.email] : [])))];
}

/**
 * What the two emails after a purchase need: the buyer's, with the number
 * and what to do next, and the billing admins', with what was charged
 * (phoneActions.ts notifyPurchase).
 */
export const purchaseNoticeContext = internalQuery({
  args: { numberId: v.id("matePhoneNumbers") },
  handler: async (ctx, { numberId }) => {
    const line = await ctx.db.get(numberId);
    if (!line || line.status !== "active") return null;
    const owner = await ctx.db.get(line.ownerId);
    const mate = await ctx.db.get(line.mateId);
    const approver = line.agreedBy && line.agreedBy !== line.ownerId ? await ctx.db.get(line.agreedBy) : null;
    const org = await ctx.db.get(line.organizationId);
    return {
      charge: phoneChargeNote(org, line),
      mateId: line.mateId,
      mateName: mate?.name ?? "Your mate",
      phoneNumber: line.phoneNumber,
      ownerName: nameOf(owner),
      ownerEmail: owner?.email ?? null,
      approverName: approver ? nameOf(approver) : null,
      adminEmails: await billingAdminEmails(ctx, line.organizationId),
    };
  },
});

/** Whom to tell that a number was switched off, whatever its status now. */
export const releaseNoticeContext = internalQuery({
  args: { numberId: v.id("matePhoneNumbers") },
  handler: async (ctx, { numberId }) => {
    const line = await ctx.db.get(numberId);
    if (!line) return null;
    const owner = await ctx.db.get(line.ownerId);
    const mate = await ctx.db.get(line.mateId);
    return { mateName: mate?.name ?? "Your mate", ownerEmail: owner?.email ?? null };
  },
});

/** Who to tell about a request: the requester, and the organization's admins. */
export const notifyContext = internalQuery({
  args: { requestId: v.id("matePhoneRequests") },
  handler: async (ctx, { requestId }) => {
    const request = await ctx.db.get(requestId);
    if (!request) return null;
    const requester = await ctx.db.get(request.requesterId);
    const mate = await ctx.db.get(request.mateId);
    return {
      request,
      mateName: mate?.name ?? "their mate",
      requesterName: nameOf(requester),
      requesterEmail: requester?.email ?? null,
      adminEmails: await billingAdminEmails(ctx, request.organizationId),
    };
  },
});
