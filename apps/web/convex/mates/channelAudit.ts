import { ConvexError, v } from "convex/values";
import { query, type QueryCtx } from "../_generated/server";
import type { Doc, Id } from "../_generated/dataModel";
import { requireOrganizationAdmin } from "../lib/auth";
import { canonicalScope, dataScopes, agentPrincipal, parsePrincipal, userPrincipal, type Audience, type Level, type PrincipalId, type Scope } from "../lib/mateChannels";
import { defaultLevel } from "../lib/matePolicy";
import { activeMember } from "./index";

// The audit views: the event log read back
// for people. An owner sees what their mates did - shares, approvals,
// refusals, reports - and their own answers to approval requests; an org
// admin sees every channel and every event in the org, and the settings
// they hold (the owner-only switch, the policy floors).
//
// Nothing here reads a whole stream. Every list is a page, newest first,
// from an index, and a page stops after SCAN_MAX rows whether or not it
// filled: filters by kind run on the rows read, so a page can come back
// short (even empty) with a cursor to go on from. The cursor names the
// last row a page has fully covered, as (index key, _creationTime), so
// rows that share a key (a mutation writes several in the same
// millisecond) are neither skipped nor repeated.

/** Rows one page reads at most, across all the streams it merges. */
const SCAN_MAX = 1000;
const PAGE_DEFAULT = 25;
const PAGE_MAX = 50;
/** A person's mates an owner view reads; far more than anyone has. */
const MATES_MAX = 40;
/** Members counted per channel in the admin list; past it the list says "more". */
const MEMBER_COUNT_MAX = 100;
/** Members a direct channel is named after, as the person's own list names it (channels.ts). */
const DIRECT_NAMED_MAX = 6;
/** How much of an event's body a list shows. */
const BODY_PREVIEW = 280;

/**
 * What a list filters by: groups of event types, named for what a person
 * looks for. An owner's view has every kind but messages, which live in
 * the channels themselves; an admin's has them all.
 */
export const AUDIT_KINDS = {
  share: ["channel.share"],
  approval: ["channel.approval"],
  refusal: ["directory.denied", "dispatch.denied"],
  report: ["channel.report", "channel.notify"],
  membership: ["channel.member", "channel.invite"],
  lookup: ["directory.find"],
  policy: ["channel.policy"],
  message: ["channel.message"],
} as const;

export type AuditKind = keyof typeof AUDIT_KINDS;

const ALL_KINDS = Object.keys(AUDIT_KINDS) as AuditKind[];
const OWNER_KINDS: readonly AuditKind[] = ALL_KINDS.filter((kind) => kind !== "message");

const kindValidator = v.union(...ALL_KINDS.map((kind) => v.literal(kind)));
const cursorValidator = v.object({ at: v.number(), tie: v.number() });

/** Where a page ended: the index key of the last row it covered, and its _creationTime. */
export type AuditCursor = { at: number; tie: number };

function kindOf(type: string): AuditKind | null {
  for (const kind of ALL_KINDS) {
    if ((AUDIT_KINDS[kind] as readonly string[]).includes(type)) return kind;
  }
  return null;
}

function typesFor(kinds: readonly AuditKind[] | undefined, allowed: readonly AuditKind[]): Set<string> {
  const chosen = kinds && kinds.length ? kinds.filter((kind) => allowed.includes(kind)) : allowed;
  return new Set(chosen.flatMap((kind) => AUDIT_KINDS[kind]));
}

function pageSize(limit: number | undefined): number {
  return Math.max(1, Math.min(PAGE_MAX, Math.floor(limit ?? PAGE_DEFAULT)));
}

// --- Paging ---

const compare = (a: AuditCursor, b: AuditCursor) => a.at - b.at || a.tie - b.tie;

/** One index stream, newest first from the cursor's key down, and how to place a row in it. */
interface Stream<T extends { _creationTime: number }> {
  rows: AsyncIterable<T>;
  key: (row: T) => number;
}

/**
 * Reads one stream from just below the cursor: rows sharing the cursor's
 * key at or above its tie were on an earlier page. Stops at `limit`
 * matches or `budget` rows read. `frontier` is the last row read, or null
 * when the stream ran out: everything at or above it has been seen.
 */
async function scan<T extends { _creationTime: number }>(
  stream: Stream<T>,
  cursor: AuditCursor | undefined,
  accept: (row: T) => boolean,
  limit: number,
  budget: number,
): Promise<{ matches: T[]; frontier: AuditCursor | null }> {
  const matches: T[] = [];
  let read = 0;
  for await (const row of stream.rows) {
    read++;
    const at = { at: stream.key(row), tie: row._creationTime };
    if (cursor && compare(at, cursor) >= 0) {
      if (read >= budget) return { matches, frontier: cursor };
      continue;
    }
    if (accept(row)) matches.push(row);
    if (matches.length >= limit || read >= budget) return { matches, frontier: at };
  }
  return { matches, frontier: null };
}

/**
 * A page merged from several streams, newest first. A row is on the page
 * only once every stream has read down to it, so the newest frontier of
 * the streams that stopped early bounds the page and becomes the cursor
 * unless the page fills before it. A null cursor means nothing is left.
 */
async function mergedPage<T extends { _creationTime: number }>(
  streams: Stream<T>[],
  cursor: AuditCursor | undefined,
  accept: (row: T) => boolean,
  limit: number,
): Promise<{ rows: T[]; cursor: AuditCursor | null }> {
  if (streams.length === 0) return { rows: [], cursor: null };
  const budget = Math.max(limit, Math.floor(SCAN_MAX / streams.length));
  const placed: { row: T; at: AuditCursor }[] = [];
  let bound: AuditCursor | null = null;
  for (const stream of streams) {
    const { matches, frontier } = await scan(stream, cursor, accept, limit, budget);
    for (const row of matches) placed.push({ row, at: { at: stream.key(row), tie: row._creationTime } });
    if (frontier && (!bound || compare(frontier, bound) > 0)) bound = frontier;
  }
  const covered = placed.filter((p) => !bound || compare(p.at, bound) >= 0).sort((a, b) => compare(b.at, a.at));
  if (covered.length > limit) return { rows: covered.slice(0, limit).map((p) => p.row), cursor: covered[limit - 1].at };
  return { rows: covered.map((p) => p.row), cursor: bound };
}

type Event = Doc<"mateChannelEvents">;

function bySender(ctx: QueryCtx, senderId: PrincipalId, cursor: AuditCursor | undefined): Stream<Event> {
  return {
    rows: ctx.db
      .query("mateChannelEvents")
      .withIndex("by_sender_time", (q) => (cursor ? q.eq("senderId", senderId).lte("createdAt", cursor.at) : q.eq("senderId", senderId)))
      .order("desc"),
    key: (row) => row.createdAt,
  };
}

function byOrg(ctx: QueryCtx, organizationId: Id<"organizations">, cursor: AuditCursor | undefined): Stream<Event> {
  return {
    rows: ctx.db
      .query("mateChannelEvents")
      .withIndex("by_org_time", (q) =>
        cursor ? q.eq("organizationId", organizationId).lte("createdAt", cursor.at) : q.eq("organizationId", organizationId),
      )
      .order("desc"),
    key: (row) => row.createdAt,
  };
}

/** A channel's events by seq: the one order that is exact inside a channel. */
function byChannel(ctx: QueryCtx, channelId: Id<"mateChannels">, cursor: AuditCursor | undefined): Stream<Event> {
  return {
    rows: ctx.db
      .query("mateChannelEvents")
      .withIndex("by_channel_seq", (q) => (cursor ? q.eq("channelId", channelId).lte("seq", cursor.at) : q.eq("channelId", channelId)))
      .order("desc"),
    key: (row) => row.seq,
  };
}

// --- Shaping ---

/** A principal as a list shows it. Unknown ids (a denial keeps what was asked for) keep their text. */
export interface AuditPrincipal {
  id: string;
  kind: "user" | "agent" | null;
  name: string;
  /** For a mate, whose it is. */
  ownerName: string | null;
}

export interface AuditEntry {
  id: Id<"mateChannelEvents">;
  type: string;
  kind: AuditKind | null;
  at: number;
  /** `others` names a direct channel: who is in it, the reader aside. */
  channel: { id: Id<"mateChannels">; name: string | null; type: Doc<"mateChannels">["type"]; others: string[] } | null;
  sender: AuditPrincipal;
  target: AuditPrincipal | null;
  scope: string | null;
  level: string | null;
  reason: string | null;
  /** A share from use_ability: which ability. */
  ability: string | null;
  body: string | null;
}

/** A page of an owner's view: their mates (for the filter) and what they did. */
export interface OwnerLogPage {
  mates: { mateId: Id<"mates">; name: string }[];
  entries: AuditEntry[];
  cursor: AuditCursor | null;
}

export interface AuditLogPage {
  entries: AuditEntry[];
  cursor: AuditCursor | null;
}

/** A channel as an admin's list shows it. */
export interface AuditChannel {
  channelId: Id<"mateChannels">;
  type: Doc<"mateChannels">["type"];
  name: string | null;
  /** Who a direct channel is with, which names it; empty for a named one. */
  others: string[];
  purpose: string | null;
  createdBy: AuditPrincipal;
  chargeTo: AuditPrincipal;
  members: number;
  moreMembers: boolean;
  agents: number;
  events: number;
  createdAt: number;
}

export interface AuditChannelPage {
  channels: AuditChannel[];
  cursor: AuditCursor | null;
}

/** One cell of the floors: the admin's level (null for none), and what applies when nobody has chosen. */
export interface AuditFloor {
  scope: Scope;
  audience: Audience;
  floor: Level | null;
  default: Level;
}

export interface AuditSettings {
  ownerOnly: boolean;
  floors: AuditFloor[];
}

export interface AuditMate {
  mateId: Id<"mates">;
  name: string;
  ownerName: string;
  discoverable: "owner" | "org";
}

/**
 * Names and channels looked up once per page: a principal as a list shows
 * it, who a direct channel is with (`reader` left out), and an event.
 */
function namer(ctx: QueryCtx, organizationId: Id<"organizations">, reader?: PrincipalId) {
  const users = new Map<string, Doc<"users"> | null>();
  const mates = new Map<string, Doc<"mates"> | null>();
  const channels = new Map<string, Doc<"mateChannels"> | null>();
  const others = new Map<string, Promise<string[]>>();

  const userName = async (userId: Id<"users">): Promise<string> => {
    if (!users.has(userId)) users.set(userId, await ctx.db.get(userId));
    const user = users.get(userId);
    return [user?.firstName, user?.lastName].filter(Boolean).join(" ").trim() || user?.email || "Someone";
  };

  const principal = async (id: string): Promise<AuditPrincipal> => {
    const parsed = parsePrincipal(id);
    if (!parsed || parsed.organizationId !== organizationId) return { id, kind: null, name: id, ownerName: null };
    if (parsed.kind === "user") {
      const userId = ctx.db.normalizeId("users", parsed.userId);
      return { id, kind: "user", name: userId ? await userName(userId) : "Someone", ownerName: null };
    }
    const mateId = ctx.db.normalizeId("mates", parsed.mateId);
    if (mateId && !mates.has(mateId)) mates.set(mateId, await ctx.db.get(mateId));
    const mate = mateId ? mates.get(mateId) : null;
    if (!mate || mate.organizationId !== organizationId) return { id, kind: "agent", name: "A mate", ownerName: null };
    return { id, kind: "agent", name: mate.name, ownerName: await userName(mate.ownerId) };
  };

  // A direct channel has no name: it is called after who is in it, the way
  // the person's own list calls it.
  const othersIn = (channel: Doc<"mateChannels">): Promise<string[]> => {
    if (channel.type !== "direct") return Promise.resolve([]);
    let names = others.get(channel._id);
    if (!names) {
      names = (async () => {
        const rows = await ctx.db
          .query("mateChannelMembers")
          .withIndex("by_channel", (q) => q.eq("channelId", channel._id))
          .take(DIRECT_NAMED_MAX + 1);
        const named = rows.filter((row) => row.principalId !== reader).slice(0, DIRECT_NAMED_MAX);
        return (await Promise.all(named.map(async (row) => (await principal(row.principalId)).name))).filter(Boolean);
      })();
      others.set(channel._id, names);
    }
    return names;
  };

  const entry = async (row: Event): Promise<AuditEntry> => {
    let channel: Doc<"mateChannels"> | null = null;
    if (row.channelId) {
      if (!channels.has(row.channelId)) channels.set(row.channelId, await ctx.db.get(row.channelId));
      channel = channels.get(row.channelId) ?? null;
    }
    const targetId = row.attrs?.targetId;
    return {
      id: row._id,
      type: row.type,
      kind: kindOf(row.type),
      at: row.createdAt,
      channel: channel ? { id: channel._id, name: channel.name ?? null, type: channel.type, others: await othersIn(channel) } : null,
      sender: await principal(row.senderId),
      target: targetId ? await principal(targetId) : null,
      scope: row.attrs?.scope ?? null,
      level: row.attrs?.level ?? null,
      reason: row.attrs?.reason ?? null,
      ability: row.attrs?.ability ?? null,
      body: row.body === undefined ? null : row.body.length > BODY_PREVIEW ? `${row.body.slice(0, BODY_PREVIEW)}...` : row.body,
    };
  };

  return { principal, othersIn, entry };
}

async function signedInMates(ctx: QueryCtx, organizationId: Id<"organizations">, ownerId: Id<"users">): Promise<Doc<"mates">[]> {
  return await ctx.db
    .query("mates")
    .withIndex("by_org_owner", (q) => q.eq("organizationId", organizationId).eq("ownerId", ownerId))
    .take(MATES_MAX);
}

const pageArgs = {
  organizationId: v.id("organizations"),
  mateId: v.optional(v.id("mates")),
  kinds: v.optional(v.array(kindValidator)),
  cursor: v.optional(cursorValidator),
  limit: v.optional(v.number()),
};

// --- For an owner ---

/**
 * What the signed-in person's mates did, newest first: every event one of
 * them sent (a share and who it went to, an approval asked for or expired,
 * a refusal it met, a report back, a lookup, a channel it opened), and the
 * person's own answers to approval requests. One mate with `mateId`; the
 * person's answers name no mate, so they are left out then. Null for a
 * non-member; a mate that is not theirs is refused.
 */
export const ownerLog = query({
  args: pageArgs,
  handler: async (ctx, { organizationId, mateId, kinds, cursor, limit }): Promise<OwnerLogPage | null> => {
    const user = await activeMember(ctx, organizationId);
    if (!user) return null;
    const mates = await signedInMates(ctx, organizationId, user._id);
    if (mateId && !mates.some((mate) => mate._id === mateId)) throw new ConvexError("Not authorized");
    const types = typesFor(kinds, OWNER_KINDS);
    const me = userPrincipal(organizationId, user._id);
    const streams = (mateId ? mates.filter((mate) => mate._id === mateId) : mates).map((mate) =>
      bySender(ctx, agentPrincipal(organizationId, mate._id), cursor),
    );
    // The person's own decisions on their mates' requests (approvals.ts decide).
    if (!mateId && types.has("channel.approval")) streams.push(bySender(ctx, me, cursor));
    const page = await mergedPage(
      streams,
      cursor,
      (row) => types.has(row.type) && (row.senderId !== me || row.type === "channel.approval"),
      pageSize(limit),
    );
    const names = namer(ctx, organizationId, me);
    return {
      mates: mates.map((mate) => ({ mateId: mate._id, name: mate.name })),
      entries: await Promise.all(page.rows.map(names.entry)),
      cursor: page.cursor,
    };
  },
});

// --- For an org admin ---

/**
 * The org's whole log, newest first, for an admin: every event, inside a
 * channel or not. `channelId` narrows it to one channel (in seq order),
 * `mateId` to what one mate sent, `kinds` to some kinds.
 */
export const adminLog = query({
  args: { ...pageArgs, channelId: v.optional(v.id("mateChannels")) },
  handler: async (ctx, { organizationId, mateId, channelId, kinds, cursor, limit }): Promise<AuditLogPage> => {
    await requireOrganizationAdmin(ctx, organizationId);
    const types = typesFor(kinds, ALL_KINDS);
    let senderId: PrincipalId | null = null;
    if (mateId) {
      const mate = await ctx.db.get(mateId);
      if (!mate || mate.organizationId !== organizationId) throw new ConvexError("Mate not found");
      senderId = agentPrincipal(organizationId, mate._id);
    }
    let stream: Stream<Event>;
    if (channelId) {
      const channel = await ctx.db.get(channelId);
      if (!channel || channel.organizationId !== organizationId) throw new ConvexError("Channel not found");
      stream = byChannel(ctx, channelId, cursor);
    } else if (senderId) {
      stream = bySender(ctx, senderId, cursor);
    } else {
      stream = byOrg(ctx, organizationId, cursor);
    }
    const page = await mergedPage(
      [stream],
      cursor,
      (row) => row.organizationId === organizationId && types.has(row.type) && (!senderId || row.senderId === senderId),
      pageSize(limit),
    );
    const names = namer(ctx, organizationId);
    return { entries: await Promise.all(page.rows.map(names.entry)), cursor: page.cursor };
  },
});

const CHANNEL_TYPES: readonly Doc<"mateChannels">["type"][] = ["public", "private", "direct"];

/**
 * Every channel in the org for an admin, private and direct ones included,
 * newest first: who opened it, who pays for it, how many are in it, how
 * long its log is. `type` narrows it to one type.
 */
export const adminChannels = query({
  args: {
    organizationId: v.id("organizations"),
    type: v.optional(v.union(v.literal("public"), v.literal("private"), v.literal("direct"))),
    cursor: v.optional(cursorValidator),
    limit: v.optional(v.number()),
  },
  handler: async (ctx, { organizationId, type, cursor, limit }): Promise<AuditChannelPage> => {
    await requireOrganizationAdmin(ctx, organizationId);
    const streams: Stream<Doc<"mateChannels">>[] = (type ? [type] : CHANNEL_TYPES).map((t) => ({
      rows: ctx.db
        .query("mateChannels")
        .withIndex("by_org_type", (q) =>
          cursor
            ? q.eq("organizationId", organizationId).eq("type", t).lte("_creationTime", cursor.at)
            : q.eq("organizationId", organizationId).eq("type", t),
        )
        .order("desc"),
      key: (row) => row._creationTime,
    }));
    const page = await mergedPage(streams, cursor, () => true, pageSize(limit));
    const names = namer(ctx, organizationId);
    const channels = await Promise.all(
      page.rows.map(async (channel) => {
        const members = await ctx.db
          .query("mateChannelMembers")
          .withIndex("by_channel", (q) => q.eq("channelId", channel._id))
          .take(MEMBER_COUNT_MAX + 1);
        return {
          channelId: channel._id,
          type: channel.type,
          name: channel.name ?? null,
          others: await names.othersIn(channel),
          purpose: channel.purpose ?? null,
          createdBy: await names.principal(channel.createdBy),
          chargeTo: await names.principal(channel.chargeTo),
          members: Math.min(members.length, MEMBER_COUNT_MAX),
          moreMembers: members.length > MEMBER_COUNT_MAX,
          agents: members.filter((m) => m.kind === "agent").length,
          events: channel.lastSeq,
          createdAt: channel.createdAt,
        };
      }),
    );
    return { channels, cursor: page.cursor };
  },
});

const AUDIENCES: readonly Audience[] = ["owner", "org_member"];

/**
 * What an admin has set for the org's mates: whether every mate is
 * findable by its owner only, and the policy floor in every scope x
 * audience cell, with the level that applies there when nobody has chosen.
 */
export const adminSettings = query({
  args: { organizationId: v.id("organizations") },
  handler: async (ctx, { organizationId }): Promise<AuditSettings> => {
    const { organization } = await requireOrganizationAdmin(ctx, organizationId);
    // Floors are the rows with no user: one per cell at most.
    const rows = await ctx.db
      .query("mateSharingPolicies")
      .withIndex("by_org_user", (q) => q.eq("organizationId", organizationId).eq("userId", undefined))
      .take(dataScopes().length * AUDIENCES.length * 4);
    const floors: AuditFloor[] = [];
    for (const scope of dataScopes()) {
      for (const audience of AUDIENCES) {
        const row = rows.find((r) => r.mateId === undefined && canonicalScope(r.scope) === scope && r.audience === audience);
        floors.push({ scope, audience, floor: row?.level ?? null, default: defaultLevel(scope, audience) });
      }
    }
    return { ownerOnly: organization.mateDiscoveryOwnerOnly === true, floors };
  },
});

/** The org's mates and their owners, for an admin's filter. */
export const adminMates = query({
  args: { organizationId: v.id("organizations") },
  handler: async (ctx, { organizationId }): Promise<AuditMate[]> => {
    await requireOrganizationAdmin(ctx, organizationId);
    const mates = await ctx.db
      .query("mates")
      .withIndex("by_org", (q) => q.eq("organizationId", organizationId))
      .take(PAGE_MAX * 10);
    const names = namer(ctx, organizationId);
    return await Promise.all(
      mates.map(async (mate) => {
        const named = await names.principal(agentPrincipal(organizationId, mate._id));
        return { mateId: mate._id, name: mate.name, ownerName: named.ownerName ?? "", discoverable: mate.discoverable ?? "owner" };
      }),
    );
  },
});
