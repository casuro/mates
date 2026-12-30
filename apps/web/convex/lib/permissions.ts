import { ConvexError } from "convex/values";
import type { MutationCtx, QueryCtx } from "../_generated/server";

/** Whether the signed-in person runs this service (SUPER_ADMIN_EMAILS). */
async function isSuperAdmin(ctx: QueryCtx | MutationCtx): Promise<boolean> {
  const identity = await ctx.auth.getUserIdentity();
  if (!identity) return false;
  const allowedEnv =
    process.env.SUPER_ADMIN_EMAILS || process.env.ADMIN_EMAILS || "";
  const allowed = allowedEnv
    .split(",")
    .map((e) => e.trim().toLowerCase())
    .filter((e) => e.length > 0);
  const email = (identity.email as string | undefined)?.toLowerCase();
  return Boolean(email && allowed.includes(email));
}

export async function assertSuperAdmin(ctx: QueryCtx | MutationCtx) {
  const identity = await ctx.auth.getUserIdentity();
  if (!identity) {
    throw new ConvexError("Unauthorized");
  }
  if (!(await isSuperAdmin(ctx))) {
    throw new ConvexError("Forbidden");
  }
}
