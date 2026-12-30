import { ConvexError, v } from "convex/values";
import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { action, internalMutation, internalQuery, mutation, query, type MutationCtx, type QueryCtx } from "../_generated/server";
import { providerKind, signInProvider, signInWay } from "../editionTables";
import { classifyEmail } from "../lib/email";
import { decryptSecret, encryptSecret } from "../lib/keycrypto";
import { domainOf, issuerOf } from "../lib/providerAddress";
import { requireServerSecret } from "../lib/serverSecret";
import { accountByEmail, accountByProvider, activeSeat, addPerson, cleanEmail, hashOf, randomToken, requireServerAdmin, serverSettings, splitName, startSession, type TeamRole } from "../lib/signInAccounts";
import { linkOf } from "../lib/signInLinks";

// Signing in with the team's own provider. The web app talks to the provider
// (src/lib/owner-sign-in/provider.ts); who is let in is decided here.
//
//   GET  /api/session/provider?return_to=/path   to the provider, to sign in
//   GET  /api/session/provider?join=<token>      the same for somebody with an invitation (lib/signInLinks.ts)
//   POST /api/session/test { draft }             { id, url }: the page opens url in a new window and watches testResult(id)
//   GET  /api/session/return                     where the provider sends everybody back

/** How long somebody has at their provider, and an admin to save what a test passed. */
export const FLOW_MS = 10 * 60_000;
const PASSED_MS = 60 * 60_000;

const draft = v.object({ kind: providerKind, name: v.string(), where: v.string(), clientId: v.string() });
/** Of a sign-in on its way: all three are made by the web app, and only used once. */
const flow = { state: v.string(), nonce: v.string(), verifier: v.string() };
/** Why somebody is not let in; each has its sentence in src/lib/owner-sign-in/refusals.ts. */
const refusal = v.union(v.literal("off"), v.literal("late"), v.literal("invitation"), v.literal("unverified"), v.literal("unknown"), v.literal("taken"));

// ---- to the provider ----

async function addFlow(ctx: MutationCtx, row: { stateHash: string; nonce: string; verifier: string } & ({ purpose: "signIn"; next?: string } | { purpose: "join"; linkId: Id<"signInLinks"> } | { purpose: "test"; userId: Id<"users">; provider: typeof signInProvider.type })): Promise<Id<"signInFlows">> {
  const now = Date.now();
  for (const old of await ctx.db.query("signInFlows").withIndex("by_expires", (q) => q.lt("expiresAt", now)).take(50)) await ctx.db.delete(old._id);
  return await ctx.db.insert("signInFlows", { ...row, expiresAt: now + FLOW_MS });
}

export const begin = internalMutation({
  args: { stateHash: v.string(), nonce: v.string(), verifier: v.string(), next: v.optional(v.string()), join: v.optional(v.string()) },
  returns: v.union(v.object({ issuer: v.string(), clientId: v.string() }), v.object({ refused: refusal })),
  handler: async (ctx, { next, join, ...sealed }) => {
    const settings = await serverSettings(ctx);
    if (settings?.way !== "provider" || !settings.provider) return { refused: "off" as const };
    if (join === undefined) await addFlow(ctx, { ...sealed, purpose: "signIn", next });
    else {
      const link = await linkOf(ctx, join, "invite");
      if (!link) return { refused: "invitation" as const };
      await addFlow(ctx, { ...sealed, purpose: "join", linkId: link._id });
    }
    return { issuer: settings.provider.issuer, clientId: settings.provider.clientId };
  },
});

/** Somebody goes to the provider: to sign in, or with `join` to take up an invitation. */
export const start = action({
  args: { secret: v.string(), ...flow, next: v.optional(v.string()), join: v.optional(v.string()) },
  returns: v.union(v.object({ issuer: v.string(), clientId: v.string() }), v.object({ refused: refusal })),
  handler: async (ctx, { secret, state, nonce, verifier, next, join }): Promise<{ issuer: string; clientId: string } | { refused: typeof refusal.type }> => {
    requireServerSecret(secret);
    return await ctx.runMutation(internal.team.provider.begin, { stateHash: await hashOf(state), nonce, verifier: await encryptSecret(verifier), next, join });
  },
});

/** The admin who asks, and the provider that is saved, whose secret a test may use without it being typed again. */
export const saved = internalQuery({
  args: {},
  returns: v.object({ userId: v.id("users"), provider: v.optional(signInProvider) }),
  handler: async (ctx) => {
    const { user, settings } = await requireServerAdmin(ctx);
    return { userId: user._id, provider: settings.provider };
  },
});

export const beginTest = internalMutation({
  args: { stateHash: v.string(), nonce: v.string(), verifier: v.string(), userId: v.id("users"), provider: signInProvider },
  returns: v.id("signInFlows"),
  handler: async (ctx, row) => await addFlow(ctx, { ...row, purpose: "test" }),
});

/** An admin tries a provider before it is saved. Asked with their own token. */
export const startTest = action({
  args: { secret: v.string(), ...flow, draft: v.object({ ...draft.fields, secret: v.string() }) },
  returns: v.object({ id: v.id("signInFlows"), issuer: v.string(), clientId: v.string() }),
  handler: async (ctx, { secret, state, nonce, verifier, draft: typed }): Promise<{ id: Id<"signInFlows">; issuer: string; clientId: string }> => {
    requireServerSecret(secret);
    const { userId, provider: before } = await ctx.runQuery(internal.team.provider.saved, {});
    const { kind } = typed;
    const [name, where, clientId] = [kind === "oidc" ? typed.name.trim() : "", kind === "google" ? "" : typed.where.trim(), typed.clientId.trim()];
    if (kind === "oidc" && (!name || name.length > 30)) throw new ConvexError("Enter a name for the button.");
    const address = issuerOf(kind, where);
    if ("why" in address) throw new ConvexError(address.why);
    if (!clientId || clientId.length > 500 || typed.secret.length > 5000) throw new ConvexError("Enter the client ID and its secret.");
    // A saved secret goes to nobody but the one it was typed for.
    const same = before?.kind === kind && before.where === where && before.clientId === clientId;
    if (!typed.secret && !same) throw new ConvexError("Enter the client secret.");
    const sealed = typed.secret ? await encryptSecret(typed.secret.trim()) : before!.secret;
    const issuer = same ? before.issuer : address.issuer;
    const id: Id<"signInFlows"> = await ctx.runMutation(internal.team.provider.beginTest, {
      stateHash: await hashOf(state),
      nonce,
      verifier: await encryptSecret(verifier),
      userId,
      provider: { kind, name, where, issuer, clientId, secret: sealed },
    });
    return { id, issuer, clientId };
  },
});

// ---- and back ----

/** A flow is taken once: whoever comes with its state again finds nothing. */
export const takeFlow = internalMutation({
  args: { stateHash: v.string() },
  returns: v.union(
    v.null(),
    v.object({ id: v.id("signInFlows"), purpose: v.union(v.literal("signIn"), v.literal("join"), v.literal("test")), nonce: v.string(), verifier: v.string(), next: v.optional(v.string()), linkId: v.optional(v.id("signInLinks")), provider: v.optional(signInProvider) }),
  ),
  handler: async (ctx, { stateHash }) => {
    const row = await ctx.db.query("signInFlows").withIndex("by_state", (q) => q.eq("stateHash", stateHash)).unique();
    if (!row || row.expiresAt <= Date.now()) return null;
    // A test stays, for the page that waits for what comes of it.
    if (row.purpose === "test") await ctx.db.patch(row._id, { stateHash: `taken:${row._id}` });
    else await ctx.db.delete(row._id);
    const settings = await serverSettings(ctx);
    const provider = row.purpose === "test" ? row.provider : settings?.way === "provider" ? settings.provider : undefined;
    return { id: row._id, purpose: row.purpose, nonce: row.nonce, verifier: row.verifier, next: row.next, linkId: row.linkId, provider };
  },
});

/** For the web app, with the state the provider sent back: all it needs to ask the provider who it was. */
export const take = action({
  args: { secret: v.string(), state: v.string() },
  returns: v.union(
    v.null(),
    v.object({
      id: v.id("signInFlows"),
      purpose: v.union(v.literal("signIn"), v.literal("join"), v.literal("test")),
      nonce: v.string(),
      verifier: v.string(),
      next: v.optional(v.string()),
      linkId: v.optional(v.id("signInLinks")),
      provider: v.optional(v.object({ kind: providerKind, issuer: v.string(), clientId: v.string(), secret: v.string() })),
    }),
  ),
  handler: async (ctx, { secret, state }): Promise<Taken | null> => {
    requireServerSecret(secret);
    const row: (Omit<Taken, "provider"> & { provider?: typeof signInProvider.type }) | null = await ctx.runMutation(internal.team.provider.takeFlow, { stateHash: await hashOf(state) });
    if (!row) return null;
    const { provider, verifier, ...rest } = row;
    return {
      ...rest,
      verifier: await decryptSecret(verifier),
      ...(provider ? { provider: { kind: provider.kind, issuer: provider.issuer, clientId: provider.clientId, secret: await decryptSecret(provider.secret) } } : {}),
    };
  },
});
type Taken = { id: Id<"signInFlows">; purpose: "signIn" | "join" | "test"; nonce: string; verifier: string; next?: string; linkId?: Id<"signInLinks">; provider?: { kind: typeof providerKind.type; issuer: string; clientId: string; secret: string } };

/** Who the provider says it is. `email` only when the provider vouches for it. `hosted`: Google's `hd`. */
const person = v.object({ issuer: v.string(), subject: v.string(), email: v.optional(v.string()), hosted: v.optional(v.string()), name: v.optional(v.string()) });

/**
 * Whether an email is let in without its link: an invitation sent to it, or the domain everybody may come from.
 * Anybody can have a private Google account with an email at another company's domain, and keep it after they left
 * there. Google's word that the account is the domain's own is `hd`, which its docs say to check:
 * https://developers.google.com/identity/openid-connect/openid-connect
 */
async function openTo(ctx: Pick<QueryCtx, "db">, email: string, who: typeof person.type, settings: { provider?: typeof signInProvider.type; organizationId: Id<"organizations">; domain?: string }) {
  const now = Date.now();
  const invited = (await ctx.db.query("signInLinks").withIndex("by_purpose_email", (q) => q.eq("purpose", "invite").eq("email", email)).collect()).find((link) => link.expiresAt > now);
  if (invited) return { role: invited.role ?? ("member" as const), invitedBy: invited.madeBy };
  if (!settings.domain || email.slice(email.lastIndexOf("@") + 1) !== settings.domain) return null;
  const google = settings.provider?.kind === "google" || new URL(who.issuer).hostname === "accounts.google.com";
  if (google && who.hosted?.toLowerCase() !== settings.domain) return null;
  // Somebody who was removed does not walk back in: that takes an invitation.
  const known = await ctx.db.query("users").withIndex("by_email", (q) => q.eq("email", email)).first();
  const seat = known && (await ctx.db.query("memberships").withIndex("by_org_user", (q) => q.eq("orgId", settings.organizationId).eq("userId", known._id)).unique());
  return seat ? null : { role: "member" as const, invitedBy: undefined };
}

/** Lets somebody in who the provider sent back, in this order: who they were before, their invitation's link, their verified email. */
export const enter = internalMutation({
  args: { person, linkId: v.optional(v.id("signInLinks")), subject: v.string(), sessionHash: v.string(), device: v.string() },
  returns: v.union(v.null(), v.object({ refused: refusal })),
  handler: async (ctx, { person: who, linkId, subject, sessionHash, device }) => {
    const settings = await serverSettings(ctx);
    // Switched off, or to another provider, while they were there.
    if (settings?.way !== "provider" || settings.provider?.issuer !== who.issuer) return { refused: "off" as const };
    const provider = { issuer: who.issuer, subject: who.subject };
    const letIn = async (accountId: Id<"signInAccounts">) => {
      await startSession(ctx, { accountId, sessionHash, device });
      return null;
    };
    const add = async (email: string, { role, invitedBy }: { role: TeamRole; invitedBy?: Id<"users"> }) => {
      const accountId = await addPerson(ctx, { subject, email, ...splitName(who.name?.trim() || email.split("@")[0]), role, invitedBy, provider });
      for (const link of await ctx.db.query("signInLinks").withIndex("by_purpose_email", (q) => q.eq("purpose", "invite").eq("email", email)).collect()) await ctx.db.delete(link._id);
      return await letIn(accountId);
    };

    const known = await accountByProvider(ctx, provider.issuer, provider.subject);
    if (known) return (await activeSeat(ctx, known.userId)) ? await letIn(known._id) : { refused: "unknown" as const };

    if (linkId) {
      const link = await ctx.db.get(linkId);
      if (link?.purpose !== "invite" || link.expiresAt <= Date.now()) return { refused: "invitation" as const };
      if (await accountByEmail(ctx, link.email)) return { refused: "taken" as const };
      return await add(link.email, { role: link.role ?? "member", invitedBy: link.madeBy });
    }

    if (!who.email) return { refused: "unverified" as const };
    const email = cleanEmail(who.email);
    const same = await accountByEmail(ctx, email);
    if (same) {
      if (!(await activeSeat(ctx, same.userId))) return { refused: "unknown" as const };
      // Two people of one provider with one email, one after the other: the second is not the first.
      if (same.issuer === provider.issuer) return { refused: "taken" as const };
      await ctx.db.patch(same._id, { issuer: provider.issuer, providerSubject: provider.subject });
      return await letIn(same._id);
    }
    const open = await openTo(ctx, email, who, settings);
    return open ? await add(email, open) : { refused: "unknown" as const };
  },
});

/** For the web app, once the provider has answered: a session, or why not. */
export const finish = action({
  args: { secret: v.string(), person, linkId: v.optional(v.id("signInLinks")), device: v.string() },
  returns: v.union(v.object({ session: v.string() }), v.object({ refused: refusal })),
  handler: async (ctx, { secret, person: who, linkId, device }): Promise<{ session: string } | { refused: typeof refusal.type }> => {
    requireServerSecret(secret);
    const session = randomToken();
    const refused: { refused: typeof refusal.type } | null = await ctx.runMutation(internal.team.provider.enter, { person: who, linkId, subject: randomToken(), sessionHash: await hashOf(session), device });
    return refused ?? { session };
  },
});

export const keepTest = internalMutation({
  args: { id: v.id("signInFlows"), passed: v.optional(v.object({ as: v.string(), issuer: v.string() })), failed: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, { id, passed, failed }) => {
    const row = await ctx.db.get(id);
    if (row?.purpose !== "test" || !row.provider || row.passedAs !== undefined || row.failed !== undefined) return null;
    // The issuer by the name it gives itself, which everybody's sign-in is compared with.
    await ctx.db.patch(id, passed ? { passedAs: passed.as, expiresAt: Date.now() + PASSED_MS, provider: { ...row.provider, issuer: passed.issuer } } : { failed: failed ?? "It did not work. Try again." });
    return null;
  },
});

/** For the web app: what came of a test. Nobody is signed in by one. */
export const finishTest = action({
  args: { secret: v.string(), id: v.id("signInFlows"), passed: v.optional(v.object({ as: v.string(), issuer: v.string() })), failed: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, { secret, ...result }): Promise<null> => {
    requireServerSecret(secret);
    return await ctx.runMutation(internal.team.provider.keepTest, result);
  },
});

// ---- for the screens ----

/** For admins: how people sign in. Never the secret, only that there is one. */
export const current = query({
  args: {},
  returns: v.object({ way: signInWay, draft: v.optional(draft), secretSaved: v.boolean(), domain: v.string() }),
  handler: async (ctx) => {
    const { settings } = await requireServerAdmin(ctx);
    const { way, provider, domain } = settings;
    return { way, ...(provider ? { draft: { kind: provider.kind, name: provider.name, where: provider.where, clientId: provider.clientId } } : {}), secretSaved: Boolean(provider), domain: domain ?? "" };
  },
});

/** For the admin who started it: how a test goes. */
export const testResult = query({
  args: { id: v.id("signInFlows") },
  returns: v.union(
    v.object({ state: v.literal("testing") }),
    v.object({ state: v.literal("passed"), as: v.string() }),
    v.object({ state: v.literal("failed"), why: v.string() }),
  ),
  handler: async (ctx, { id }) => {
    const { user } = await requireServerAdmin(ctx);
    const row = await ctx.db.get(id);
    if (row?.purpose !== "test" || row.userId !== user._id) return { state: "failed" as const, why: "That took too long. Test again." };
    if (row.passedAs !== undefined) return { state: "passed" as const, as: row.passedAs };
    if (row.failed !== undefined) return { state: "failed" as const, why: row.failed };
    return row.expiresAt > Date.now() ? { state: "testing" as const } : { state: "failed" as const, why: "That took too long. Test again." };
  },
});

/** For admins. "provider" takes the one a passed test tried, or without `testId` the one saved before. `domain` "" is nobody. */
export const save = mutation({
  args: { way: signInWay, testId: v.optional(v.id("signInFlows")), domain: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, { way, testId, domain }) => {
    const { user, settings } = await requireServerAdmin(ctx);
    let provider = settings.provider;
    if (testId) {
      const test = await ctx.db.get(testId);
      if (test?.purpose !== "test" || test.userId !== user._id || test.passedAs === undefined || !test.provider) throw new ConvexError("Test it first.");
      provider = test.provider;
    }
    if (way === "provider" && !provider) throw new ConvexError("Test it first.");
    let open = settings.domain;
    if (domain !== undefined) {
      open = domain.trim() ? (domainOf(domain) ?? undefined) : undefined;
      if (domain.trim() && !open) throw new ConvexError("Enter a domain, like acme.com.");
      // Anybody at all can have an email there.
      if (open && !classifyEmail(`x@${open}`).isWorkEmail) throw new ConvexError(`Everybody can get an email at ${open}. Enter your team's own domain.`);
    }
    await ctx.db.patch(settings._id, { way, provider, domain: open });
    return null;
  },
});
