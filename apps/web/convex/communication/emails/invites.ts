import {
  query,
  mutation,
  action,
  internalMutation,
  internalQuery,
  type MutationCtx,
  type QueryCtx,
} from "../../_generated/server";
import { ConvexError, v } from "convex/values";
import type { Doc, Id } from "../../_generated/dataModel";
import { api, internal } from "../../_generated/api";
import { requireOrganizationAdmin } from "../../lib/auth";
import { onOwnServer } from "../../editionData";
import { closeInvitesTo } from "../../core/users/openInvites";
import { isSuspended, SIGNUP_REFUSED } from "../../lib/accountHold";
import { grantSignupCredits } from "../../billing/credits";
import { ensureDefaultMate } from "../../mates/index";
import { scheduleSignupEvent } from "../../notifications/loops";
import { organizationProperties, scheduleProductEvent } from "../../analytics/events";

const INVITE_TTL_MS = 1000 * 60 * 60 * 24 * 7;

const inviteRole = v.union(
  v.literal("admin"),
  v.literal("recruiter"),
  v.literal("hiring_manager"),
  v.literal("interviewer"),
  v.literal("member"),
  v.literal("viewer")
);
type InviteRole = Doc<"memberships">["role"];
const INVITE_ROLES: ReadonlyArray<InviteRole> = [
  "admin",
  "recruiter",
  "hiring_manager",
  "interviewer",
  "member",
  "viewer",
];

/** The membership role an invite grants; older rows may hold anything. */
function membershipRole(role: string): InviteRole {
  return (INVITE_ROLES as ReadonlyArray<string>).includes(role)
    ? (role as InviteRole)
    : "member";
}

/** An own server has invitations of its own (team/people.ts): links an admin passes on, with no email sent. */
async function requireInvitesHere(ctx: Pick<MutationCtx, "db">) {
  if (await onOwnServer(ctx)) throw new ConvexError("Invite people in the server's settings, under Members.");
}

/** Whoever has it can open the invitation, so it is never logged. */
const generateToken = () => [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, "0")).join("");

/** What the Members page sees of an invite: never the token. */
function publicInvite(inv: Doc<"invites">, now: number) {
  return {
    _id: inv._id,
    email: inv.email,
    role: inv.role,
    membershipId: inv.membershipId,
    expiresAt: inv.expiresAt,
    expired: inv.expiresAt < now,
    emailStatus: inv.emailStatus,
    emailError: inv.emailError,
    emailSentAt: inv.emailSentAt,
  };
}

/** A link is only handed out for an invite that can still be accepted. */
async function requireOpenInvite(
  ctx: Pick<MutationCtx, "auth" | "db">,
  inviteId: Id<"invites">
) {
  const inv = await ctx.db.get(inviteId);
  if (!inv) throw new ConvexError("Invitation not found");
  await requireOrganizationAdmin(ctx, inv.orgId);
  await requireInvitesHere(ctx);
  if (inv.status !== "open") {
    throw new ConvexError("This invitation is no longer open");
  }
  return inv;
}

/** An expired invite gets a fresh token and expiry; a live one keeps its link. */
async function renewIfExpired(ctx: MutationCtx, inv: Doc<"invites">, now: number) {
  if (inv.expiresAt >= now) return inv.token;
  const token = generateToken();
  await ctx.db.patch(inv._id, {
    token,
    expiresAt: now + INVITE_TTL_MS,
    updatedAt: now,
  });
  return token;
}

async function scheduleEmail(ctx: MutationCtx, inviteId: Id<"invites">, now: number) {
  await ctx.db.patch(inviteId, {
    emailStatus: "pending",
    emailError: undefined,
    updatedAt: now,
  });
  await ctx.scheduler.runAfter(
    0,
    internal.communication.emails.index.sendOrgInviteEmail,
    { inviteId }
  );
}

/**
 * Invite someone to an organization. The invitation email is sent from here,
 * so the token never leaves the server and only an admin can trigger a send.
 * Inviting an address that already has an open invite reuses that invite
 * (updating the role) rather than piling up links.
 */
export const create = mutation({
  args: {
    orgId: v.id("organizations"),
    email: v.string(),
    role: inviteRole,
    invitedByUserId: v.id("users"),
  },
  handler: async (ctx, { orgId, email, role, invitedByUserId }) => {
    const { user, membership: mine } = await requireOrganizationAdmin(ctx, orgId);
    await requireInvitesHere(ctx);
    if (user._id !== invitedByUserId) throw new ConvexError("Only organization admins can invite members");
    const now = Date.now();
    const normalizedEmail = email.trim().toLowerCase();

    // Ensure we have a user record for this email (invited users may not exist yet).
    let invitedUser = await ctx.db
      .query("users")
      .withIndex("by_email", (q) => q.eq("email", normalizedEmail))
      .first();

    if (!invitedUser) {
      const userId = await ctx.db.insert("users", {
        email: normalizedEmail,
        syncedAt: now,
      });
      invitedUser = (await ctx.db.get(userId))!;
    } else {
      await ctx.db.patch(invitedUser._id, {
        email: normalizedEmail,
        syncedAt: now,
      });
    }

    const existingMembership = await ctx.db
      .query("memberships")
      .withIndex("by_org_user", (q) =>
        q.eq("orgId", orgId).eq("userId", invitedUser!._id)
      )
      .unique();

    if (existingMembership && existingMembership.status === "active") {
      throw new ConvexError(
        "User is already an active member of this organization"
      );
    }

    // An invitation gives another role; an owner who is switched off keeps theirs.
    if (existingMembership?.role === "owner" && mine.role !== "owner") {
      throw new ConvexError("Only an owner can do this.");
    }

    let membershipId: Id<"memberships">;
    if (!existingMembership) {
      membershipId = await ctx.db.insert("memberships", {
        orgId,
        userId: invitedUser!._id,
        role,
        status: "invited",
        createdAt: now,
        invitedByUserId,
      });
      await ctx.scheduler.runAfter(
        0,
        internal.notifications.slack.sendMembershipAlert,
        { membershipId }
      );
    } else {
      membershipId = existingMembership._id;
      await ctx.db.patch(existingMembership._id, {
        role,
        status: "invited",
        invitedByUserId,
        updatedAt: now,
      });
    }

    const openInvites = await ctx.db
      .query("invites")
      .withIndex("by_org", (q) => q.eq("orgId", orgId))
      .collect();
    const existingInvite = openInvites.find(
      (inv) => inv.status === "open" && inv.email === normalizedEmail
    );

    let inviteId: Id<"invites">;
    if (existingInvite) {
      inviteId = existingInvite._id;
      await ctx.db.patch(inviteId, {
        role,
        invitedByUserId,
        invitedUserId: invitedUser!._id,
        membershipId,
        updatedAt: now,
      });
      await renewIfExpired(ctx, existingInvite, now);
    } else {
      inviteId = await ctx.db.insert("invites", {
        orgId,
        email: normalizedEmail,
        role,
        token: generateToken(),
        status: "open",
        expiresAt: now + INVITE_TTL_MS,
        invitedByUserId,
        invitedUserId: invitedUser!._id,
        membershipId,
        createdAt: now,
        updatedAt: now,
      });
    }
    await scheduleEmail(ctx, inviteId, now);
    // The admin who invited is the person; the invitee is not a member yet.
    await scheduleProductEvent(ctx, {
      userId: invitedByUserId,
      accountId: orgId,
      event: "teammate_invited",
      properties: { role, reinvite: Boolean(existingInvite) },
    });
    return { inviteId, membershipId, userId: invitedUser!._id } as const;
  },
});

/** Open invites for an organization, for admins, without their tokens. */
export const pendingForOrg = query({
  args: { orgId: v.id("organizations") },
  handler: async (ctx, { orgId }) => {
    await requireOrganizationAdmin(ctx, orgId);
    const invites = await ctx.db
      .query("invites")
      .withIndex("by_org", (q) => q.eq("orgId", orgId))
      .collect();
    const now = Date.now();
    return invites
      .filter((inv) => inv.status === "open")
      .map((inv) => publicInvite(inv, now));
  },
});

/**
 * Hand an admin the join link for one invite, so they can pass it on when
 * the email did not land. An expired invite is renewed first. A mutation,
 * not a query, so the token is fetched once on request rather than kept in a
 * live subscription.
 */
export const issueLink = mutation({
  args: { inviteId: v.id("invites") },
  handler: async (ctx, { inviteId }) => {
    const inv = await requireOpenInvite(ctx, inviteId);
    const token = await renewIfExpired(ctx, inv, Date.now());
    return { token, email: inv.email };
  },
});

/** Send the invitation email again, renewing the invite if it has expired. */
export const resend = mutation({
  args: { inviteId: v.id("invites") },
  handler: async (ctx, { inviteId }) => {
    const inv = await requireOpenInvite(ctx, inviteId);
    const now = Date.now();
    await renewIfExpired(ctx, inv, now);
    await scheduleEmail(ctx, inviteId, now);
  },
});

/** Everything the invitation email needs, read for the send action. */
export const loadForEmail = internalQuery({
  args: { inviteId: v.id("invites") },
  handler: async (ctx, { inviteId }) => {
    const inv = await ctx.db.get(inviteId);
    if (!inv || inv.status !== "open") return null;
    const org = await ctx.db.get(inv.orgId);
    const inviter = await ctx.db.get(inv.invitedByUserId);
    const inviterName = inviter
      ? `${inviter.firstName ?? ""} ${inviter.lastName ?? ""}`.trim() || undefined
      : undefined;
    return {
      email: inv.email,
      role: inv.role,
      token: inv.token,
      orgName: org?.name || "your organization",
      inviterName,
    };
  },
});

export const recordEmail = internalMutation({
  args: {
    inviteId: v.id("invites"),
    status: v.union(v.literal("sent"), v.literal("failed")),
    error: v.optional(v.string()),
  },
  handler: async (ctx, { inviteId, status, error }) => {
    const now = Date.now();
    await ctx.db.patch(inviteId, {
      emailStatus: status,
      emailError: status === "failed" ? error : undefined,
      emailSentAt: status === "sent" ? now : undefined,
      updatedAt: now,
    });
  },
});

/**
 * The signed-in person must be the user the invite is accepted for. An
 * invitee who has never signed in before has only the email-only users row
 * that invites.create made, so when the Clerk subject matches no row yet,
 * the row with the identity's email is linked to it here (the Clerk
 * user.created webhook does the same, but may land after this call).
 */
async function requireAcceptingUser(ctx: Pick<MutationCtx, "auth" | "db">, acceptUserId: Id<"users">) {
  const identity = await ctx.auth.getUserIdentity();
  if (!identity) throw new ConvexError("You must be signed in.");
  const byClerk = await ctx.db
    .query("users")
    .withIndex("by_clerk_id", (q) => q.eq("clerkId", identity.subject))
    .first();
  if (byClerk) {
    if (byClerk._id !== acceptUserId) {
      throw new ConvexError("Invite must be accepted by the authenticated user");
    }
    return byClerk;
  }
  const row = await ctx.db.get(acceptUserId);
  const email = identity.email?.toLowerCase();
  if (!row || row.clerkId || !email || row.email.toLowerCase() !== email) {
    throw new ConvexError("Invite must be accepted by the authenticated user");
  }
  await ctx.db.patch(acceptUserId, { clerkId: identity.subject, syncedAt: Date.now() });
  return { ...row, clerkId: identity.subject };
}

// Internal: acceptWithAuth is the way in, and it checks the invite's email
// first. This checks it again, so an invite link joins only the person it
// was sent to.
export const accept = internalMutation({
  args: { token: v.string(), acceptUserId: v.id("users") },
  handler: async (ctx, { token, acceptUserId }) => {
    await requireInvitesHere(ctx);
    const inv = await ctx.db
      .query("invites")
      .withIndex("by_token", (q) => q.eq("token", token))
      .unique();

    if (!inv || inv.status !== "open" || inv.expiresAt < Date.now()) {
      throw new Error("Invalid invite");
    }
    await requireAcceptingUser(ctx, acceptUserId);
    // An account that is shut out joins nothing.
    if (isSuspended(await ctx.db.get(acceptUserId))) throw new ConvexError(SIGNUP_REFUSED);
    const identity = await ctx.auth.getUserIdentity();
    const invitedEmail = inv.email.trim().toLowerCase();
    if (!identity?.email || identity.email.toLowerCase() !== invitedEmail) {
      throw new ConvexError("Invite email does not match authenticated user");
    }

    const membership = (await ctx.db.get(inv.membershipId)) ??
      (await seatOf(ctx, inv.orgId, inv.invitedUserId)) ??
      (await seatOf(ctx, inv.orgId, acceptUserId));
    // Every invitation comes with a seat. Without it, or with one that was
    // switched off, somebody took it back.
    if (!membership || membership.status === "disabled") throw new Error("Invalid invite");
    await takeSeat(ctx, membership, acceptUserId, inv);
    return inv.orgId;
  },
});

const seatOf = async (ctx: Pick<QueryCtx, "db">, orgId: Id<"organizations">, userId: Id<"users">) =>
  await ctx.db.query("memberships").withIndex("by_org_user", (q) => q.eq("orgId", orgId).eq("userId", userId)).unique();

/** The person takes the seat that was kept for them, with what joining brings, and the invitation to it is over. */
async function takeSeat(ctx: MutationCtx, seat: Doc<"memberships">, userId: Id<"users">, invite: Doc<"invites"> | null) {
  const now = Date.now();
  // Somebody who is here already keeps the role they have now.
  if (seat.status !== "active") {
    const role = invite ? membershipRole(invite.role) : seat.role;
    await ctx.db.patch(seat._id, {
      userId,
      role,
      status: "active",
      ...(invite ? { invitedByUserId: invite.invitedByUserId } : {}),
      updatedAt: now,
    });
    const organization = await ctx.db.get(seat.orgId);
    await ctx.db.patch(seat.orgId, { memberCount: (organization?.memberCount ?? 0) + 1, syncedAt: now });
    // Billing hears of every seat taken (billing/actions.ts).
    await ctx.scheduler.runAfter(0, internal.billing.actions.syncSeatQuantity, { organizationId: seat.orgId });
    await scheduleSignupEvent(ctx, seat._id, "user_registered");
    await scheduleProductEvent(ctx, {
      userId,
      accountId: seat.orgId,
      event: "account_created",
      properties: { signup_event: "user_registered", role, ...organizationProperties(organization) },
    });
  }
  // The person's one-time credits (if this is their first organization) and
  // their Executive Assistant here. Both are idempotent.
  await grantSignupCredits(ctx, seat.orgId, userId);
  await ensureDefaultMate(ctx, seat.orgId, userId);
  if (invite) {
    await ctx.db.patch(invite._id, { status: "accepted", acceptedUserId: userId, invitedUserId: userId, membershipId: seat._id, updatedAt: now });
  }
  await closeInvitesTo(ctx, seat.orgId, userId, "accepted");
}

/**
 * The seats kept for the signed-in person that they may take now: invited to
 * the address they signed in with, which Clerk verified, by an invitation
 * that is still open; or made by an integration there no longer is, with no
 * invitation to it.
 */
async function waitingSeats(ctx: Pick<QueryCtx, "auth" | "db">) {
  const identity = await ctx.auth.getUserIdentity();
  const email = identity?.emailVerified === true ? identity.email?.toLowerCase() : undefined;
  if (!identity || !email || (await onOwnServer(ctx))) return [];
  const user = await ctx.db.query("users").withIndex("by_clerk_id", (q) => q.eq("clerkId", identity.subject)).first();
  if (!user || user.email.toLowerCase() !== email || isSuspended(user)) return [];
  const invites = await ctx.db.query("invites").withIndex("by_user", (q) => q.eq("invitedUserId", user._id)).collect();
  const waiting = [];
  for (const seat of await ctx.db.query("memberships").withIndex("by_user", (q) => q.eq("userId", user._id)).collect()) {
    const invite = invites.find((i) => i.orgId === seat.orgId && i.status === "open" && i.expiresAt >= Date.now() && i.email.toLowerCase() === email) ?? null;
    if (seat.status === "external" || (seat.status === "invited" && invite)) waiting.push({ seat, invite, user });
  }
  return waiting;
}

/** For whoever signs in without having opened their invitation: the organizations that wait for their yes. */
export const mine = query({
  args: {},
  returns: v.array(v.object({ orgId: v.id("organizations"), organization: v.string() })),
  handler: async (ctx) => {
    const list = [];
    for (const { seat } of await waitingSeats(ctx)) {
      const organization = await ctx.db.get(seat.orgId);
      if (organization) list.push({ orgId: organization._id, organization: organization.name });
    }
    return list;
  },
});

/** Their yes, said in the app instead of by the link. */
export const join = mutation({
  args: { orgId: v.id("organizations") },
  returns: v.null(),
  handler: async (ctx, { orgId }) => {
    const waiting = (await waitingSeats(ctx)).find(({ seat }) => seat.orgId === orgId);
    if (!waiting) throw new ConvexError("This invitation is no longer open");
    await takeSeat(ctx, waiting.seat, waiting.user._id, waiting.invite);
    return null;
  },
});

export const getByToken = query({
  args: { token: v.string() },
  handler: async (ctx, { token }) => {
    return ctx.db
      .query("invites")
      .withIndex("by_token", (q) => q.eq("token", token))
      .unique();
  },
});

// Secure server-side acceptance using authenticated Clerk identity
export const acceptWithAuth = action({
  args: { token: v.string() },
  handler: async (ctx, { token }): Promise<Id<"organizations">> => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity?.email) {
      throw new ConvexError("Unauthorized: no authenticated identity");
    }

    const normalizedEmail = identity.email.toLowerCase();

    // The signed-in person's own row, found or made from their session as
    // at sign-in (a row made before they signed in is theirs only by a
    // verified email).
    const userId: Id<"users"> = await ctx.runMutation(
      internal.core.users.main.syncSignedInUser,
      {}
    );

    // Validate invite to ensure email matches current user
    const invite = (await ctx.runQuery(
      api.communication.emails.invites.getByToken,
      { token }
    )) as {
      _id: Id<"invites">;
      email?: string;
      status?: string;
      expiresAt?: number;
      orgId: Id<"organizations">;
    } | null;
    if (!invite) {
      throw new ConvexError("Invalid or expired invite");
    }
    const invitedEmail = String(invite.email || "").toLowerCase();
    if (invitedEmail && invitedEmail !== normalizedEmail) {
      throw new ConvexError("Invite email does not match authenticated user");
    }

    // If already accepted and not expired, be idempotent
    if (invite.status === "accepted") {
      return invite.orgId;
    }
    if (invite.expiresAt && invite.expiresAt < Date.now()) {
      throw new ConvexError("Invite expired");
    }

    const orgId = (await ctx.runMutation(
      internal.communication.emails.invites.accept,
      {
        token,
        acceptUserId: userId as Id<"users">,
      }
    )) as Id<"organizations">;

    return orgId;
  },
});
