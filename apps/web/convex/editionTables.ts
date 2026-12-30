import { defineTable } from "convex/server";
import { v } from "convex/values";

export const teamRole = v.union(v.literal("admin"), v.literal("member"));
export const signInWay = v.union(v.literal("password"), v.literal("provider"));
export const providerKind = v.union(v.literal("google"), v.literal("microsoft"), v.literal("okta"), v.literal("oidc"));
/** Where people sign in, as it is kept. `secret` is sealed (lib/keycrypto.ts) and never leaves the server. */
export const signInProvider = v.object({
  kind: providerKind,
  /** On the button, for a provider that is none of the three. */
  name: v.string(),
  /** What the admin typed: a tenant, a domain or an address (components/team/types.ts). */
  where: v.string(),
  issuer: v.string(),
  clientId: v.string(),
  secret: v.string(),
});

/** Tables only this edition has, spread into schema.ts (EDITIONS.md). */
export const editionTables = {
  /** One row: which organization this server is, and how its people sign in (team/server.ts, team/provider.ts). None until the first admin is there. */
  serverSettings: defineTable({
    /** The one organization everybody here is in. Its name is the server's. */
    organizationId: v.id("organizations"),
    way: signInWay,
    /** Kept while the way is "password" too, so that it can be switched back on. */
    provider: v.optional(signInProvider),
    /** Everyone with a verified email at this domain may join without an invitation. */
    domain: v.optional(v.string()),
    /** The first-start screen the admin has not been past yet; none when they are done. */
    step: v.optional(v.union(v.literal("name"), v.literal("way"), v.literal("people"))),
  }),
  /** How a person signs in: with a password, a provider or both. Their name and seat are in `users` and `memberships`. Removing somebody deletes it. */
  signInAccounts: defineTable({
    /** The subject of their tokens, and `users.clerkId`. The first admin's is "owner". */
    subject: v.string(),
    userId: v.id("users"),
    /** In lower case, and vouched for: by an invitation, or by the provider as verified. */
    email: v.string(),
    /** As lib/ownerPassword.ts writes it. */
    passwordHash: v.optional(v.string()),
    /** Who the provider says they are. Both or neither. */
    issuer: v.optional(v.string()),
    providerSubject: v.optional(v.string()),
  })
    .index("by_subject", ["subject"])
    .index("by_user", ["userId"])
    .index("by_email", ["email"])
    .index("by_provider", ["issuer", "providerSubject"]),
  /** Invitations and new-password links. Their tokens are not stored: they are signed (lib/signInLinks.ts). A used one is deleted. */
  signInLinks: defineTable({
    purpose: v.union(v.literal("invite"), v.literal("password")),
    email: v.string(),
    /** Of an invitation. */
    role: v.optional(teamRole),
    /** Of a new password. */
    accountId: v.optional(v.id("signInAccounts")),
    madeBy: v.optional(v.id("users")),
    expiresAt: v.number(),
  })
    .index("by_purpose_email", ["purpose", "email"])
    .index("by_account", ["accountId"])
    .index("by_made_by", ["madeBy"])
    .index("by_expires", ["expiresAt"]),
  /** Sign-ins on their way through the provider (team/provider.ts), ten minutes each. */
  signInFlows: defineTable({
    stateHash: v.string(),
    nonce: v.string(),
    /** The PKCE verifier, sealed. */
    verifier: v.string(),
    purpose: v.union(v.literal("signIn"), v.literal("join"), v.literal("test")),
    /** join: the invitation that was opened first. */
    linkId: v.optional(v.id("signInLinks")),
    /** The path to go on to. */
    next: v.optional(v.string()),
    /** test: what is being tried, who tries it, and what came of it. Saving takes the provider from here. */
    provider: v.optional(signInProvider),
    userId: v.optional(v.id("users")),
    passedAs: v.optional(v.string()),
    failed: v.optional(v.string()),
    expiresAt: v.number(),
  })
    .index("by_state", ["stateHash"])
    .index("by_expires", ["expiresAt"]),
  /** One-time codes the browser hands the Mac app, which trades them for a session (team/mac.ts). A minute or two each. */
  signInCodes: defineTable({
    codeHash: v.string(),
    accountId: v.id("signInAccounts"),
    /** The app's PKCE challenge, S256. */
    challenge: v.string(),
    expiresAt: v.number(),
  })
    .index("by_hash", ["codeHash"])
    .index("by_account", ["accountId"])
    .index("by_expires", ["expiresAt"]),
  // Who is signed in (ownerSession.ts): a row for each device, so that one can be ended alone.
  ownerSessions: defineTable({
    sessionHash: v.string(),
    /** Whose it is. One from before there were accounts has none, and is the first admin's. */
    accountId: v.optional(v.id("signInAccounts")),
    /** What the device is called: a Mac's own name, or "Browser". */
    device: v.string(),
    /** Only on rows from before there were accounts. */
    passwordMark: v.optional(v.string()),
    expiresAt: v.number(),
  })
    .index("by_hash", ["sessionHash"])
    .index("by_account", ["accountId"])
    .index("by_expires", ["expiresAt"]),
  /** Tries at a password. `from`: what they are counted under, such as "address:..." (ownerSession.ts keysOf). */
  ownerSignInTries: defineTable({ from: v.string(), count: v.number(), until: v.number() })
    .index("by_from", ["from"])
    .index("by_until", ["until"]),
};

/** Fields only this edition keeps on mateWorkspaces, spread into schema.ts. */
export const editionWorkspaceFields = {};

/** Fields only this edition keeps on users, organizations, phone numbers and the cost ledger, spread into schema.ts. All optional. */
export const editionUserFields = {};
export const editionOrganizationFields = {};
export const editionPhoneNumberFields = {};
export const editionCostFields = {};

/** Indexes only this edition has on users and organizations. */
export const withUserIndexes = <T>(table: T): T => table;
export const withOrganizationIndexes = <T>(table: T): T => table;
