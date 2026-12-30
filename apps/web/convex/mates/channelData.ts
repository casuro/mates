import { ConvexError, v } from "convex/values";
import { action, internalMutation, internalQuery, type ActionCtx, type MutationCtx, type QueryCtx } from "../_generated/server";
import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { requireServerSecret } from "../lib/serverSecret";
import { agentPrincipal, dataScopes, type Audience, type Level } from "../lib/mateChannels";
import {
  ABILITIES,
  abilityArgs,
  abilityById,
  abilityByTool,
  abilitySays,
  argKeysOf,
  decideReason,
  decisionSentence,
  detailFor,
  dynamicAbility,
  keepPaths,
  mcpInput,
  type Ability,
  type AbilityId,
  type DataLevel as AbilityLevel,
  type Decision,
} from "../lib/mateAbilities";
import { callMcpTool, listMcpTools, McpSignInRefused, type McpListedTool } from "../lib/mcpCall";
import { selectCoreTools } from "../lib/mcpCoreTools";
import { pluginById } from "../lib/matePlugins";
import {
  busyFromFreeBusy,
  dayBounds,
  eventsAtLevel,
  freeBusyError,
  isDay,
  isTimeZone,
  type BusyInterval,
  type CalendarEvent,
  type DataLevel,
  type GoogleEvents,
  type GoogleFreeBusy,
} from "../lib/mateCalendar";
import { appendEvent } from "./channels";
import { channelAudience } from "./channelAudience";
import { grantedLevel, memberMate, openRequest, requireRequester } from "./approvals";
import { ownerAccessToken } from "./pluginConnections";

// The gateway of a channel conversation:
// what a mate may do here for whoever
// asked (abilitiesForAgent, behind list_abilities) and doing it
// (useAbilityForAgent, behind use_ability). The data is the mate's owner's,
// read with the owner's stored sign-in from trusted code here; the model
// gets only what the level allows, shaped by lib/mateCalendar.ts and its
// successors, and never a token. Who is asking comes from the room
// service's wake, and the audience from the channel's members now, never
// from the tool's input. Every answer that shares something, or refuses
// to, is one channel.share event naming the ability.

export const CALENDAR_PLUGIN = "google-calendar";
const CALENDAR_API = "https://www.googleapis.com/calendar/v3";
// The fields read, so Google never even sends a description, a link or an
// attachment: shaping drops them anyway, and this is the second wall.
const EVENT_FIELDS = "items(status,summary,start,end,location,visibility,attendees(email,displayName,self,responseStatus)),nextPageToken";
const EVENTS_PAGE = 250;
const EVENT_PAGES_MAX = 4;
// A channel that changes between deciding and recording is decided again, this often.
const ATTEMPTS = 2;

/** What use_ability answers: data at a level, or why there is none. */
export type AbilityResult =
  | { status: "ok"; ability: "calendar.day"; level: DataLevel; date: string; timezone: string; busy?: BusyInterval[]; events?: CalendarEvent[] }
  /** Any ability done through its plugin's MCP tool: the fields the level keeps, as the tool structured them. */
  | { status: "ok"; ability: AbilityId; level: AbilityLevel; data: unknown }
  | { status: "none"; ability: AbilityId }
  | { status: "not_connected"; ability: AbilityId; plugin: string }
  | { status: "pending"; ability: AbilityId; approvalId: Id<"mateApprovalRequests"> }
  /** The source answered with an error of its own (an unknown id, a refused query): nothing was shared. */
  | { status: "failed"; ability: AbilityId; message: string }
  | { status: "unknown"; ability: string };

type Begun =
  | { status: "none" }
  | { status: "not_connected" }
  | { status: "pending"; approvalId: Id<"mateApprovalRequests"> }
  | { status: "fetch"; level: DataLevel; audience: Audience; timezone: string };

type Ctx = QueryCtx | MutationCtx;

const CALENDAR_DAY = "calendar.day" as const;

/** How long a plugin's tool listing serves before the server is asked again. */
export const LISTING_TTL_MS = 60 * 60 * 1000;

/** The plugins the owner signed in to, with their servers: the scopes a mate has abilities in. */
async function connectedPlugins(ctx: Ctx, mate: Doc<"mates">): Promise<{ pluginId: string; url: string }[]> {
  const added = await ctx.db
    .query("matePlugins")
    .withIndex("by_owner_plugin", (q) => q.eq("organizationId", mate.organizationId).eq("ownerId", mate.ownerId))
    .collect();
  const connected = new Set(added.filter((p) => p.status === "added").map((p) => p.pluginId));
  return dataScopes().flatMap((pluginId) => {
    const url = pluginById(pluginId)?.mcp;
    return connected.has(pluginId) && url ? [{ pluginId, url }] : [];
  });
}

/** What a plugin's server listed for the owner, as kept (matePluginTools), or null before the first listing. */
async function listingOf(ctx: Ctx, mate: Doc<"mates">, pluginId: string): Promise<Doc<"matePluginTools"> | null> {
  return await ctx.db
    .query("matePluginTools")
    .withIndex("by_owner_plugin", (q) => q.eq("organizationId", mate.organizationId).eq("ownerId", mate.ownerId).eq("pluginId", pluginId))
    .first();
}

/**
 * The abilities a mate has through one plugin: the refined ones
 * (lib/mateAbilities.ts ABILITIES) and, from the server's listing, every
 * core tool no refinement stands in for, as itself (dynamicAbility). No
 * listing yet means the refined ones alone.
 */
async function abilitiesOf(ctx: Ctx, mate: Doc<"mates">, pluginId: string): Promise<Ability[]> {
  const refined = ABILITIES.filter((ability) => ability.plugin === pluginId);
  const listing = await listingOf(ctx, mate, pluginId);
  if (!listing) return refined;
  const { kept } = selectCoreTools(pluginId, listing.tools);
  const dynamic = kept.filter((tool) => !abilityByTool(pluginId, tool.name)).map((tool) => dynamicAbility(pluginId, tool));
  return [...refined, ...dynamic];
}

/**
 * The ability a name means for this mate: a refined one by its name, a
 * plugin's core tool by `<plugin>.<tool>` (the refined ability standing in
 * for that tool, when one does), or null.
 */
export async function resolveAbilityFor(ctx: Ctx, mate: Doc<"mates">, id: string): Promise<Ability | null> {
  return await resolveAbility(ctx, mate, id);
}

async function resolveAbility(ctx: Ctx, mate: Doc<"mates">, id: string): Promise<Ability | null> {
  const refined = abilityById(id);
  if (refined) return refined;
  const dot = id.indexOf(".");
  if (dot <= 0) return null;
  const pluginId = id.slice(0, dot);
  const tool = id.slice(dot + 1);
  const standIn = abilityByTool(pluginId, tool);
  if (standIn) return standIn;
  if (!(await connectedPlugins(ctx, mate)).some((p) => p.pluginId === pluginId)) return null;
  const listing = await listingOf(ctx, mate, pluginId);
  if (!listing) return null;
  const { kept } = selectCoreTools(pluginId, listing.tools);
  const listed = kept.find((t) => t.name === tool);
  return listed ? dynamicAbility(pluginId, listed) : null;
}

/** The owner's sign-in to a plugin is there and on: the plugin row is not waiting on a sign-in again. */
async function pluginConnected(ctx: Ctx, mate: Doc<"mates">, pluginId: string): Promise<boolean> {
  const connection = await ctx.db
    .query("matePluginConnections")
    .withIndex("by_owner_plugin", (q) => q.eq("organizationId", mate.organizationId).eq("ownerId", mate.ownerId).eq("pluginId", pluginId))
    .first();
  if (!connection) return false;
  const plugin = await ctx.db
    .query("matePlugins")
    .withIndex("by_owner_plugin", (q) => q.eq("organizationId", mate.organizationId).eq("ownerId", mate.ownerId).eq("pluginId", pluginId))
    .first();
  return plugin?.status === "added";
}

/**
 * The level for one ability's call: the mate a member, the requester real,
 * the audience as the channel is now, and a grant only if it was for this
 * ability.
 */
async function decideLevel(
  ctx: Ctx,
  args: { mateId: Id<"mates">; channelId: Id<"mateChannels">; requesterId: string },
  ability: Ability,
): Promise<{ mate: Doc<"mates">; audience: Audience; level: Level }> {
  const { mate } = await memberMate(ctx, args.mateId, args.channelId);
  requireRequester(mate, args.requesterId);
  const audience = await channelAudience(ctx, args.channelId, mate.ownerId);
  const level = await grantedLevel(ctx, mate, { channelId: args.channelId, requesterId: args.requesterId, scope: ability.scope, audience, ability: ability.id });
  return { mate, audience, level };
}

/** The one record of a share, or of a refusal at none: the ability and its argument names, never values. */
async function recordShare(
  ctx: MutationCtx,
  mate: Doc<"mates">,
  args: { channelId: Id<"mateChannels">; requesterId: string; ability: string; argKeys: string[]; body: string },
  level: Level,
  scope: string,
): Promise<void> {
  await appendEvent(ctx, args.channelId, { id: agentPrincipal(mate.organizationId, mate._id), kind: "agent" }, {
    type: "channel.share",
    body: args.body,
    attrs: { scope, level, targetId: args.requesterId, ability: args.ability, argKeys: args.argKeys },
  });
}


function zoneFor(mate: Doc<"mates">, timezone: string | undefined): string {
  if (timezone !== undefined) {
    if (!isTimeZone(timezone)) throw new ConvexError(`Unknown time zone "${timezone}". Use an IANA name such as Europe/London.`);
    return timezone;
  }
  return mate.timezone && isTimeZone(mate.timezone) ? mate.timezone : "UTC";
}

const callArgs = {
  mateId: v.id("mates"),
  channelId: v.id("mateChannels"),
  requesterId: v.string(),
  ability: v.string(),
  /** The names of the arguments the model supplied, for the record. */
  argKeys: v.array(v.string()),
  /** The share event's line: what was looked at, never a value from the data. */
  body: v.string(),
  /** What a request to the owner would say it shares. */
  detail: v.string(),
  /** A zone the model named, for calendar.day. */
  timezone: v.optional(v.string()),
};

/**
 * Decide what a call may have, before any request leaves Convex: nothing
 * (recorded as a share at none), not connected (nothing recorded, nothing
 * tried), pending on the owner, or a level to fetch. The order is
 * decideReason's (lib/mateAbilities.ts), so the call and the list agree.
 */
export const beginAbility = internalMutation({
  args: callArgs,
  handler: async (ctx, args): Promise<Begun> => {
    const { mate: named } = await memberMate(ctx, args.mateId, args.channelId);
    const ability = await resolveAbility(ctx, named, args.ability);
    if (!ability) throw new ConvexError(`No ability "${args.ability}"`);
    const { mate, audience, level } = await decideLevel(ctx, args, ability);
    const timezone = zoneFor(mate, args.timezone);
    const reason = decideReason(level, await pluginConnected(ctx, mate, ability.plugin), ability);
    if (reason === "none") {
      await recordShare(ctx, mate, args, "none", ability.scope);
      return { status: "none" };
    }
    if (reason === "not_connected") return { status: "not_connected" };
    if (reason === "ask_owner") {
      const approvalId = await openRequest(ctx, {
        mate,
        channelId: args.channelId,
        requesterId: args.requesterId,
        scope: ability.scope,
        level: ability.asks,
        detail: args.detail,
        anyLevel: true,
        ability: ability.id,
        argKeys: args.argKeys,
      });
      return { status: "pending", approvalId };
    }
    if (level === "ask_owner" || level === "none") throw new ConvexError("unreachable");
    return { status: "fetch", level, audience, timezone };
  },
});

/** The ability a name means for a mate, for the action side (resolveAbility). */
export const abilityOf = internalQuery({
  args: { mateId: v.id("mates"), ability: v.string() },
  handler: async (ctx, { mateId, ability }): Promise<Ability | null> => {
    const mate = await ctx.db.get(mateId);
    return mate ? await resolveAbility(ctx, mate, ability) : null;
  },
});

/**
 * Record what was fetched, if the channel still allows it: the level is
 * decided again against the members now, and anything but the level that
 * was fetched records nothing, so the caller decides again.
 */
export const finishAbility = internalMutation({
  args: {
    ...callArgs,
    level: v.union(v.literal("free_busy"), v.literal("summary"), v.literal("full")),
    audience: v.union(v.literal("owner"), v.literal("org_member")),
  },
  handler: async (ctx, args): Promise<{ recorded: boolean }> => {
    const { mate: named } = await memberMate(ctx, args.mateId, args.channelId);
    const ability = await resolveAbility(ctx, named, args.ability);
    if (!ability) throw new ConvexError(`No ability "${args.ability}"`);
    const { mate, level, audience } = await decideLevel(ctx, args, ability);
    // The audience too: it decides whether a private event shows its title.
    if (level !== args.level || audience !== args.audience) return { recorded: false };
    await recordShare(ctx, mate, args, level, ability.scope);
    return { recorded: true };
  },
});

/** Google said the sign-in no longer works: refused, or without the scope the call needs. */
class SignInRefused extends Error {}

async function google<T>(token: string, url: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(url, {
    ...init,
    headers: { ...(init.headers as Record<string, string> | undefined), Authorization: `Bearer ${token}`, Accept: "application/json" },
  });
  if (response.status === 401 || response.status === 403) throw new SignInRefused(`HTTP ${response.status}`);
  if (!response.ok) {
    // Google's error text names the calendar and the request, never the token.
    const text = await response.text().catch(() => "");
    throw new Error(`Google Calendar HTTP ${response.status}: ${text.slice(0, 200)}`);
  }
  return (await response.json()) as T;
}

type Fetched = { busy?: BusyInterval[]; events?: CalendarEvent[] };

async function fetchDay(
  token: string,
  level: DataLevel,
  window: { startMs: number; endMs: number },
  timezone: string,
  audience: Audience,
): Promise<Fetched> {
  const timeMin = new Date(window.startMs).toISOString();
  const timeMax = new Date(window.endMs).toISOString();
  if (level === "free_busy") {
    const response = await google<GoogleFreeBusy>(token, `${CALENDAR_API}/freeBusy`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ timeMin, timeMax, timeZone: timezone, items: [{ id: "primary" }] }),
    });
    const error = freeBusyError(response);
    if (error) throw new Error(`Google Calendar free/busy failed: ${error}`);
    return { busy: busyFromFreeBusy(response, window, timezone) };
  }
  const pages: GoogleEvents[] = [];
  let pageToken: string | undefined;
  for (let page = 0; page < EVENT_PAGES_MAX; page++) {
    const query = new URLSearchParams({
      timeMin,
      timeMax,
      timeZone: timezone,
      singleEvents: "true",
      orderBy: "startTime",
      maxResults: String(EVENTS_PAGE),
      fields: EVENT_FIELDS,
      ...(pageToken ? { pageToken } : {}),
    });
    const response = await google<GoogleEvents>(token, `${CALENDAR_API}/calendars/primary/events?${query}`);
    pages.push(response);
    pageToken = response.nextPageToken;
    if (!pageToken) break;
  }
  return { events: eventsAtLevel(pages, level, { timeZone: timezone, audience }) };
}

/**
 * A fetch with the owner's token for a plugin, refreshed once if the
 * source refuses the one held. Null when the sign-in is missing or
 * broken: the tool says not_connected.
 */
async function fetchWithSignIn<T>(
  ctx: ActionCtx,
  mateId: Id<"mates">,
  pluginId: string,
  fetchWith: (token: string) => Promise<T>,
): Promise<T | null> {
  for (const refresh of [false, true]) {
    let token: string;
    try {
      token = await ownerAccessToken(ctx, mateId, pluginId, refresh);
    } catch (cause) {
      if (cause instanceof ConvexError) return null;
      throw cause;
    }
    try {
      return await fetchWith(token);
    } catch (cause) {
      if (!(cause instanceof SignInRefused || cause instanceof McpSignInRefused)) throw cause;
    }
  }
  return null;
}

type Call = { mateId: Id<"mates">; channelId: Id<"mateChannels">; requesterId: string };

/**
 * calendar.day: the mate's owner's calendar for one day, at the level the
 * policy and any grant allow for whoever asked, as the channel is now.
 * The model supplies only the date (and perhaps a zone). The one source
 * with code of its own: free/busy merging and private events are rules
 * lib/mateCalendar.ts holds, not a choice of fields.
 */
async function calendarDay(ctx: ActionCtx, call: Call & { timezone?: string }, input: Record<string, unknown>): Promise<AbilityResult> {
  const { timezone: mateZone, ...who } = call;
  const date = input.date;
  if (typeof date !== "string" || !isDay(date)) throw new ConvexError(`"${String(date ?? "")}" is not a date. Use YYYY-MM-DD.`);
  const zone = input.timezone ?? mateZone;
  if (zone !== undefined && typeof zone !== "string") throw new ConvexError("timezone must be an IANA name such as Europe/London.");
  const ability = abilityById(CALENDAR_DAY) as Ability;
  const args = {
    ...who,
    ability: CALENDAR_DAY,
    argKeys: argKeysOf(input),
    body: `Calendar for ${date}`,
    detail: detailFor(ability, await ownerNameFor(ctx, who.mateId), input),
    ...(zone ? { timezone: zone } : {}),
  };
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    const begun: Begun = await ctx.runMutation(internal.mates.channelData.beginAbility, args);
    if (begun.status === "not_connected") return { status: "not_connected", ability: CALENDAR_DAY, plugin: CALENDAR_PLUGIN };
    if (begun.status !== "fetch") return { ...begun, ability: CALENDAR_DAY };
    const { level, audience, timezone } = begun;
    const window = dayBounds(date, timezone);
    const fetched = await fetchWithSignIn(ctx, who.mateId, CALENDAR_PLUGIN, (token) => fetchDay(token, level, window, timezone, audience));
    if (!fetched) return { status: "not_connected", ability: CALENDAR_DAY, plugin: CALENDAR_PLUGIN };
    const { recorded }: { recorded: boolean } = await ctx.runMutation(internal.mates.channelData.finishAbility, { ...args, body: `Calendar for ${date} (${timezone})`, timezone, level, audience });
    if (recorded) return { status: "ok", ability: CALENDAR_DAY, level, date, timezone, ...fetched };
  }
  throw new ConvexError("The channel changed while the calendar was being read. Try again.");
}

/**
 * Any ability done through its plugin's MCP tool (lib/mateAbilities.ts
 * `mcp`): the tool is called from here with the owner's token, and the
 * level keeps its fields of the structured answer, nothing else. A source
 * that gives no structured answer shares nothing: there is no way to keep
 * fields of prose.
 */
async function mcpAbility(ctx: ActionCtx, call: Call, ability: Ability & { mcp: NonNullable<Ability["mcp"]> }, input: Record<string, unknown>): Promise<AbilityResult> {
  const { input: toolArgs, missing } = mcpInput(ability, input);
  if (missing.length) throw new ConvexError(`${ability.id} needs ${missing.join(", ")}.`);
  const url = pluginById(ability.plugin)?.mcp;
  if (!url) return { status: "not_connected", ability: ability.id, plugin: ability.plugin };
  const args = {
    ...call,
    ability: ability.id,
    argKeys: argKeysOf(input),
    body: abilitySays(ability, "the owner").replace(/^./, (c) => c.toUpperCase()),
    detail: detailFor(ability, await ownerNameFor(ctx, call.mateId), input),
  };
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    const begun: Begun = await ctx.runMutation(internal.mates.channelData.beginAbility, args);
    if (begun.status === "not_connected") return { status: "not_connected", ability: ability.id, plugin: ability.plugin };
    if (begun.status !== "fetch") return { ...begun, ability: ability.id };
    const { level, audience } = begun;
    const keep = ability.mcp.keep[level];
    if (!keep) return { status: "none", ability: ability.id };
    const answer = await fetchWithSignIn(ctx, call.mateId, ability.plugin, (token) => callMcpTool(url, token, ability.mcp.tool, toolArgs));
    if (!answer) return { status: "not_connected", ability: ability.id, plugin: ability.plugin };
    if (answer.isError) return { status: "failed", ability: ability.id, message: answer.text.slice(0, 300) || "The source refused the request." };
    // Everything (a tool as it is) may be the tool's text; a view of fields needs a structured answer.
    const whole = keep.includes("*");
    if (answer.structured === undefined && !whole) return { status: "failed", ability: ability.id, message: "The source gave no structured answer, so nothing of it can be shared." };
    const data = keepPaths(answer.structured ?? answer.text, keep);
    const { recorded }: { recorded: boolean } = await ctx.runMutation(internal.mates.channelData.finishAbility, { ...args, level, audience });
    if (recorded) return { status: "ok", ability: ability.id, level, data };
  }
  throw new ConvexError("The channel changed while the source was being read. Try again.");
}

/** The owner's name for a request's wording, from the connection's side of the action. */
async function ownerNameFor(ctx: ActionCtx, mateId: Id<"mates">): Promise<string> {
  return await ctx.runQuery(internal.mates.channelData.ownerNameOf, { mateId });
}

export const ownerNameOf = internalQuery({
  args: { mateId: v.id("mates") },
  handler: async (ctx, { mateId }): Promise<string> => {
    const mate = await ctx.db.get(mateId);
    return mate ? await ownerName(ctx, mate) : "the owner";
  },
});

const gatewayArgs = {
  secret: v.string(),
  mateId: v.id("mates"),
  channelId: v.id("mateChannels"),
  requesterId: v.string(),
};

/** A decision with its words for the model, the owner named (the Flue side carries no copy of the table). */
export type Listed = Decision & { plugin: string; pluginName: string; says: string; args: string; sentence: string };

/** The owner as the words name them: first and last name, or the email. */
async function ownerName(ctx: Ctx, mate: Doc<"mates">): Promise<string> {
  const owner = await ctx.db.get(mate.ownerId);
  return [owner?.firstName, owner?.lastName].filter(Boolean).join(" ").trim() || owner?.email || "the owner";
}

/** The plugins whose listing is missing or older than LISTING_TTL_MS, for the refresh before a list. */
export const staleListings = internalQuery({
  args: { mateId: v.id("mates") },
  handler: async (ctx, { mateId }): Promise<{ pluginId: string; url: string }[]> => {
    const mate = await ctx.db.get(mateId);
    if (!mate) return [];
    const stale: { pluginId: string; url: string }[] = [];
    for (const plugin of await connectedPlugins(ctx, mate)) {
      const listing = await listingOf(ctx, mate, plugin.pluginId);
      if (!listing || Date.now() - listing.listedAt > LISTING_TTL_MS) stale.push(plugin);
    }
    return stale;
  },
});

export const storeListing = internalMutation({
  args: {
    mateId: v.id("mates"),
    pluginId: v.string(),
    tools: v.array(v.object({ name: v.string(), description: v.optional(v.string()), inputSchema: v.optional(v.string()) })),
  },
  handler: async (ctx, { mateId, pluginId, tools }): Promise<void> => {
    const mate = await ctx.db.get(mateId);
    if (!mate) return;
    const existing = await listingOf(ctx, mate, pluginId);
    if (existing) await ctx.db.patch(existing._id, { tools, listedAt: Date.now() });
    else await ctx.db.insert("matePluginTools", { organizationId: mate.organizationId, ownerId: mate.ownerId, pluginId, tools, listedAt: Date.now() });
  },
});

/**
 * Every ability with the level in force for whoever asked and why it may
 * or may not go ahead, from the same decision use_ability makes, so a
 * listed ability is a callable one at that level.
 */
export const listAbilitiesForAgent = internalQuery({
  args: { mateId: v.id("mates"), channelId: v.id("mateChannels"), requesterId: v.string() },
  handler: async (ctx, call): Promise<Listed[]> => {
    const { mate } = await memberMate(ctx, call.mateId, call.channelId);
    const owner = await ownerName(ctx, mate);
    const listed: Listed[] = [];
    for (const plugin of await connectedPlugins(ctx, mate)) {
      const connected = await pluginConnected(ctx, mate, plugin.pluginId);
      for (const ability of await abilitiesOf(ctx, mate, plugin.pluginId)) {
        const { level } = await decideLevel(ctx, call, ability);
        const decision: Decision = { ability: ability.id, scope: ability.scope, level, reason: decideReason(level, connected, ability) };
        listed.push({
          ...decision,
          plugin: ability.plugin,
          pluginName: ability.pluginName,
          says: abilitySays(ability, owner),
          args: abilityArgs(ability, owner),
          sentence: decisionSentence(decision, owner, ability),
        });
      }
    }
    return listed;
  },
});

/**
 * list_abilities: the listing of each
 * connected plugin's server is refreshed when stale (the owner's token,
 * from here; a server that fails keeps its last listing), then every
 * ability is decided for whoever asked.
 */
export const abilitiesForAgent = action({
  args: gatewayArgs,
  handler: async (ctx, { secret, ...call }): Promise<Listed[]> => {
    requireServerSecret(secret);
    const stale: { pluginId: string; url: string }[] = await ctx.runQuery(internal.mates.channelData.staleListings, { mateId: call.mateId });
    for (const plugin of stale) {
      try {
        const tools: McpListedTool[] | null = await fetchWithSignIn(ctx, call.mateId, plugin.pluginId, (token) => listMcpTools(plugin.url, token));
        if (tools) await ctx.runMutation(internal.mates.channelData.storeListing, { mateId: call.mateId, pluginId: plugin.pluginId, tools });
      } catch (error) {
        console.warn(`[abilities] ${plugin.pluginId} could not be listed: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    return await ctx.runQuery(internal.mates.channelData.listAbilitiesForAgent, call);
  },
});

/**
 * use_ability: one ability, run at the
 * level the policy and any grant allow for whoever asked. Called by the
 * Flue tool with the server secret and the trusted channel context; the
 * model supplies the ability's name and its arguments, nothing else.
 */
export const useAbilityForAgent = action({
  // `timezone` is the mate's own, bound by the Flue tool; an argument may name another.
  args: { ...gatewayArgs, ability: v.string(), args: v.optional(v.any()), timezone: v.optional(v.string()) },
  handler: async (ctx, { secret, ability, args, ...call }): Promise<AbilityResult> => {
    requireServerSecret(secret);
    const known: Ability | null = await ctx.runQuery(internal.mates.channelData.abilityOf, { mateId: call.mateId, ability });
    if (!known) return { status: "unknown", ability };
    const input: Record<string, unknown> = typeof args === "object" && args !== null && !Array.isArray(args) ? (args as Record<string, unknown>) : {};
    if (known.id === "calendar.day") return await calendarDay(ctx, call, input);
    if (!known.mcp) throw new ConvexError(`${known.id} has no source.`);
    const who = { mateId: call.mateId, channelId: call.channelId, requesterId: call.requesterId };
    return await mcpAbility(ctx, who, { ...known, mcp: known.mcp }, input);
  },
});
