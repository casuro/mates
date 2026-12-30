import { ConvexError } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { activateMembership } from "../core/users/memberships";
import { authenticatedUser, isAdminRole, type DbAuthCtx } from "./auth";
import { OWNER_ID } from "./ownerToken";

// The people of an own server: their accounts, sessions and seats. Everything
// that signs somebody in goes through here, whichever way they came.

type Db = Pick<QueryCtx, "db">;
export type Account = Doc<"signInAccounts">;
export type TeamRole = "admin" | "member";

export const SESSION_MS = 30 * 24 * 60 * 60_000;

/** In lower case and trimmed, as every email is kept and compared. */
export const cleanEmail = (email: string) => email.trim().toLowerCase();

const hex = (bytes: Uint8Array) => [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
/** SHA-256 in hex: what is stored of a session, a state or a code. */
export const hashOf = async (text: string) => hex(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))));
/** 32 random bytes in hex: a session, a code, the subject of an account. In an action, where chance is real. */
export const randomToken = () => hex(crypto.getRandomValues(new Uint8Array(32)));

/** The server's one row, or null before the first admin is there. */
export const serverSettings = (ctx: Db) => ctx.db.query("serverSettings").first();

/** What the server is called: its organization's name. */
export async function serverName(ctx: Db): Promise<string> {
  const settings = await serverSettings(ctx);
  return (settings && (await ctx.db.get(settings.organizationId))?.name) || "Mates";
}

export const firstAdmin = (ctx: Db) => accountBySubject(ctx, OWNER_ID);
export const accountBySubject = (ctx: Db, subject: string) =>
  ctx.db.query("signInAccounts").withIndex("by_subject", (q) => q.eq("subject", subject)).unique();
export const accountByEmail = (ctx: Db, email: string) =>
  ctx.db.query("signInAccounts").withIndex("by_email", (q) => q.eq("email", cleanEmail(email))).unique();
export const accountByProvider = (ctx: Db, issuer: string, providerSubject: string) =>
  ctx.db.query("signInAccounts").withIndex("by_provider", (q) => q.eq("issuer", issuer).eq("providerSubject", providerSubject)).unique();

/** Their seat on this server while it is active, else null. Nobody without one is signed in. */
export async function activeSeat(ctx: Db, userId: Id<"users">): Promise<Doc<"memberships"> | null> {
  const settings = await serverSettings(ctx);
  if (!settings) return null;
  const seat = await ctx.db.query("memberships").withIndex("by_org_user", (q) => q.eq("orgId", settings.organizationId).eq("userId", userId)).unique();
  return seat?.status === "active" ? seat : null;
}

/** The signed-in admin of this server, or a refusal. */
export async function requireServerAdmin(ctx: DbAuthCtx): Promise<{ user: Doc<"users">; seat: Doc<"memberships">; settings: Doc<"serverSettings"> }> {
  const user = await authenticatedUser(ctx);
  const settings = await serverSettings(ctx);
  const seat = await activeSeat(ctx, user._id);
  if (!settings || !seat || !isAdminRole(seat.role)) throw new ConvexError("Only an admin can do that.");
  return { user, seat, settings };
}

/**
 * Gives somebody an account and a seat on this server. Only for an email an
 * admin invited, or the provider verified at the allowed domain. Somebody who
 * was removed and is let in again gets their own row, and what was theirs, back.
 */
export async function addPerson(
  ctx: MutationCtx,
  person: { subject: string; email: string; firstName: string; lastName?: string; role: TeamRole; invitedBy?: Id<"users">; passwordHash?: string; provider?: { issuer: string; subject: string } },
): Promise<Id<"signInAccounts">> {
  const settings = await serverSettings(ctx);
  if (!settings) throw new ConvexError("This server is not set up yet.");
  const email = cleanEmail(person.email);
  if (await accountByEmail(ctx, email)) throw new ConvexError("Somebody with this email is here already.");
  const names = { firstName: person.firstName, lastName: person.lastName };
  const known = await ctx.db.query("users").withIndex("by_email", (q) => q.eq("email", email)).first();
  if (known) await ctx.db.patch(known._id, { clerkId: person.subject, ...names, syncedAt: Date.now() });
  const userId = known?._id ?? (await ctx.db.insert("users", { clerkId: person.subject, email, ...names, syncedAt: Date.now(), source: "native" }));
  await activateMembership(ctx, { orgId: settings.organizationId, userId, role: person.role, invitedByUserId: person.invitedBy ?? userId });
  return await ctx.db.insert("signInAccounts", {
    subject: person.subject,
    userId,
    email,
    passwordHash: person.passwordHash,
    ...(person.provider ? { issuer: person.provider.issuer, providerSubject: person.provider.subject } : {}),
  });
}

/** Signs a device in. `sessionHash`: hashOf the random token the device is given. */
export async function startSession(ctx: MutationCtx, { accountId, sessionHash, device }: { accountId: Id<"signInAccounts">; sessionHash: string; device: string }): Promise<void> {
  const now = Date.now();
  for (const old of await ctx.db.query("ownerSessions").withIndex("by_expires", (q) => q.lt("expiresAt", now)).take(50)) await ctx.db.delete(old._id);
  await ctx.db.insert("ownerSessions", { accountId, sessionHash, device: device.trim().slice(0, 100) || "Unnamed", expiresAt: now + SESSION_MS });
}

/** Signs an account out everywhere, but for the one session `except` names. Codes on their way to a Mac end too. */
export async function endSessions(ctx: MutationCtx, accountId: Id<"signInAccounts">, except?: string): Promise<void> {
  for (const row of await ctx.db.query("ownerSessions").withIndex("by_account", (q) => q.eq("accountId", accountId)).collect()) {
    if (row.sessionHash !== except) await ctx.db.delete(row._id);
  }
  for (const row of await ctx.db.query("signInCodes").withIndex("by_account", (q) => q.eq("accountId", accountId)).collect()) await ctx.db.delete(row._id);
}

/** "Vera de Boer" as a first and a last name. */
export function splitName(name: string): { firstName: string; lastName?: string } {
  const [firstName, ...rest] = name.trim().replace(/\s+/g, " ").slice(0, 100).split(" ");
  return { firstName, lastName: rest.join(" ") || undefined };
}
