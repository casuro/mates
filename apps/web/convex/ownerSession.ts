import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { action, internalMutation, mutation, type MutationCtx } from "./_generated/server";
import { isAdminRole } from "./lib/auth";
import { isPassword } from "./lib/ownerPassword";
import { personToken, type Person } from "./lib/ownerToken";
import { SESSION_MS, accountByEmail, activeSeat, cleanEmail, hashOf, randomToken, serverSettings, startSession } from "./lib/signInAccounts";
import { requireServerSecret } from "./lib/serverSecret";
import { ensureFirstAdmin } from "./ownerHome";

// Signing in with a password, and what a session is. The web app
// (src/app/api/session/route.ts) passes the password on, and gets a session:
// a long random word a browser keeps in a cookie and the Mac app in the
// Keychain. A session is exchanged here for the short-lived tokens Convex
// takes. Only its hash is stored, and it ends when it is signed out, when it
// has not been used for a month, when its person chooses another password, and
// when they are removed.

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

/**
 * How many wrong passwords there may be. Nothing is counted for the whole
 * server, or a stranger could lock everybody out of it.
 *
 * `few`: from one address, or from one device that signed in before.
 * `account`: at one account from anywhere, since addresses are easy to come
 * by. After the first `free` tries each has to wait longer than the one
 * before, up to `longest`, so that guessing stays slow and its person is
 * never kept out for long. A device that signed in to it before does not wait
 * for the others at all (src/lib/owner-sign-in/device.ts).
 */
export const TRIES = {
  few: { most: 5, ms: 15 * MINUTE },
  account: { free: 5, first: 1000, longest: MINUTE, ms: 60 * MINUTE },
} as const;

/** Who tries: the address, "" when it is not known; whose account; and the device, when it signed in to that account before. */
const trier = { from: v.string(), email: v.optional(v.string()), device: v.optional(v.string()) };
type Trier = { from: string; email?: string; device?: string };

/** What a try is counted under. Each kind has a prefix, so that no word a caller sends is taken for another. */
async function keysOf({ from, email, device }: Trier): Promise<{ key: string; growing: boolean }[]> {
  if (device) return [{ key: `device:${device.slice(0, 64)}`, growing: false }];
  return [
    ...(from ? [{ key: `address:${from.slice(0, 64)}`, growing: false }] : []),
    ...(email === undefined ? [] : [{ key: `account:${await hashOf(cleanEmail(email))}`, growing: true }]),
  ];
}

const tryRow = (ctx: MutationCtx, key: string) =>
  ctx.db.query("ownerSignInTries").withIndex("by_from", (q) => q.eq("from", key)).unique();

/** How long until the next try under this row, which still counts. */
function waitOf({ count, until }: { count: number; until: number }, growing: boolean, now: number): number {
  if (!growing) return count >= TRIES.few.most ? until - now : 0;
  const { free, first, longest, ms } = TRIES.account;
  const last = until - ms;
  return count < free ? 0 : Math.max(0, last + Math.min(longest, first * 2 ** (count - free)) - now);
}

/**
 * Counts a try before the password is looked at, so that many at once are
 * counted too. Answers how long to wait when there were too many, else 0. A
 * try that has to wait is not counted, so asking again makes nothing longer.
 */
export const claimTry = internalMutation({
  args: trier,
  returns: v.number(),
  handler: async (ctx, who) => {
    const now = Date.now();
    const rows = [];
    let wait = 0;
    for (const { key, growing } of await keysOf(who)) {
      const row = await tryRow(ctx, key);
      const open = row && row.until > now ? row : null;
      if (open) wait = Math.max(wait, waitOf(open, growing, now));
      const until = growing ? now + TRIES.account.ms : (open?.until ?? now + TRIES.few.ms);
      rows.push({ key, row, count: (open?.count ?? 0) + 1, until });
    }
    if (wait > 0) return wait;
    for (const { key, row, count, until } of rows) {
      if (row) await ctx.db.patch(row._id, { count, until });
      else await ctx.db.insert("ownerSignInTries", { from: key, count, until });
    }
    for (const old of await ctx.db.query("ownerSignInTries").withIndex("by_until", (q) => q.lt("until", now)).take(50)) await ctx.db.delete(old._id);
    return 0;
  },
});

/** The password was right: the tries before it are taken back. */
export async function forgiveTries(ctx: MutationCtx, who: Trier): Promise<void> {
  for (const { key } of await keysOf(who)) {
    const row = await tryRow(ctx, key);
    if (row) await ctx.db.delete(row._id);
  }
}

/**
 * Whose password to look at, by their email, or null. Where the team has its
 * own provider only an admin has a password that counts.
 */
export const passwordOf = internalMutation({
  args: { email: v.string() },
  returns: v.union(v.null(), v.object({ accountId: v.id("signInAccounts"), passwordHash: v.string() })),
  handler: async (ctx, { email }) => {
    await ensureFirstAdmin(ctx);
    const account = await accountByEmail(ctx, email);
    if (!account?.passwordHash) return null;
    const seat = await activeSeat(ctx, account.userId);
    if (!seat || ((await serverSettings(ctx))?.way === "provider" && !isAdminRole(seat.role))) return null;
    return { accountId: account._id, passwordHash: account.passwordHash };
  },
});

/** Stores the session, unless the password was changed or its person removed while it was looked at. */
export const begin = internalMutation({
  args: { who: v.object(trier), device: v.string(), sessionHash: v.string(), accountId: v.id("signInAccounts"), passwordHash: v.string() },
  returns: v.boolean(),
  handler: async (ctx, { who, device, sessionHash, accountId, passwordHash }) => {
    if ((await ctx.db.get(accountId))?.passwordHash !== passwordHash) return false;
    await forgiveTries(ctx, who);
    await startSession(ctx, { accountId, sessionHash, device });
    return true;
  },
});

type Held = { sid: Id<"ownerSessions">; user: Person };

/** Whose session this is, or null when it is over. One in use is kept going, written at most once a day. */
export const hold = internalMutation({
  args: { sessionHash: v.string() },
  returns: v.union(v.null(), v.object({ sid: v.id("ownerSessions"), user: v.object({ id: v.string(), firstName: v.string(), lastName: v.optional(v.string()), email: v.string() }) })),
  handler: async (ctx, { sessionHash }): Promise<Held | null> => {
    await ensureFirstAdmin(ctx);
    const now = Date.now();
    const row = await ctx.db.query("ownerSessions").withIndex("by_hash", (q) => q.eq("sessionHash", sessionHash)).unique();
    if (!row) return null;
    const account = row.accountId && (await ctx.db.get(row.accountId));
    const user = account && (await ctx.db.get(account.userId));
    if (row.expiresAt <= now || !account || !user || !(await activeSeat(ctx, user._id))) {
      await ctx.db.delete(row._id);
      return null;
    }
    if (row.expiresAt < now + SESSION_MS - DAY) await ctx.db.patch(row._id, { expiresAt: now + SESSION_MS });
    return { sid: row._id, user: { id: account.subject, firstName: user.firstName ?? account.email, lastName: user.lastName, email: account.email } };
  },
});

type Opened = { session: string } | { refused: "wrong" } | { refused: "wait"; waitMs: number };

/**
 * Signs a device in with an email and its password. `from`: the address that
 * asks, as the web app sees it, or "". `known`: this device's mark, when the
 * web app has seen that it signed in to this account before.
 */
export const open = action({
  args: { secret: v.string(), email: v.string(), password: v.string(), from: v.string(), device: v.string(), known: v.optional(v.string()) },
  returns: v.union(
    v.object({ session: v.string() }),
    v.object({ refused: v.literal("wrong") }),
    v.object({ refused: v.literal("wait"), waitMs: v.number() }),
  ),
  handler: async (ctx, { secret, email, password, from, device, known }): Promise<Opened> => {
    requireServerSecret(secret);
    const who = { from, email, ...(known ? { device: known } : {}) };
    const waitMs: number = await ctx.runMutation(internal.ownerSession.claimTry, who);
    if (waitMs > 0) return { refused: "wait", waitMs };
    const found: { accountId: Id<"signInAccounts">; passwordHash: string } | null = await ctx.runMutation(internal.ownerSession.passwordOf, { email });
    // Looked at for nobody too, so that an answer does not say who is here.
    if (!(await isPassword(password, found?.passwordHash)) || !found) return { refused: "wrong" };
    const session = randomToken();
    const begun: boolean = await ctx.runMutation(internal.ownerSession.begin, { who, device, sessionHash: await hashOf(session), ...found });
    return begun ? { session } : { refused: "wrong" };
  },
});

/** A token for Convex, and who it is for, or null when the session is over. The session itself is the proof. */
export const token = action({
  args: { session: v.string() },
  returns: v.union(
    v.null(),
    v.object({
      token: v.string(),
      expiresAt: v.number(),
      user: v.object({ id: v.string(), firstName: v.string(), lastName: v.optional(v.string()), email: v.string() }),
    }),
  ),
  handler: async (ctx, { session }): Promise<{ token: string; expiresAt: number; user: Person } | null> => {
    const held: Held | null = await ctx.runMutation(internal.ownerSession.hold, { sessionHash: await hashOf(session) });
    return held && { ...(await personToken(held.user, held.sid)), user: held.user };
  },
});

/** Signs this one session out. */
export const close = mutation({
  args: { session: v.string() },
  returns: v.null(),
  handler: async (ctx, { session }) => {
    const sessionHash = await hashOf(session);
    const row = await ctx.db.query("ownerSessions").withIndex("by_hash", (q) => q.eq("sessionHash", sessionHash)).unique();
    if (row) await ctx.db.delete(row._id);
    return null;
  },
});
