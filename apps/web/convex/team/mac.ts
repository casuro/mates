import { ConvexError, v } from "convex/values";
import { internal } from "../_generated/api";
import { action, internalMutation, mutation } from "../_generated/server";
import { authenticatedUser } from "../lib/auth";
import { requireServerSecret } from "../lib/serverSecret";
import { accountBySubject, activeSeat, hashOf, randomToken, startSession } from "../lib/signInAccounts";

// Signing the Mac app or the iPhone app in through the browser, as RFC 8252
// has it: a code on an address of the app's own, which only the app that
// asked can trade (PKCE).
//
//   GET  /sign-in/mac?challenge=&port=&state=         the Mac app opens it; signed out it shows the way in first
//   GET  /sign-in/mac?app=iphone&challenge=&state=    the iPhone app opens it
//   PUT  /api/session/mac { challenge }         the person let it in: { code }
//   http://127.0.0.1:<port>/?code=&state=       where the page sends the Mac's one-time code
//   mates://signed-in?code=&state=              and the iPhone's
//   POST /api/session/mac { code, verifier, device }   { session }

/** The app is waiting for it on the same device. */
export const CODE_MS = 2 * 60_000;
const HASH = /^[0-9a-f]{64}$/;
/** SHA-256 in base64url, without padding: PKCE's S256. */
const CHALLENGE = /^[\w-]{43}$/;

const challengeOf = async (verifier: string) =>
  btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)))))
    .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

/** The signed-in person lets an app in. `codeHash`: hashOf a code the web app made. */
export const allow = mutation({
  args: { codeHash: v.string(), challenge: v.string() },
  returns: v.null(),
  handler: async (ctx, { codeHash, challenge }) => {
    if (!HASH.test(codeHash) || !CHALLENGE.test(challenge)) throw new ConvexError("That is not a sign-in of an app.");
    const user = await authenticatedUser(ctx);
    const account = user.clerkId ? await accountBySubject(ctx, user.clerkId) : null;
    if (!account || !(await activeSeat(ctx, user._id))) throw new ConvexError("You are not on this server.");
    const now = Date.now();
    for (const old of await ctx.db.query("signInCodes").withIndex("by_expires", (q) => q.lt("expiresAt", now)).take(50)) await ctx.db.delete(old._id);
    await ctx.db.insert("signInCodes", { codeHash, challenge, accountId: account._id, expiresAt: now + CODE_MS });
    return null;
  },
});

/** Uses a code up, whatever comes of it, and signs the device in when all of it is right. */
export const take = internalMutation({
  args: { codeHash: v.string(), challenge: v.string(), sessionHash: v.string(), device: v.string() },
  returns: v.boolean(),
  handler: async (ctx, { codeHash, challenge, sessionHash, device }) => {
    const code = await ctx.db.query("signInCodes").withIndex("by_hash", (q) => q.eq("codeHash", codeHash)).unique();
    if (!code) return false;
    await ctx.db.delete(code._id);
    if (code.expiresAt <= Date.now() || code.challenge !== challenge) return false;
    const account = await ctx.db.get(code.accountId);
    if (!account || !(await activeSeat(ctx, account.userId))) return false; // removed since
    await startSession(ctx, { accountId: account._id, sessionHash, device });
    return true;
  },
});

/** Trades the code for a session, once. Null: it is used, too old, or another app's. */
export const trade = action({
  args: { secret: v.string(), code: v.string(), verifier: v.string(), device: v.string() },
  returns: v.union(v.null(), v.object({ session: v.string() })),
  handler: async (ctx, { secret, code, verifier, device }): Promise<{ session: string } | null> => {
    requireServerSecret(secret);
    if (!HASH.test(code) || verifier.length > 200) return null;
    const session = randomToken();
    const ok: boolean = await ctx.runMutation(internal.team.mac.take, { codeHash: await hashOf(code), challenge: await challengeOf(verifier), sessionHash: await hashOf(session), device });
    return ok ? { session } : null;
  },
});
