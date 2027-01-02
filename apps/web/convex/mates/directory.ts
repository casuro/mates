import { ConvexError, v } from "convex/values";
import { mutation, query, type MutationCtx, type QueryCtx } from "../_generated/server";
import type { Doc, Id } from "../_generated/dataModel";
import { shapeOf } from "../lib/agentLooks";
import { requireOrganizationAdmin } from "../lib/auth";
import { avatarOf } from "../lib/mateAvatar";
import { requireServerSecret } from "../lib/serverSecret";
import { LIMITS, agentPrincipal, parsePrincipal, userPrincipal, type PrincipalId } from "../lib/mateChannels";
import { activeMember, ownedMate } from "./index";
import { reachableMate } from "./reach";
import { requireAllowed } from "./locked";

// The directory: how people and mates find
// each other's mates inside one org. Every candidate passes reachableMate,
// so find, a card lookup and (later) invite and dispatch agree on who can
// be reached, and a hidden mate cannot be found by guessing its id.
//
// A card is shaped like an A2A Agent Card. The public card names the mate
// and its skills and nothing about its owner; the extended card adds the
// owner and the skills' descriptions, and only the owner's side (the owner
// and their other mates) gets it. Findable grants no data: what a mate
// shares is the sharing policy (mates/policy.ts).
//
// A mate's lookups come from Flue with the server secret and the calling
// mate's id; whose they are is read from the mate row, never taken from the
// request. Each one is an audit event outside any channel (no channelId,
// seq 0), and those events are what its hourly rate limit counts.

export interface PublicCard {
  agentId: PrincipalId;
  name: string;
  description: string;
  skills: { id: string; name: string; tags: string[] }[];
}

export interface ExtendedCard extends Omit<PublicCard, "skills"> {
  ownerUserId: PrincipalId;
  ownerName: string;
  skills: { id: string; name: string; description: string; tags: string[] }[];
}

export function publicCard(mate: Doc<"mates">): PublicCard {
  return {
    agentId: agentPrincipal(mate.organizationId, mate._id),
    name: mate.name,
    description: mate.description ?? "",
    skills: (mate.skills ?? []).map(({ id, name, tags }) => ({ id, name, tags })),
  };
}

export function extendedCard(mate: Doc<"mates">, owner: Doc<"users"> | null): ExtendedCard {
  const ownerName = [owner?.firstName, owner?.lastName].filter(Boolean).join(" ").trim();
  return {
    ...publicCard(mate),
    ownerUserId: userPrincipal(mate.organizationId, mate.ownerId),
    ownerName: ownerName || owner?.email || "",
    skills: (mate.skills ?? []).map(({ id, name, description, tags }) => ({ id, name, description: description ?? "", tags })),
  };
}

/** At most this many cards come back from one find, sorted by name. */
export const FIND_LIMIT = 25;

const HOUR_MS = 60 * 60 * 1000;

export const CARD_LIMITS = {
  DESCRIPTION: 500,
  SKILLS: 20,
  SKILL_ID: 64,
  SKILL_NAME: 80,
  SKILL_DESCRIPTION: 300,
  TAGS_PER_SKILL: 10,
  TAG: 32,
  QUERY_TEXT: 200,
  QUERY_TAGS: 10,
} as const;

export interface DirectoryQuery {
  tags?: string[];
  person?: string;
  text?: string;
}

const queryArgs = {
  tags: v.optional(v.array(v.string())),
  person: v.optional(v.string()),
  text: v.optional(v.string()),
};

/** Tags are compared lowercase and trimmed, wherever they come from. */
function normalizeTag(tag: string): string {
  return tag.trim().toLowerCase();
}

function normalizeQuery(q: DirectoryQuery): { tags: string[]; person: string; text: string } {
  const person = (q.person ?? "").trim().toLowerCase();
  const text = (q.text ?? "").trim().toLowerCase();
  const tags = [...new Set((q.tags ?? []).map(normalizeTag).filter(Boolean))];
  if (person.length > CARD_LIMITS.QUERY_TEXT || text.length > CARD_LIMITS.QUERY_TEXT) {
    throw new ConvexError(`Search terms are at most ${CARD_LIMITS.QUERY_TEXT} characters`);
  }
  if (tags.length > CARD_LIMITS.QUERY_TAGS) throw new ConvexError(`Search by at most ${CARD_LIMITS.QUERY_TAGS} tags`);
  return { tags, person, text };
}

/**
 * Whether a mate's own card matches: any of the tags on any skill, and the
 * text in its name, description or a skill's name. Either left out matches.
 */
function cardMatches(mate: Doc<"mates">, q: { tags: string[]; text: string }): boolean {
  const skills = mate.skills ?? [];
  if (q.tags.length > 0 && !skills.some((skill) => skill.tags.some((tag) => q.tags.includes(normalizeTag(tag))))) {
    return false;
  }
  if (!q.text) return true;
  const haystack = [mate.name, mate.description ?? "", ...skills.map((skill) => skill.name)].join("\n").toLowerCase();
  return haystack.includes(q.text);
}

/** Whether the owner is the person asked for: first, last or full name, or email. */
function personMatches(owner: Doc<"users"> | null, person: string): boolean {
  if (!owner) return false;
  const full = [owner.firstName, owner.lastName].filter(Boolean).join(" ");
  return [owner.firstName ?? "", owner.lastName ?? "", full, owner.email].some((field) => field.toLowerCase().includes(person));
}

type Caller = { organizationId: Id<"organizations">; ownerId: Id<"users"> };

/** Every mate in the caller's org that matches and that the caller can reach, as public cards. */
async function search(ctx: QueryCtx | MutationCtx, caller: Caller, raw: DirectoryQuery, exclude?: Id<"mates">): Promise<PublicCard[]> {
  const q = normalizeQuery(raw);
  const mates = await ctx.db
    .query("mates")
    .withIndex("by_org", (index) => index.eq("organizationId", caller.organizationId))
    .collect();
  const owners = new Map<Id<"users">, Doc<"users"> | null>();
  const found: Doc<"mates">[] = [];
  for (const mate of mates) {
    if (mate._id === exclude || !cardMatches(mate, q)) continue;
    if (q.person) {
      if (!owners.has(mate.ownerId)) owners.set(mate.ownerId, await ctx.db.get(mate.ownerId));
      if (!personMatches(owners.get(mate.ownerId) ?? null, q.person)) continue;
    }
    const reached = await reachableMate(ctx, caller, mate._id);
    if (reached) found.push(reached);
  }
  return found
    .sort((a, b) => a.name.localeCompare(b.name))
    .slice(0, FIND_LIMIT)
    .map(publicCard);
}

/** The card the caller gets: extended on the owner's side, public otherwise. */
async function cardFor(ctx: QueryCtx | MutationCtx, caller: Caller, mate: Doc<"mates">): Promise<PublicCard | ExtendedCard> {
  if (mate.ownerId !== caller.ownerId) return publicCard(mate);
  return extendedCard(mate, await ctx.db.get(mate.ownerId));
}

/** A signed-in person's search of their org's directory. Empty for a non-member. */
export const find = query({
  args: { organizationId: v.id("organizations"), ...queryArgs },
  handler: async (ctx, { organizationId, ...q }): Promise<PublicCard[]> => {
    const user = await activeMember(ctx, organizationId);
    if (!user) return [];
    return await search(ctx, { organizationId, ownerId: user._id }, q);
  },
});

/** A signed-in person's look at one mate's card, or null when they cannot reach it (or it is gone). */
export const getCard = query({
  args: { mateId: v.id("mates") },
  handler: async (ctx, { mateId }): Promise<PublicCard | ExtendedCard | null> => {
    const mate = await ctx.db.get(mateId);
    if (!mate) return null;
    const user = await activeMember(ctx, mate.organizationId);
    if (!user) return null;
    const caller = { organizationId: mate.organizationId, ownerId: user._id };
    const reached = await reachableMate(ctx, caller, mateId);
    return reached ? await cardFor(ctx, caller, reached) : null;
  },
});

/** At most this many people come back from one people lookup, sorted by name. */
export const PEOPLE_LIMIT = 200;

/**
 * The other active members of the signed-in person's org, as principals:
 * who they can open a channel with. Empty for a non-member. Like a card,
 * it names a person and nothing else about them beyond their email.
 */
export const people = query({
  args: { organizationId: v.id("organizations") },
  handler: async (ctx, { organizationId }): Promise<{ principalId: PrincipalId; name: string; email: string }[]> => {
    const user = await activeMember(ctx, organizationId);
    if (!user) return [];
    const memberships = await ctx.db
      .query("memberships")
      .withIndex("by_org_status", (q) => q.eq("orgId", organizationId).eq("status", "active"))
      .take(PEOPLE_LIMIT + 1);
    const found: { principalId: PrincipalId; name: string; email: string }[] = [];
    for (const membership of memberships) {
      if (membership.userId === user._id) continue;
      const person = await ctx.db.get(membership.userId);
      if (!person) continue;
      const name = [person.firstName, person.lastName].filter(Boolean).join(" ").trim();
      found.push({ principalId: userPrincipal(organizationId, person._id), name: name || person.email, email: person.email });
    }
    return found.sort((a, b) => a.name.localeCompare(b.name)).slice(0, PEOPLE_LIMIT);
  },
});

/**
 * The mates the signed-in person can bring into a channel, for the picker:
 * their own, and the ones they can reach, each with whose it is and its
 * look. Empty for a non-member.
 */
export const mates = query({
  args: { organizationId: v.id("organizations") },
  handler: async (ctx, { organizationId }) => {
    const user = await activeMember(ctx, organizationId);
    if (!user) return [];
    const caller = { organizationId, ownerId: user._id };
    const all = await ctx.db
      .query("mates")
      .withIndex("by_org", (index) => index.eq("organizationId", organizationId))
      .collect();
    const owners = new Map<Id<"users">, string>();
    const found = [];
    for (const row of all) {
      const mate = await reachableMate(ctx, caller, row._id);
      if (!mate) continue;
      if (!owners.has(mate.ownerId)) {
        const owner = await ctx.db.get(mate.ownerId);
        owners.set(mate.ownerId, owner?.firstName?.trim() || owner?.lastName?.trim() || owner?.email || "");
      }
      found.push({
        principalId: agentPrincipal(organizationId, mate._id),
        name: mate.name,
        ownerName: owners.get(mate.ownerId) ?? "",
        yours: mate.ownerId === user._id,
        look: {
          ...(mate.color ? { color: mate.color } : {}),
          ...(mate.texture ? { texture: mate.texture } : {}),
          shape: shapeOf(mate),
          avatar: await avatarOf(ctx, mate),
        },
      });
    }
    return found.sort((a, b) => a.name.localeCompare(b.name)).slice(0, PEOPLE_LIMIT);
  },
});

/** Whether an admin keeps every mate in the org findable by its owner only, for a settings page. */
export const discoveryLocked = query({
  args: { organizationId: v.id("organizations") },
  handler: async (ctx, { organizationId }): Promise<boolean> => {
    if (!(await activeMember(ctx, organizationId))) return false;
    return !!(await ctx.db.get(organizationId))?.mateDiscoveryOwnerOnly;
  },
});

/** The calling mate, from its id: trusted code names it, the owner comes from its row. */
async function callingMate(ctx: MutationCtx, mateId: Id<"mates">): Promise<Doc<"mates">> {
  const mate = await ctx.db.get(mateId);
  if (!mate) throw new ConvexError("Mate not found");
  requireAllowed(mate);
  return mate;
}

/**
 * Refuses a mate's lookup once it has made its hourly allowance. Its
 * lookups are its directory events in the last hour, each type counted on
 * its own from the sender-type index and never past the allowance, so the
 * read stays small however much else the mate sent in that hour.
 */
async function requireDiscoveryAllowance(ctx: MutationCtx, senderId: PrincipalId, now: number): Promise<void> {
  let used = 0;
  for (const type of ["directory.find", "directory.denied"] as const) {
    const recent = await ctx.db
      .query("mateChannelEvents")
      .withIndex("by_sender_type_time", (q) => q.eq("senderId", senderId).eq("type", type).gt("createdAt", now - HOUR_MS))
      .take(LIMITS.DISCOVERY_QUERIES_PER_AGENT_PER_HOUR);
    used += recent.length;
  }
  if (used >= LIMITS.DISCOVERY_QUERIES_PER_AGENT_PER_HOUR) {
    throw new ConvexError(
      `Too many directory lookups: a mate may make ${LIMITS.DISCOVERY_QUERIES_PER_AGENT_PER_HOUR} an hour. Try again later.`,
    );
  }
}

async function recordLookup(
  ctx: MutationCtx,
  mate: Doc<"mates">,
  type: "directory.find" | "directory.denied",
  fields: { body?: string; targetId?: string; reason?: string },
  now: number,
): Promise<void> {
  const attrs = {
    ...(fields.targetId !== undefined ? { targetId: fields.targetId } : {}),
    ...(fields.reason !== undefined ? { reason: fields.reason } : {}),
  };
  await ctx.db.insert("mateChannelEvents", {
    organizationId: mate.organizationId,
    seq: 0,
    type,
    senderId: agentPrincipal(mate.organizationId, mate._id),
    senderKind: "agent",
    ...(fields.body !== undefined ? { body: fields.body } : {}),
    ...(Object.keys(attrs).length > 0 ? { attrs } : {}),
    createdAt: now,
  });
}

/**
 * A mate's search (find_agents), for Flue. Public cards only, never the
 * mate itself; its siblings always come back, whatever their setting.
 */
export const findForAgent = mutation({
  args: { secret: v.string(), mateId: v.id("mates"), ...queryArgs },
  handler: async (ctx, { secret, mateId, ...q }): Promise<PublicCard[]> => {
    requireServerSecret(secret);
    const mate = await callingMate(ctx, mateId);
    const now = Date.now();
    await requireDiscoveryAllowance(ctx, agentPrincipal(mate.organizationId, mate._id), now);
    const cards = await search(ctx, { organizationId: mate.organizationId, ownerId: mate.ownerId }, q, mate._id);
    await recordLookup(ctx, mate, "directory.find", { body: JSON.stringify(normalizeQuery(q)) }, now);
    return cards;
  },
});

/** The longest target id an audit event keeps of what a mate asked for. */
const AUDIT_TARGET_MAX = 200;

/**
 * A mate's look at one card, by the agent id a find returned. A mate it
 * cannot reach and a mate that does not exist get the same answer, null,
 * and the same `directory.denied` event, so the answer never says which.
 */
export const getCardForAgent = mutation({
  args: { secret: v.string(), mateId: v.id("mates"), agentId: v.string() },
  handler: async (ctx, { secret, mateId, agentId }): Promise<PublicCard | ExtendedCard | null> => {
    requireServerSecret(secret);
    const mate = await callingMate(ctx, mateId);
    const now = Date.now();
    await requireDiscoveryAllowance(ctx, agentPrincipal(mate.organizationId, mate._id), now);
    const caller = { organizationId: mate.organizationId, ownerId: mate.ownerId };
    const targetId = agentId.slice(0, AUDIT_TARGET_MAX);
    const parsed = parsePrincipal(agentId);
    const targetMateId =
      parsed?.kind === "agent" && parsed.organizationId === mate.organizationId ? ctx.db.normalizeId("mates", parsed.mateId) : null;
    const reached = targetMateId ? await reachableMate(ctx, caller, targetMateId) : null;
    if (!reached) {
      await recordLookup(ctx, mate, "directory.denied", { targetId, reason: "unreachable" }, now);
      return null;
    }
    await recordLookup(ctx, mate, "directory.find", { targetId }, now);
    return await cardFor(ctx, caller, reached);
  },
});

/**
 * The owner sets who can find their mate. Lowering it to "owner" stops new
 * channels with it but takes it out of none it is in. "org" is refused
 * while an admin keeps the org's mates owner-only.
 */
export const setDiscoverable = mutation({
  args: { mateId: v.id("mates"), discoverable: v.union(v.literal("owner"), v.literal("org")) },
  handler: async (ctx, { mateId, discoverable }) => {
    const owned = await ownedMate(ctx, mateId);
    if (!owned) throw new ConvexError("Not authorized");
    if (discoverable === "org") {
      const organization = await ctx.db.get(owned.mate.organizationId);
      if (organization?.mateDiscoveryOwnerOnly) {
        throw new ConvexError("An admin has made every mate in this organization findable by its owner only");
      }
    }
    await ctx.db.patch(mateId, { discoverable });
  },
});

const skillInput = v.object({
  id: v.string(),
  name: v.string(),
  description: v.optional(v.string()),
  tags: v.array(v.string()),
});

type SkillInput = { id: string; name: string; description?: string; tags: string[] };

const SKILL_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/**
 * A card as it will be stored: text trimmed and bounded, tags lowercase
 * and unique, skill ids unique (ignoring case). An empty description
 * clears it. Throws a ConvexError naming the first problem.
 */
export function normalizeCard(card: { description?: string; skills?: SkillInput[] }): {
  description?: string;
  skills?: Doc<"mates">["skills"];
} {
  const out: { description?: string; skills?: Doc<"mates">["skills"] } = {};
  if (card.description !== undefined) {
    const description = card.description.trim();
    if (description.length > CARD_LIMITS.DESCRIPTION) {
      throw new ConvexError(`A description is at most ${CARD_LIMITS.DESCRIPTION} characters`);
    }
    out.description = description;
  }
  if (card.skills !== undefined) {
    if (card.skills.length > CARD_LIMITS.SKILLS) throw new ConvexError(`A mate has at most ${CARD_LIMITS.SKILLS} skills`);
    const ids = new Set<string>();
    out.skills = card.skills.map((skill) => {
      const id = skill.id.trim();
      const name = skill.name.trim();
      const description = skill.description?.trim() ?? "";
      if (!id || id.length > CARD_LIMITS.SKILL_ID || !SKILL_ID.test(id)) {
        throw new ConvexError(
          `A skill id is 1 to ${CARD_LIMITS.SKILL_ID} letters, digits, dots, dashes or underscores: "${id}" is not`,
        );
      }
      if (ids.has(id.toLowerCase())) throw new ConvexError(`Two skills have the id "${id}"`);
      ids.add(id.toLowerCase());
      if (!name || name.length > CARD_LIMITS.SKILL_NAME) {
        throw new ConvexError(`A skill's name is 1 to ${CARD_LIMITS.SKILL_NAME} characters`);
      }
      if (description.length > CARD_LIMITS.SKILL_DESCRIPTION) {
        throw new ConvexError(`A skill's description is at most ${CARD_LIMITS.SKILL_DESCRIPTION} characters`);
      }
      const tags = [...new Set(skill.tags.map(normalizeTag).filter(Boolean))];
      if (tags.length > CARD_LIMITS.TAGS_PER_SKILL) {
        throw new ConvexError(`A skill has at most ${CARD_LIMITS.TAGS_PER_SKILL} tags`);
      }
      const long = tags.find((tag) => tag.length > CARD_LIMITS.TAG);
      if (long) throw new ConvexError(`A tag is at most ${CARD_LIMITS.TAG} characters: "${long}" is not`);
      return { id, name, ...(description ? { description } : {}), tags };
    });
  }
  return out;
}

/** The owner sets their mate's card: what it is for, and the skills others search by. */
export const setCard = mutation({
  args: { mateId: v.id("mates"), description: v.optional(v.string()), skills: v.optional(v.array(skillInput)) },
  handler: async (ctx, { mateId, description, skills }) => {
    const owned = await ownedMate(ctx, mateId);
    if (!owned) throw new ConvexError("Not authorized");
    const card = normalizeCard({ description, skills });
    await ctx.db.patch(mateId, {
      ...(card.description !== undefined ? { description: card.description || undefined } : {}),
      ...(card.skills !== undefined ? { skills: card.skills } : {}),
    });
  },
});

/**
 * An admin makes every mate in the org findable by its owner and siblings
 * only, whatever each is set to, or lifts that. The mates keep their
 * own settings, which apply again once it is lifted.
 */
export const setOrgDiscoveryOwnerOnly = mutation({
  args: { organizationId: v.id("organizations"), ownerOnly: v.boolean() },
  handler: async (ctx, { organizationId, ownerOnly }) => {
    await requireOrganizationAdmin(ctx, organizationId);
    await ctx.db.patch(organizationId, { mateDiscoveryOwnerOnly: ownerOnly || undefined });
  },
});
