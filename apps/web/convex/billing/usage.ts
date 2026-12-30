import { paginationOptsValidator } from "convex/server";
import { v } from "convex/values";
import { query, type QueryCtx } from "../_generated/server";
import type { Doc, Id } from "../_generated/dataModel";
import { activeMember } from "../mates/index";
import { shapeOf } from "../lib/agentLooks";
import { costSite } from "../lib/ai/costSites";
import { avatarOf } from "../lib/mateAvatar";
import { UNMETERED_SITES, creditsFromMicros, isMeteredSite } from "./credits";

// What an organization's admins see of their own AI usage: the ledger's
// rows for the organization, read in credits and named by person, kind
// and site, never by provider payload. These are the ledger's only reads
// from a page; they are scoped by membership.
//
// `timeline` is ninety days of credits per kind per day, read once on
// `by_org_time`; the page shows the last seven, thirty or ninety. `events`
// pages the rows of whichever it shows. Both are aggregates or pages,
// never the whole table.

/** The ledger's cost categories, folded into the few kinds a person thinks in. */
const KIND: Record<string, string> = {
  Mates: "Mates",
  Generation: "Content",
  Research: "Research",
};

const DAY = 24 * 60 * 60 * 1000;
/** How far back the timeline reaches. */
const TIMELINE_DAYS = 90;
/** The most rows the timeline reads; past this it says it was cut short. */
const TIMELINE_LIMIT = 10_000;

export const kindOf = (costCategory: string) => KIND[costCategory] ?? "Other";

/** The cost categories that fold into one kind, for a table filter. */
const categoriesOf = (kind: string) =>
  Object.entries(KIND).filter(([, k]) => k === kind).map(([category]) => category);

async function requireOrgAdmin(ctx: QueryCtx, organizationId: Id<"organizations">) {
  const user = await activeMember(ctx, organizationId);
  if (!user) return null;
  const membership = await ctx.db
    .query("memberships")
    .withIndex("by_org_user", (q) => q.eq("orgId", organizationId).eq("userId", user._id))
    .unique();
  if (!membership || !["owner", "admin"].includes(membership.role)) return null;
  return user;
}

const personName = (user: Doc<"users"> | null) =>
  [user?.firstName, user?.lastName].filter(Boolean).join(" ").trim() || user?.email || "Someone";

/** A name for the thing a row was about, when its table has one. */
async function subjectLabel(ctx: QueryCtx, event: Doc<"aiCostEvents">): Promise<string | null> {
  const { subjectType, subjectId } = event;
  if (!subjectType || !subjectId) return null;
  switch (subjectType) {
    case "mate": {
      const id = ctx.db.normalizeId("mates", subjectId);
      const mate = id ? await ctx.db.get(id) : null;
      return mate?.name ?? null;
    }
    default:
      return null;
  }
}

/**
 * Who is reading usage, and whose. The account's whole usage is its
 * admins' (it shows what each person spent). With `mine`, any active
 * member reads their own rows and no one else's: `userId` is theirs, and
 * the queries below filter by it whatever else was asked. Null means the
 * caller may read nothing.
 */
async function usageReader(
  ctx: QueryCtx,
  organizationId: Id<"organizations">,
  mine: boolean | undefined,
): Promise<{ userId: Id<"users"> | null } | null> {
  if (!mine) return (await requireOrgAdmin(ctx, organizationId)) ? { userId: null } : null;
  const user = await activeMember(ctx, organizationId);
  return user ? { userId: user._id } : null;
}

/**
 * Ninety days of credits per kind per day, every day present so quiet
 * ones read as gaps, plus who spent in them. Admins only; anyone else
 * gets null.
 */
export const timeline = query({
  args: { organizationId: v.id("organizations"), mine: v.optional(v.boolean()) },
  handler: async (ctx, { organizationId, mine }) => {
    const only = await usageReader(ctx, organizationId, mine);
    if (only === null) return null;
    const now = Date.now();
    const startAt = now - TIMELINE_DAYS * DAY;
    const rows = await ctx.db
      .query("aiCostEvents")
      .withIndex("by_org_time", (q) => q.eq("organizationId", organizationId).gte("occurredAt", startAt))
      .order("desc")
      .take(TIMELINE_LIMIT);
    // A person's own usage is the same window, their rows only.
    const counted = only.userId ? rows.filter((e) => e.userId === only.userId) : rows;

    const byDay = new Map<number, Map<string, number>>();
    const kindTotals = new Map<string, number>();
    const spenders = new Set<Id<"users">>();
    for (const e of counted) {
      if (!e.costMicros || e.costMicros <= 0 || !isMeteredSite(e.siteKey)) continue;
      const credits = creditsFromMicros(e.costMicros);
      const kind = kindOf(e.costCategory);
      kindTotals.set(kind, (kindTotals.get(kind) ?? 0) + credits);
      if (e.userId) spenders.add(e.userId);
      const day = Math.floor(e.occurredAt / DAY) * DAY;
      const kinds = byDay.get(day) ?? new Map<string, number>();
      kinds.set(kind, (kinds.get(kind) ?? 0) + credits);
      byDay.set(day, kinds);
    }
    const firstDay = Math.floor(startAt / DAY) * DAY;
    const lastDay = Math.floor(now / DAY) * DAY;
    const days: { day: number; kinds: Record<string, number> }[] = [];
    for (let day = firstDay; day <= lastDay; day += DAY) {
      days.push({ day, kinds: Object.fromEntries(byDay.get(day) ?? []) });
    }
    const people = await Promise.all(
      [...spenders].map(async (userId) => ({ userId, name: personName(await ctx.db.get(userId)) })),
    );
    return {
      days,
      kinds: [...kindTotals.entries()].sort((a, b) => b[1] - a[1]).map(([kind]) => kind),
      people: people.sort((a, b) => a.name.localeCompare(b.name)),
      // The oldest row read, when the window held more than was read.
      truncatedAt: rows.length === TIMELINE_LIMIT ? rows[rows.length - 1].occurredAt : null,
    };
  },
});

/**
 * A window's credits summed three ways, for the organization's admins:
 * by kind, by person and by mate. A row a mate ran (its subject is the
 * mate) counts as the agent's; every other row with a person on it counts
 * as that person's own. A person's total is both: what they spent
 * themselves and what their mates spent for them.
 */
export const breakdown = query({
  args: { organizationId: v.id("organizations"), startAt: v.number(), endAt: v.number() },
  handler: async (ctx, { organizationId, startAt, endAt }) => {
    if (!(await requireOrgAdmin(ctx, organizationId))) return null;
    const rows = await ctx.db
      .query("aiCostEvents")
      .withIndex("by_org_time", (q) => q.eq("organizationId", organizationId).gte("occurredAt", startAt).lt("occurredAt", endAt))
      .order("desc")
      .take(TIMELINE_LIMIT);

    let total = 0;
    let humans = 0;
    let agents = 0;
    const kinds = new Map<string, number>();
    const people = new Map<Id<"users">, { own: number; viaMates: number }>();
    const mates = new Map<string, { credits: number; ownerId: Id<"users"> | null }>();
    for (const e of rows) {
      if (!e.costMicros || e.costMicros <= 0 || !isMeteredSite(e.siteKey)) continue;
      const credits = creditsFromMicros(e.costMicros);
      total += credits;
      const kind = kindOf(e.costCategory);
      kinds.set(kind, (kinds.get(kind) ?? 0) + credits);
      const byMate = e.subjectType === "mate" && !!e.subjectId;
      if (byMate) {
        agents += credits;
        const mate = mates.get(e.subjectId!) ?? { credits: 0, ownerId: e.userId ?? null };
        mate.credits += credits;
        mates.set(e.subjectId!, mate);
      } else if (e.userId) {
        humans += credits;
      }
      if (e.userId) {
        const person = people.get(e.userId) ?? { own: 0, viaMates: 0 };
        if (byMate) person.viaMates += credits;
        else person.own += credits;
        people.set(e.userId, person);
      }
    }

    const users = new Map<string, Doc<"users"> | null>();
    const user = async (id: Id<"users">) => {
      if (!users.has(id)) users.set(id, await ctx.db.get(id));
      return users.get(id) ?? null;
    };
    const namedPeople = await Promise.all(
      [...people.entries()].map(async ([userId, spent]) => {
        const doc = await user(userId);
        // The mates this person has now, whether or not they spent.
        const owned = await ctx.db
          .query("mates")
          .withIndex("by_org_owner", (q) => q.eq("organizationId", organizationId).eq("ownerId", userId))
          .collect();
        return {
          userId,
          name: personName(doc),
          imageUrl: doc?.imageUrl ?? null,
          mates: owned.length,
          ...spent,
          total: spent.own + spent.viaMates,
        };
      }),
    );
    const namedMates = await Promise.all(
      [...mates.entries()].map(async ([mateId, spent]) => {
        const id = ctx.db.normalizeId("mates", mateId);
        const mate = id ? await ctx.db.get(id) : null;
        const ownerId = mate?.ownerId ?? spent.ownerId;
        return {
          mateId,
          name: mate?.name ?? "A deleted mate",
          // Gone since it spent: the page can leave these out.
          deleted: !mate,
          // What its face is drawn from (components/mates/mate-avatar.tsx).
          color: mate?.color ?? null,
          texture: mate?.texture ?? null,
          shape: shapeOf({ _id: mateId, shape: mate?.shape }),
          avatar: mate ? await avatarOf(ctx, mate) : null,
          owner: ownerId ? personName(await user(ownerId)) : null,
          credits: spent.credits,
        };
      }),
    );
    return {
      total,
      humans,
      agents,
      // What neither a person nor a mate is on: the organization's own.
      unattributed: Math.max(0, total - humans - agents),
      kinds: [...kinds.entries()].map(([kind, credits]) => ({ kind, credits })).sort((a, b) => b.credits - a.credits),
      people: namedPeople.sort((a, b) => b.total - a.total),
      mates: namedMates.sort((a, b) => b.credits - a.credits),
      // The oldest row read, when the window held more than was read.
      truncatedAt: rows.length === TIMELINE_LIMIT ? rows[rows.length - 1].occurredAt : null,
    };
  },
});

/**
 * The rows of a window, newest first, each named for the table: who,
 * what site, about what, on which model, for how many credits.
 */
export const events = query({
  args: {
    organizationId: v.id("organizations"),
    startAt: v.optional(v.number()),
    endAt: v.optional(v.number()),
    kinds: v.optional(v.array(v.string())),
    userIds: v.optional(v.array(v.id("users"))),
    mine: v.optional(v.boolean()),
    paginationOpts: paginationOptsValidator,
  },
  handler: async (ctx, { organizationId, startAt, endAt, kinds, userIds: asked, mine, paginationOpts }) => {
    const only = await usageReader(ctx, organizationId, mine);
    if (only === null) {
      return { page: [], isDone: true, continueCursor: "" };
    }
    // Their own rows whatever they asked for: the filter is the server's.
    const userIds = only.userId ? [only.userId] : asked;
    const from = startAt ?? Date.now() - TIMELINE_DAYS * DAY;
    const page = await ctx.db
      .query("aiCostEvents")
      .withIndex("by_org_time", (q) => {
        const range = q.eq("organizationId", organizationId).gte("occurredAt", from);
        return endAt === undefined ? range : range.lt("occurredAt", endAt);
      })
      .filter((q) => {
        // What the app spends on its own pages is not anyone's usage.
        const clauses = [...UNMETERED_SITES].map((site) => q.neq(q.field("siteKey"), site));
        if (userIds && userIds.length > 0) clauses.push(q.or(...userIds.map((id) => q.eq(q.field("userId"), id))));
        if (kinds && kinds.length > 0) {
          // "Other" is every category the kinds do not name.
          const named = kinds.filter((k) => k !== "Other").flatMap(categoriesOf).map((c) => q.eq(q.field("costCategory"), c));
          const other = kinds.includes("Other") ? [q.and(...Object.keys(KIND).map((c) => q.neq(q.field("costCategory"), c)))] : [];
          const any = [...named, ...other];
          clauses.push(any.length === 1 ? any[0] : q.or(...any));
        }
        return clauses.length ? q.and(...clauses) : q.eq(q.field("_id"), q.field("_id"));
      })
      .order("desc")
      .paginate(paginationOpts);
    const users = new Map<string, Doc<"users"> | null>();
    const named = await Promise.all(
      page.page.map(async (e) => {
        if (e.userId && !users.has(e.userId)) users.set(e.userId, await ctx.db.get(e.userId));
        const site = costSite(e.siteKey);
        return {
          id: e._id,
          occurredAt: e.occurredAt,
          person: e.userId ? personName(users.get(e.userId) ?? null) : null,
          imageUrl: e.userId ? (users.get(e.userId)?.imageUrl ?? null) : null,
          site: site.label,
          kind: kindOf(e.costCategory),
          subject: await subjectLabel(ctx, e),
          subjectType: e.subjectType ?? null,
          model: e.model,
          // Model ids are OpenRouter slugs, vendor first; a row without one
          // (a web fetch, a router) is named by what recorded it.
          vendor: e.model.includes("/") ? e.model.slice(0, e.model.indexOf("/")) : e.provider,
          credits: e.costMicros && e.costMicros > 0 ? creditsFromMicros(e.costMicros) : null,
          status: e.status,
        };
      }),
    );
    return { ...page, page: named };
  },
});
