import { ConvexError, v } from "convex/values";
import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { action, internalMutation, internalQuery, mutation, query, type MutationCtx, type QueryCtx } from "../_generated/server";
import { waitMessage } from "../../src/lib/owner-sign-in/refusals";
import { signInWay, teamRole } from "../editionTables";
import { authenticatedUser, isAdminRole } from "../lib/auth";
import { hashPassword, isPassword } from "../lib/ownerPassword";
import { OWNER_ID } from "../lib/ownerToken";
import { requireServerSecret } from "../lib/serverSecret";
import {
  accountByEmail,
  activeSeat,
  addPerson,
  cleanEmail,
  endSessions,
  hashOf,
  randomToken,
  requireServerAdmin,
  serverName,
  serverSettings,
  splitName,
  startSession,
  type Account,
  type TeamRole,
} from "../lib/signInAccounts";
import { LINK_MS, linkOf, linkToken } from "../lib/signInLinks";
import { stopEverythingOf } from "../mates/leaving";
import { forgiveTries } from "../ownerSession";
import { isEmail, wrongPassword } from "./server";

// Who is on this server: invitations, roles, new passwords and removal.
// An `id` is a signInAccounts id, or a signInLinks id for somebody invited.
//
//   /join/<token>, /new-password/<token>       pages, tokens from lib/signInLinks.ts
//   POST /api/session/join         { token, name, password }
//   POST /api/session/new-password { token, password }
// The first two answer with the session's cookie (lib/owner-sign-in/cookie.ts).

const signedIn = v.union(v.object({ session: v.string() }), v.object({ refused: v.string() }));
type SignedIn = { session: string } | { refused: string };

const OVER = "This link no longer works. Ask an admin for a new one.";
const PROVIDER_ONLY = "People sign in another way on this server.";
const NO_NAME = "Enter your name.";
const GONE = "They are not here any more.";

const roleOf = (role: Doc<"memberships">["role"]): TeamRole => (isAdminRole(role) ? "admin" : "member");
const nameOf = (user: Doc<"users"> | null) => [user?.firstName, user?.lastName].filter(Boolean).join(" ");

/** The way in that counts, as the sign-in page has it (team/server.ts face): the provider only while there is one. */
async function wayIn(ctx: Pick<QueryCtx, "db">): Promise<"password" | "provider"> {
  const settings = await serverSettings(ctx);
  return settings?.way === "provider" && settings.provider ? "provider" : "password";
}

/** Whether this account may have a password: everybody where that is the way in, and admins always. */
async function mayHavePassword(ctx: Pick<QueryCtx, "db">, account: Account): Promise<boolean> {
  const seat = await activeSeat(ctx, account.userId);
  return seat !== null && (isAdminRole(seat.role) || (await wayIn(ctx)) === "password");
}

async function dropPasswordLinks(ctx: MutationCtx, accountId: Id<"signInAccounts">): Promise<void> {
  for (const row of await ctx.db.query("signInLinks").withIndex("by_account", (q) => q.eq("accountId", accountId)).collect()) await ctx.db.delete(row._id);
}

/** Ends every link somebody made: with an invitation of their own, an admin who was removed would be back in. */
async function dropLinksBy(ctx: MutationCtx, userId: Id<"users">): Promise<void> {
  for (const row of await ctx.db.query("signInLinks").withIndex("by_made_by", (q) => q.eq("madeBy", userId)).collect()) await ctx.db.delete(row._id);
}

/** For admins: everybody, then who is invited, with the token of their link. */
export const list = query({
  args: {},
  returns: v.array(
    v.object({ id: v.string(), name: v.string(), email: v.string(), role: teamRole, imageUrl: v.optional(v.string()), you: v.boolean(), invited: v.boolean(), first: v.boolean(), token: v.optional(v.string()) }),
  ),
  handler: async (ctx) => {
    const { user: me } = await requireServerAdmin(ctx);
    const people = [];
    for (const account of await ctx.db.query("signInAccounts").collect()) {
      const seat = await activeSeat(ctx, account.userId);
      if (!seat) continue;
      const user = await ctx.db.get(account.userId);
      people.push({
        id: account._id as string,
        name: nameOf(user),
        email: account.email,
        role: roleOf(seat.role),
        ...(user?.imageUrl ? { imageUrl: user.imageUrl } : {}),
        you: account.userId === me._id,
        invited: false,
        first: account.subject === OWNER_ID,
      });
    }
    const now = Date.now();
    for (const row of await ctx.db.query("signInLinks").withIndex("by_purpose_email", (q) => q.eq("purpose", "invite")).collect()) {
      if (row.expiresAt <= now) continue;
      people.push({ id: row._id as string, name: "", email: row.email, role: row.role ?? "member", you: false, invited: true, first: false, token: await linkToken(row._id) });
    }
    return people;
  },
});

/** Invites an email. Inviting it again keeps the link, good for as long as a new one, with this role. */
export const invite = mutation({
  args: { email: v.string(), role: teamRole },
  returns: v.object({ id: v.string(), token: v.string() }),
  handler: async (ctx, { email: typed, role }) => {
    const { user } = await requireServerAdmin(ctx);
    const email = cleanEmail(typed);
    if (!isEmail(email)) throw new ConvexError("Enter an email address.");
    if (await accountByEmail(ctx, email)) throw new ConvexError("Somebody with this email is here already.");
    const now = Date.now();
    for (const old of await ctx.db.query("signInLinks").withIndex("by_expires", (q) => q.lt("expiresAt", now)).take(50)) await ctx.db.delete(old._id);
    const open = await ctx.db.query("signInLinks").withIndex("by_purpose_email", (q) => q.eq("purpose", "invite").eq("email", email)).first();
    const terms = { role, madeBy: user._id, expiresAt: now + LINK_MS.invite };
    if (open) await ctx.db.patch(open._id, terms);
    const id = open?._id ?? (await ctx.db.insert("signInLinks", { purpose: "invite", email, ...terms }));
    return { id, token: await linkToken(id) };
  },
});

/** Whoever an id is: an invitation, or somebody here. */
async function whoIs(ctx: MutationCtx, id: string): Promise<{ invitation: Doc<"signInLinks"> } | { account: Account; seat: Doc<"memberships"> | null }> {
  const linkId = ctx.db.normalizeId("signInLinks", id);
  const invitation = linkId && (await ctx.db.get(linkId));
  if (invitation?.purpose === "invite") return { invitation };
  const accountId = ctx.db.normalizeId("signInAccounts", id);
  const account = accountId && (await ctx.db.get(accountId));
  if (!account) throw new ConvexError(GONE);
  return { account, seat: await activeSeat(ctx, account.userId) };
}

export const setRole = mutation({
  args: { id: v.string(), role: teamRole },
  returns: v.null(),
  handler: async (ctx, { id, role }) => {
    const { user } = await requireServerAdmin(ctx);
    const who = await whoIs(ctx, id);
    if ("invitation" in who) {
      await ctx.db.patch(who.invitation._id, { role });
      return null;
    }
    if (who.account.subject === OWNER_ID) throw new ConvexError("The first admin stays an admin.");
    if (who.account.userId === user._id) throw new ConvexError("Another admin has to change your role.");
    if (!who.seat) throw new ConvexError(GONE);
    await ctx.db.patch(who.seat._id, { role, updatedAt: Date.now() });
    if (role !== "admin") await dropLinksBy(ctx, who.account.userId);
    return null;
  },
});

/** A link that lets this person choose a new password, once. The one before it ends. */
export const newPasswordLink = mutation({
  args: { id: v.string() },
  returns: v.object({ token: v.string() }),
  handler: async (ctx, { id }) => {
    const { user } = await requireServerAdmin(ctx);
    const who = await whoIs(ctx, id);
    if ("invitation" in who) throw new ConvexError("They have not joined yet.");
    const { account, seat } = who;
    if (!seat) throw new ConvexError(GONE);
    // Whoever holds the link can be that person, so another admin cannot take over the first one's account.
    if (account.subject === OWNER_ID && account.userId !== user._id) throw new ConvexError("The first admin's new password is made on the server.");
    if (!(await mayHavePassword(ctx, account))) throw new ConvexError(PROVIDER_ONLY);
    await dropPasswordLinks(ctx, account._id);
    const linkId = await ctx.db.insert("signInLinks", { purpose: "password", email: account.email, accountId: account._id, madeBy: user._id, expiresAt: Date.now() + LINK_MS.password });
    return { token: await linkToken(linkId) };
  },
});

/**
 * Takes an invitation back, or removes somebody: signed out everywhere, and
 * everything of theirs that runs is stopped. Never the first admin, nor
 * oneself. Their seat is disabled rather than deleted, and every check reads
 * it live; their row loses its subject, so that a token they still hold names
 * nobody. addPerson gives it back by their email.
 */
export const remove = mutation({
  args: { id: v.string() },
  returns: v.null(),
  handler: async (ctx, { id }) => {
    const { user } = await requireServerAdmin(ctx);
    const who = await whoIs(ctx, id);
    if ("invitation" in who) {
      await ctx.db.delete(who.invitation._id);
      return null;
    }
    const { account, seat } = who;
    if (account.subject === OWNER_ID) throw new ConvexError("The first admin cannot be removed.");
    if (account.userId === user._id) throw new ConvexError("Another admin has to remove you.");
    await endSessions(ctx, account._id);
    await dropPasswordLinks(ctx, account._id);
    await dropLinksBy(ctx, account.userId);
    await ctx.db.delete(account._id);
    await ctx.db.patch(account.userId, { clerkId: undefined });
    if (!seat) return null;
    const now = Date.now();
    await ctx.db.patch(seat._id, { status: "disabled", updatedAt: now });
    const organization = await ctx.db.get(seat.orgId);
    await ctx.db.patch(seat.orgId, { memberCount: Math.max(0, (organization?.memberCount ?? 1) - 1), syncedAt: now });
    await stopEverythingOf(ctx, seat.orgId, account.userId);
    return null;
  },
});

const purpose = v.union(v.literal("invite"), v.literal("password"));

/** The account a new-password link is for, while it may have a password. */
async function passwordLink(ctx: Pick<QueryCtx, "db">, token: string): Promise<{ row: Doc<"signInLinks">; account: Account } | null> {
  const row = await linkOf(ctx, token, "password");
  const account = row?.accountId && (await ctx.db.get(row.accountId));
  return row && account && (await mayHavePassword(ctx, account)) ? { row, account } : null;
}

/** For whoever holds a link: what its page shows, or null when it is over. */
export const link = query({
  args: { token: v.string(), purpose },
  returns: v.union(v.null(), v.object({ email: v.string(), server: v.string(), way: signInWay })),
  handler: async (ctx, { token, purpose }) => {
    const row = purpose === "invite" ? await linkOf(ctx, token, purpose) : (await passwordLink(ctx, token))?.row;
    return row ? { email: row.email, server: await serverName(ctx), way: await wayIn(ctx) } : null;
  },
});

/** Why this link gives nobody a password now, or null. */
export const linkProblem = internalQuery({
  args: { token: v.string(), purpose },
  returns: v.union(v.null(), v.string()),
  handler: async (ctx, { token, purpose }) => {
    if (purpose === "password") return (await passwordLink(ctx, token)) ? null : OVER;
    if (!(await linkOf(ctx, token, purpose))) return OVER;
    return (await wayIn(ctx)) === "provider" ? PROVIDER_ONLY : null;
  },
});

/** Somebody invited comes in with a password of their own. */
export const join = action({
  args: { secret: v.string(), token: v.string(), name: v.string(), password: v.string(), device: v.string() },
  returns: signedIn,
  handler: async (ctx, { secret, token, name, password, device }): Promise<SignedIn> => {
    requireServerSecret(secret);
    const problem: string | null = (await ctx.runQuery(internal.team.people.linkProblem, { token, purpose: "invite" })) ?? (name.trim() ? wrongPassword(password) : NO_NAME);
    if (problem) return { refused: problem };
    const session = randomToken();
    const refused: string | null = await ctx.runMutation(internal.team.people.joined, {
      token,
      name,
      device,
      subject: randomToken(),
      passwordHash: await hashPassword(password),
      sessionHash: await hashOf(session),
    });
    return refused ? { refused } : { session };
  },
});

export const joined = internalMutation({
  args: { token: v.string(), name: v.string(), device: v.string(), subject: v.string(), passwordHash: v.string(), sessionHash: v.string() },
  returns: v.union(v.null(), v.string()),
  handler: async (ctx, { token, name, device, subject, passwordHash, sessionHash }) => {
    // Looked at again here: of two at once, one comes in.
    const row = await linkOf(ctx, token, "invite");
    if (!row || (await accountByEmail(ctx, row.email))) return OVER;
    await ctx.db.delete(row._id);
    const accountId = await addPerson(ctx, { subject, email: row.email, ...splitName(name), role: row.role ?? "member", invitedBy: row.madeBy, passwordHash });
    await startSession(ctx, { accountId, sessionHash, device });
    return null;
  },
});

/** A new password through a link: every device is signed out, and this one is signed in. */
export const newPassword = action({
  args: { secret: v.string(), token: v.string(), password: v.string(), device: v.string() },
  returns: signedIn,
  handler: async (ctx, { secret, token, password, device }): Promise<SignedIn> => {
    requireServerSecret(secret);
    const problem: string | null = (await ctx.runQuery(internal.team.people.linkProblem, { token, purpose: "password" })) ?? wrongPassword(password);
    if (problem) return { refused: problem };
    const session = randomToken();
    const refused: string | null = await ctx.runMutation(internal.team.people.passwordMade, { token, device, passwordHash: await hashPassword(password), sessionHash: await hashOf(session) });
    return refused ? { refused } : { session };
  },
});

export const passwordMade = internalMutation({
  args: { token: v.string(), device: v.string(), passwordHash: v.string(), sessionHash: v.string() },
  returns: v.union(v.null(), v.string()),
  handler: async (ctx, { token, device, passwordHash, sessionHash }) => {
    const account = (await passwordLink(ctx, token))?.account;
    if (!account) return OVER;
    await dropPasswordLinks(ctx, account._id);
    await ctx.db.patch(account._id, { passwordHash });
    await forgiveTries(ctx, { from: "", email: account.email });
    await endSessions(ctx, account._id);
    await startSession(ctx, { accountId: account._id, sessionHash, device });
    return null;
  },
});

/** Whose session this is, while it holds. */
async function accountOf(ctx: Pick<QueryCtx, "db">, sessionHash: string): Promise<Account | null> {
  const row = await ctx.db.query("ownerSessions").withIndex("by_hash", (q) => q.eq("sessionHash", sessionHash)).unique();
  const account = row?.accountId && row.expiresAt > Date.now() ? await ctx.db.get(row.accountId) : null;
  return account && (await activeSeat(ctx, account.userId)) ? account : null;
}

/** What is stored of the password of whoever has this session; null when nobody has it. */
export const storedOf = internalQuery({
  args: { sessionHash: v.string() },
  returns: v.union(v.null(), v.object({ passwordHash: v.optional(v.string()) })),
  handler: async (ctx, { sessionHash }) => {
    const account = await accountOf(ctx, sessionHash);
    return account && { ...(account.passwordHash ? { passwordHash: account.passwordHash } : {}) };
  },
});

/** Oneself: another password, which signs out every other device. */
export const changePassword = action({
  args: { secret: v.string(), session: v.string(), current: v.string(), next: v.string() },
  returns: v.union(v.object({ ok: v.literal(true) }), v.object({ refused: v.string() })),
  handler: async (ctx, { secret, session, current, next }): Promise<{ ok: true } | { refused: string }> => {
    requireServerSecret(secret);
    const sessionHash = await hashOf(session);
    const mine: { passwordHash?: string } | null = await ctx.runQuery(internal.team.people.storedOf, { sessionHash });
    if (!mine) return { refused: "Sign in again." };
    if (!mine.passwordHash) return { refused: "You sign in without a password." };
    const problem = wrongPassword(next);
    if (problem) return { refused: problem };
    // Counted as a sign-in is: somebody else's open browser is no place to guess at a password either.
    // By this session alone, so that nobody else's guesses keep its person from it.
    const waitMs: number = await ctx.runMutation(internal.ownerSession.claimTry, { from: "", device: sessionHash });
    if (waitMs > 0) return { refused: waitMessage(waitMs) };
    if (!(await isPassword(current, mine.passwordHash))) return { refused: "That is not your password." };
    const changed: boolean = await ctx.runMutation(internal.team.people.passwordChanged, { sessionHash, was: mine.passwordHash, passwordHash: await hashPassword(next) });
    return changed ? { ok: true } : { refused: "Sign in again." };
  },
});

export const passwordChanged = internalMutation({
  args: { sessionHash: v.string(), was: v.string(), passwordHash: v.string() },
  returns: v.boolean(),
  handler: async (ctx, { sessionHash, was, passwordHash }) => {
    const account = await accountOf(ctx, sessionHash);
    if (!account || account.passwordHash !== was) return false;
    await forgiveTries(ctx, { from: "", device: sessionHash });
    await ctx.db.patch(account._id, { passwordHash });
    await dropPasswordLinks(ctx, account._id);
    await endSessions(ctx, account._id, sessionHash);
    return true;
  },
});

/** Oneself: another name. */
export const changeName = mutation({
  args: { name: v.string() },
  returns: v.null(),
  handler: async (ctx, { name }) => {
    const user = await authenticatedUser(ctx);
    if (!(await activeSeat(ctx, user._id))) throw new ConvexError("Sign in again.");
    if (!name.trim()) throw new ConvexError(NO_NAME);
    await ctx.db.patch(user._id, { ...splitName(name), syncedAt: Date.now() });
    return null;
  },
});
