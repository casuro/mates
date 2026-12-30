import { ConvexError, v } from "convex/values";
import {
  action,
  internalMutation,
  internalQuery,
  mutation,
  query,
  type MutationCtx,
  type QueryCtx,
} from "../../_generated/server";
import { internal } from "../../_generated/api";
import type { Doc, Id } from "../../_generated/dataModel";
import { authenticatedUser } from "../../lib/auth";
import { onOwnServer } from "../../editionData";

// Who a person is comes from their Clerk session (ctx.auth), never from an
// argument: a Clerk id, an email or a user id in a request decides nothing.
// Some functions still accept what the shipped iPhone app and older web
// pages send, so those clients keep working, and check or ignore it.

type DbCtx = Pick<QueryCtx, "auth" | "db">;

async function rowByClerkId(ctx: DbCtx, clerkId: string): Promise<Doc<"users"> | null> {
  return await ctx.db
    .query("users")
    .withIndex("by_clerk_id", (q) => q.eq("clerkId", clerkId))
    .first();
}

async function userByEmail(ctx: DbCtx, email: string): Promise<Doc<"users"> | null> {
  const exact = await ctx.db
    .query("users")
    .withIndex("by_email", (q) => q.eq("email", email))
    .first();
  if (exact || email === email.toLowerCase()) return exact;
  return await ctx.db
    .query("users")
    .withIndex("by_email", (q) => q.eq("email", email.toLowerCase()))
    .first();
}

/** The signed-in person's row, or null when signed out or not synced yet. */
async function signedInRow(ctx: DbCtx): Promise<Doc<"users"> | null> {
  const identity = await ctx.auth.getUserIdentity();
  return identity ? await rowByClerkId(ctx, identity.subject) : null;
}

/** The signed-in person's own row. `clerkId` must be theirs; anyone else's reads as null. */
export const getUser = query({
  args: { clerkId: v.string() },
  handler: async (ctx, { clerkId }) => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity || identity.subject !== clerkId) return null;
    return await rowByClerkId(ctx, clerkId);
  },
});

/** For the server only: a row by email, as sign-in matches an ATS-synced person by a verified one. */
export const getUserByEmail = internalQuery({
  args: { email: v.string() },
  handler: async (ctx, { email }) => await userByEmail(ctx, email),
});

/** What a colleague sees of a person: enough to name them on a panel or a member list. */
function colleagueView(user: Doc<"users">) {
  return {
    _id: user._id,
    firstName: user.firstName,
    lastName: user.lastName,
    imageUrl: user.imageUrl,
    email: user.email,
  };
}

/**
 * People by id, for panels and member lists: the caller, and whoever holds
 * a seat (of any status) in an organization where the caller is an active
 * member. Anyone else is left out.
 */
export const getByIds = query({
  args: { userIds: v.array(v.id("users")) },
  handler: async (ctx, { userIds }) => {
    const me = await signedInRow(ctx);
    if (!me) return [];
    const mySeats = await ctx.db
      .query("memberships")
      .withIndex("by_user", (q) => q.eq("userId", me._id))
      .collect();
    const myOrganizations = new Set(mySeats.filter((m) => m.status === "active").map((m) => m.orgId));
    const people = [];
    for (const userId of userIds) {
      const user = await ctx.db.get(userId);
      if (!user) continue;
      if (user._id !== me._id) {
        const seats = await ctx.db
          .query("memberships")
          .withIndex("by_user", (q) => q.eq("userId", user._id))
          .collect();
        if (!seats.some((seat) => myOrganizations.has(seat.orgId))) continue;
      }
      people.push(colleagueView(user));
    }
    return people;
  },
});

/**
 * The signed-in person has seen the product tour. `userId` is what older
 * pages send; it is ignored. Idempotent: once the flag is set nothing is
 * written, so repeated calls (the tour firing onStart across tabs) cannot
 * produce OCC write conflicts.
 */
export const markProductTourSeen = mutation({
  args: { userId: v.optional(v.id("users")) },
  handler: async (ctx) => {
    const user = await authenticatedUser(ctx);
    if (!user.hasSeenProductTour) await ctx.db.patch(user._id, { hasSeenProductTour: true });
    return user._id;
  },
});
/** The signed-in person agreed to the iPhone app's notice about AI providers (schema: users.aiConsentAt). */
export const acceptAiNotice = mutation({
  args: {},
  handler: async (ctx) => {
    const user = await authenticatedUser(ctx);
    if (user.aiConsentAt === undefined) await ctx.db.patch(user._id, { aiConsentAt: Date.now() });
    return null;
  },
});

/** What Clerk says about a person: from their session token, or from Clerk's signed webhook. */
type ClerkProfile = {
  clerkId: string;
  email?: string;
  /** Clerk checked that this person controls `email`. Only then may it link them to a row made before they signed in. */
  emailVerified: boolean;
  firstName?: string;
  lastName?: string;
  imageUrl?: string;
};

/**
 * Finds or makes the row of a person Clerk signed in. A seat somebody else
 * gave them stays as it is until they take it (invites.ts join): signing in
 * accepts nothing. A row made before they signed in (ATS-synced or invited) becomes theirs only by an
 * email Clerk verified. With an unverified one they are refused rather
 * than given a second row, which would strand the first: once Clerk
 * verifies the email, its webhook or their next sign-in links them.
 */
export async function syncClerkUser(ctx: MutationCtx, profile: ClerkProfile): Promise<Id<"users">> {
  const now = Date.now();
  const linked = await rowByClerkId(ctx, profile.clerkId);
  if (linked) {
    // Every page load of every tab and app comes here, often several at once:
    // written only when something is new, or they conflict on the one row.
    const next = {
      email: profile.email && profile.emailVerified ? profile.email : linked.email,
      firstName: profile.firstName ?? linked.firstName,
      lastName: profile.lastName ?? linked.lastName,
      imageUrl: profile.imageUrl ?? linked.imageUrl,
    };
    if ((Object.keys(next) as (keyof typeof next)[]).some((field) => next[field] !== linked[field])) {
      await ctx.db.patch(linked._id, { ...next, syncedAt: now });
    }
    return linked._id;
  }

  if (!profile.email) throw new ConvexError("This account has no email address.");
  const byEmail = await userByEmail(ctx, profile.email);
  if (byEmail) {
    if (!profile.emailVerified) {
      throw new ConvexError("Verify your email address to finish signing in.");
    }
    await ctx.db.patch(byEmail._id, {
      clerkId: profile.clerkId,
      firstName: profile.firstName ?? byEmail.firstName,
      lastName: profile.lastName ?? byEmail.lastName,
      imageUrl: profile.imageUrl ?? byEmail.imageUrl,
      syncedAt: now,
    });
    return byEmail._id;
  }

  return await ctx.db.insert("users", {
    clerkId: profile.clerkId,
    email: profile.email,
    firstName: profile.firstName,
    lastName: profile.lastName,
    imageUrl: profile.imageUrl,
    syncedAt: now,
  });
}

/**
 * The signed-in person's own sync (syncUserFromClerk, accepting an
 * invitation). Who they are and their email come from their session; only
 * the display name and picture may come from the page, being their own.
 */
export const syncSignedInUser = internalMutation({
  args: {
    firstName: v.optional(v.string()),
    lastName: v.optional(v.string()),
    imageUrl: v.optional(v.string()),
  },
  handler: async (ctx, args): Promise<Id<"users">> => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) throw new ConvexError("You must be signed in.");
    // An own server makes the row with the account: a token without one is of somebody whose account is gone.
    if ((await onOwnServer(ctx)) && !(await rowByClerkId(ctx, identity.subject))) throw new ConvexError("Sign in again.");
    return await syncClerkUser(ctx, {
      clerkId: identity.subject,
      email: identity.email,
      emailVerified: identity.emailVerified === true,
      firstName: args.firstName ?? identity.givenName,
      lastName: args.lastName ?? identity.familyName,
      imageUrl: args.imageUrl ?? identity.pictureUrl,
    });
  },
});

/** A user.created or user.updated event from Clerk, whose signature the webhook checked. */
export const syncFromClerkWebhook = internalMutation({
  args: {
    clerkId: v.string(),
    email: v.optional(v.string()),
    emailVerified: v.boolean(),
    firstName: v.optional(v.string()),
    lastName: v.optional(v.string()),
    imageUrl: v.optional(v.string()),
  },
  handler: async (ctx, profile): Promise<Id<"users">> => await syncClerkUser(ctx, profile),
});

// Helper function for retry logic with exponential backoff
async function withRetry<T>(
  operation: () => Promise<T>,
  maxRetries: number = 3,
  baseDelayMs: number = 100
): Promise<T> {
  let lastError: Error;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await operation();
    } catch (error) {
      lastError = error as Error;

      // Check if this is a Convex concurrency error
      const isConcurrencyError =
        error instanceof Error &&
        error.message.includes("Documents read from or written to") &&
        error.message.includes("changed while this mutation was being run");

      // If not a concurrency error or we've exhausted retries, throw immediately
      if (!isConcurrencyError || attempt === maxRetries) {
        throw error;
      }

      // Wait with exponential backoff + jitter
      const delay = baseDelayMs * Math.pow(2, attempt) + Math.random() * 50;
      await new Promise((resolve) => setTimeout(resolve, delay));

      console.log(
        `🔄 Retrying operation (attempt ${attempt + 2}/${maxRetries + 1}) after ${delay}ms delay`
      );
    }
  }

  throw lastError!;
}

/**
 * Every sign-in, on the web and in the iPhone app: makes or finds the
 * signed-in person's row.
 * The arguments are what shipped clients send. A Clerk id other than the
 * session's is refused; the email is ignored (the session's is used); the
 * name and picture are the person's own.
 */
export const syncUserFromClerk = action({
  args: {
    clerkId: v.optional(v.string()),
    email: v.optional(v.string()),
    firstName: v.optional(v.union(v.string(), v.null())),
    lastName: v.optional(v.union(v.string(), v.null())),
    imageUrl: v.optional(v.union(v.string(), v.null())),
  },
  handler: async (ctx, args): Promise<Id<"users">> => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) throw new ConvexError("You must be signed in.");
    if (args.clerkId !== undefined && args.clerkId !== identity.subject) {
      throw new ConvexError("Only your own account can be synced.");
    }
    return await withRetry(() =>
      ctx.runMutation(internal.core.users.main.syncSignedInUser, {
        firstName: args.firstName ?? undefined,
        lastName: args.lastName ?? undefined,
        imageUrl: args.imageUrl ?? undefined,
      })
    );
  },
});
