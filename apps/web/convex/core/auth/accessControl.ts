import { ConvexError } from "convex/values";
import type { MutationCtx, QueryCtx } from "../../_generated/server";

export interface UserAccess {
  hasAccess: boolean;
  reason:
    | "super_admin"
    | "active_user"
    | "not_active"
    | "not_authenticated"
    | "no_organization_membership";
  userType: "super_admin" | "regular_user";
  email?: string;
}

// Enhanced error types for better client handling
export class AccessDeniedError extends ConvexError<any> {
  constructor(
    public reason:
      | "no_organization_membership"
      | "not_authenticated",
    public email?: string
  ) {
    // Include reason in message for client-side parsing
    const message = `Access denied: ${reason}${email ? ` for ${email}` : ""}`;

    super({
      message,
      data: {
        reason,
        email,
        isAccessDenied: true, // Flag to help error boundary identify these errors
      },
    });
  }
}

async function isSuperAdmin(email: string): Promise<boolean> {
  const allowedEnv =
    process.env.SUPER_ADMIN_EMAILS || process.env.ADMIN_EMAILS || "";
  const allowed = allowedEnv
    .split(",")
    .map((e) => e.trim().toLowerCase())
    .filter((e) => e.length > 0);

  return allowed.includes(email.toLowerCase());
}

// Enhanced logging function
export async function logAccessAttempt(
  ctx: QueryCtx | MutationCtx,
  access: UserAccess,
  action: string,
  resource?: string,
  additionalData?: Record<string, any>
) {
  const timestamp = new Date().toISOString();
  // Note: Request headers not available in Convex context

  const logData = {
    timestamp,
    action,
    resource,
    user: {
      email: access.email || "anonymous",
      userType: access.userType,
      hasAccess: access.hasAccess,
      reason: access.reason,
    },
    ...additionalData,
  };

  // Log to console with structured format for production monitoring
  // console.log(`[ACCESS_CONTROL] ${JSON.stringify(logData)}`);

  // In a production environment, you might want to:
  // 1. Send to external logging service (DataDog, LogRocket, etc.)
  // 2. Store in analytics database
  // 3. Send to monitoring system

  // Example: Send to external service
  // if (process.env.NODE_ENV === "production") {
  //   await fetch(process.env.LOGGING_ENDPOINT, {
  //     method: "POST",
  //     headers: { "Content-Type": "application/json" },
  //     body: JSON.stringify(logData),
  //   });
  // }
}

export async function getUserAccess(
  ctx: QueryCtx | MutationCtx
): Promise<UserAccess> {
  const identity = await ctx.auth.getUserIdentity();
  if (!identity?.email) {
    const access = {
      hasAccess: false,
      reason: "not_authenticated" as const,
      userType: "regular_user" as const,
    };

    await logAccessAttempt(
      ctx,
      access,
      "getUserAccess",
      "authentication_check"
    );
    return access;
  }

  const email = identity.email.toLowerCase();

  // Extract domain from email for business domain checks
  const domain = email.includes("@") ? email.split("@")[1] : "";

  // If user belongs to any Convex organization (memberships), grant access immediately.
  // This replaces legacy Clerk organization checks.
  const userDoc = await ctx.db
    .query("users")
    .withIndex("by_clerk_id", (q) => q.eq("clerkId", identity.subject))
    .first();
  if (userDoc) {
    // Try indexed lookup first; if index is missing/backfilling, fall back to full scan
    let membership: any | null = null;
    try {
      membership = await ctx.db
        .query("memberships")
        .withIndex("by_user", (q) => q.eq("userId", userDoc._id))
        .first();
    } catch (err: any) {
      const message = String(err?.message || "");
      if (
        message.includes("Index memberships.by_user not found") ||
        message.includes("is currently backfilling")
      ) {
        // Fallback: scan and filter (temporary until index is ready)
        const allMemberships = await ctx.db.query("memberships").collect();
        membership =
          allMemberships.find(
            (m: any) => String(m.userId) === String(userDoc!._id)
          ) || null;
      } else {
        throw err;
      }
    }

    if (membership) {
      // Check if membership is active - disabled users should be denied access
      if (membership.status === "disabled") {
        const access = {
          hasAccess: false,
          reason: "not_active" as const,
          userType: "regular_user" as const,
          email,
        };

        await logAccessAttempt(
          ctx,
          access,
          "getUserAccess",
          "disabled_membership",
          {
            userId: userDoc._id,
            membershipId: membership._id,
            orgId: membership.orgId,
            membershipStatus: membership.status,
          }
        );
        return access;
      }

      if (membership.status === "active") {
        const access = {
          hasAccess: true,
          reason: "active_user" as const,
          userType: "regular_user" as const,
          email,
        };

        await logAccessAttempt(
          ctx,
          access,
          "getUserAccess",
          "active_membership",
          {
            userId: userDoc._id,
            membershipId: membership._id,
            orgId: membership.orgId,
            membershipStatus: membership.status,
          }
        );
        return access;
      }
    }
  }

  // Super admin always has access
  if (await isSuperAdmin(email)) {
    const access = {
      hasAccess: true,
      reason: "super_admin" as const,
      userType: "super_admin" as const,
      email,
    };

    await logAccessAttempt(ctx, access, "getUserAccess", "super_admin_check");
    return access;
  }

  // User has no active membership and is not a super admin - deny access
  const access = {
    hasAccess: false,
    reason: "no_organization_membership" as const,
    userType: "regular_user" as const,
    email,
  };

  await logAccessAttempt(ctx, access, "getUserAccess", "no_membership_check", {
    note: "User requires organization membership or super admin status for access",
  });

  return access;
}

export async function assertAppAccess(
  ctx: QueryCtx | MutationCtx
): Promise<UserAccess> {
  const access = await getUserAccess(ctx);

  await logAccessAttempt(ctx, access, "assertAppAccess", "app_access_check", {
    granted: access.hasAccess,
  });

  if (!access.hasAccess) {
    // Throw specific error types for better client handling
    switch (access.reason) {
      case "not_authenticated":
        throw new AccessDeniedError("not_authenticated");
      case "no_organization_membership":
      case "not_active":
        throw new AccessDeniedError("no_organization_membership", access.email);
    }

    // Fallback to generic error
    throw new ConvexError(`Access denied: ${access.reason}`);
  }

  return access;
}
