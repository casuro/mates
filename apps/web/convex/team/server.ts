import { ConvexError, v } from "convex/values";
import { internal } from "../_generated/api";
import { action, internalMutation, mutation, query, type ActionCtx } from "../_generated/server";
import { providerKind, signInWay } from "../editionTables";
import { PASSWORD_MAX, PASSWORD_MIN, hashPassword, isPassword, storedHash } from "../lib/ownerPassword";
import { OWNER_ID } from "../lib/ownerToken";
import { activeSeat, cleanEmail, firstAdmin, hashOf, randomToken, requireServerAdmin, serverName, serverSettings, splitName, startSession } from "../lib/signInAccounts";
import { requireServerSecret } from "../lib/serverSecret";
import { isAdminRole } from "../lib/auth";
import { ensureFirstAdmin, makeFirstAdmin } from "../ownerHome";
import { forgiveTries } from "../ownerSession";

// The server itself: its first start, its name, and what its sign-in page
// shows. The one-time password is made and printed by the setup step
// (scripts/self-host-setup.mjs) while nobody is here; it opens nothing but
// the form that makes the first admin, and is over when there is one.

const step = v.union(v.literal("name"), v.literal("way"), v.literal("people"));
const refusals = [v.object({ refused: v.union(v.literal("wrong"), v.literal("done")) }), v.object({ refused: v.literal("wait"), waitMs: v.number() })] as const;
type Refused = { refused: "wrong" | "done" } | { refused: "wait"; waitMs: number };

/** What a password or an email needs, said as the screens show it, or null. */
export const wrongPassword = (password: string) =>
  password.length < PASSWORD_MIN ? `Use ${PASSWORD_MIN} characters or more.` : password.length > PASSWORD_MAX ? "That password is too long." : null;
export const isEmail = (email: string) => email.length <= 200 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);

/**
 * For anybody: what the sign-in page draws. `started`: somebody is here, so
 * the one-time password is over.
 */
export const face = query({
  args: {},
  returns: v.object({ started: v.boolean(), name: v.string(), way: signInWay, provider: v.optional(v.object({ kind: providerKind, name: v.string() })) }),
  handler: async (ctx) => {
    const settings = await serverSettings(ctx);
    const somebody = await ctx.db.query("signInAccounts").first();
    const way = settings?.provider ? settings.way : "password";
    return {
      started: somebody !== null || storedHash("SERVER_PASSWORD_HASH") !== null,
      name: await serverName(ctx),
      way,
      ...(way === "provider" && settings?.provider ? { provider: { kind: settings.provider.kind, name: settings.provider.name } } : {}),
    };
  },
});

/** Whether somebody is here, whom a server set up with SERVER_PASSWORD gets now. */
export const started = internalMutation({ args: {}, returns: v.boolean(), handler: async (ctx) => (await ensureFirstAdmin(ctx)) !== null });

/** Typed as printed, or with other spaces and capitals. */
const cleanOneTime = (password: string) => password.trim().toLowerCase().replace(/\s+/g, "-");

async function checked(ctx: ActionCtx, password: string, from: string): Promise<{ ok: true } | Refused> {
  if (await ctx.runMutation(internal.team.server.started, {})) return { refused: "done" };
  const waitMs: number = await ctx.runMutation(internal.ownerSession.claimTry, { from });
  if (waitMs > 0) return { refused: "wait", waitMs };
  return (await isPassword(cleanOneTime(password), storedHash("ONE_TIME_PASSWORD_HASH"))) ? { ok: true } : { refused: "wrong" };
}

/** Whether this is the one-time password, before the account is asked for. */
export const checkOneTime = action({
  args: { secret: v.string(), password: v.string(), from: v.string() },
  returns: v.union(v.object({ ok: v.literal(true) }), ...refusals),
  handler: async (ctx, { secret, password, from }): Promise<{ ok: true } | Refused> => {
    requireServerSecret(secret);
    return await checked(ctx, password, from);
  },
});

/** One admin comes of it however many ask at once: the second finds the first. */
export const makeAdmin = internalMutation({
  args: { from: v.string(), firstName: v.string(), lastName: v.optional(v.string()), email: v.string(), passwordHash: v.string(), sessionHash: v.string(), device: v.string() },
  returns: v.boolean(),
  handler: async (ctx, { from, firstName, lastName, email, passwordHash, sessionHash, device }) => {
    if (await firstAdmin(ctx)) return false;
    const { _id: accountId } = await makeFirstAdmin(ctx, { id: OWNER_ID, firstName, lastName, email }, passwordHash, "name");
    await forgiveTries(ctx, { from });
    await startSession(ctx, { accountId, sessionHash, device });
    return true;
  },
});

/** Makes the first admin, signs them in and ends the one-time password. */
export const createAdmin = action({
  args: { secret: v.string(), oneTime: v.string(), from: v.string(), device: v.string(), name: v.string(), email: v.string(), password: v.string() },
  returns: v.union(v.object({ session: v.string() }), v.object({ refused: v.literal("invalid"), why: v.string() }), ...refusals),
  handler: async (ctx, { secret, oneTime, from, device, name, email, password }): Promise<{ session: string } | { refused: "invalid"; why: string } | Refused> => {
    requireServerSecret(secret);
    const names = splitName(name);
    const why = !names.firstName ? "Enter your name." : !isEmail(cleanEmail(email)) ? "Enter your email." : wrongPassword(password);
    if (why) return { refused: "invalid", why };
    const answer = await checked(ctx, oneTime, from);
    if ("refused" in answer) return answer;
    const session = randomToken();
    const made: boolean = await ctx.runMutation(internal.team.server.makeAdmin, {
      from,
      ...names,
      email: cleanEmail(email),
      passwordHash: await hashPassword(password),
      sessionHash: await hashOf(session),
      device,
    });
    return made ? { session } : { refused: "done" };
  },
});

/** For admins: the server's name, and the first-start screen they are at. Null for everybody else. */
export const mine = query({
  args: {},
  returns: v.union(v.null(), v.object({ name: v.string(), step: v.optional(step) })),
  handler: async (ctx) => {
    const identity = await ctx.auth.getUserIdentity();
    const settings = identity && (await serverSettings(ctx));
    if (!settings) return null;
    const user = await ctx.db.query("users").withIndex("by_clerk_id", (q) => q.eq("clerkId", identity.subject)).first();
    const seat = user && (await activeSeat(ctx, user._id));
    return seat && isAdminRole(seat.role) ? { name: await serverName(ctx), step: settings.step } : null;
  },
});

/**
 * Whether the session this token was made for is still open. A token is good
 * for an hour, so an open page and the Mac app follow this, and ask for
 * another the moment it is not: removed, signed out, or another password.
 */
export const here = query({
  args: {},
  returns: v.boolean(),
  handler: async (ctx) => {
    const sid = (await ctx.auth.getUserIdentity())?.sid;
    const id = typeof sid === "string" ? ctx.db.normalizeId("ownerSessions", sid) : null;
    return id === null || (await ctx.db.get(id)) !== null;
  },
});

export const rename = mutation({
  args: { name: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { settings } = await requireServerAdmin(ctx);
    const name = args.name.trim().slice(0, 60);
    if (!name) throw new ConvexError("Enter a name.");
    await ctx.db.patch(settings.organizationId, { name });
    return null;
  },
});

/** The admin went on to this first-start screen, or finished. */
export const goTo = mutation({
  args: { step: v.optional(step) },
  returns: v.null(),
  handler: async (ctx, { step }) => {
    const { settings } = await requireServerAdmin(ctx);
    await ctx.db.patch(settings._id, { step });
    return null;
  },
});
