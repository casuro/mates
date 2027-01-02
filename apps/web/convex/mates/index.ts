import { ConvexError, v } from "convex/values";
import { internalQuery, mutation, query, type MutationCtx, type QueryCtx } from "../_generated/server";
import type { Doc, Id } from "../_generated/dataModel";
import { requireServerSecret } from "../lib/serverSecret";
import { isRouter } from "../lib/ai/catalog";
import type { ModelSpec } from "../lib/ai/dynamicModels";
import { modelOptionsFor, modelRejectionReason, readAllowedById, savedModel } from "../lib/ai/modelAccess";
import { modelSpecsFor, routableAmong } from "../lib/ai/routable";
import { imageModelsFor } from "../lib/ai/imageModel";
import type { RoutingCandidate } from "../lib/ai/routing";
import { spendBlockedReason, walletStanding } from "../billing/credits";
import { telegramChatFor } from "./telegram";
import { linesToRelease, phoneLineFor } from "./phone";
import { isWoken, outsideAgentsOf } from "./outsideRing";
import { isLocked } from "./locked";
import { internal } from "../_generated/api";
import { EXECUTIVE_ASSISTANT, randomMateColor } from "./defaults";
import { MATE_PLAYBOOKS } from "./playbooks";
import { pluginById, type PluginDefinition } from "../lib/matePlugins";
import { randomMascotCharacter, shapeOf, validateAgentLook } from "../lib/agentLooks";
import { avatarOf, deleteMateLink, releaseAvatar, takeAvatar } from "../lib/mateAvatar";
import { VOICE_NEEDS_KEY } from "../lib/mateVoice";
import { voiceOf } from "../../src/lib/mate-chat/voices";

// Mates: a person's assistants. Each mate is one Flue conversation (the
// conversation id is the mates._id) running the `mate` agent
// (apps/agents/flue/src/agents/mate.ts) on the owner's desktop (mates/workspace.ts).
// Mates are private to their owner: the desktop holds their logins.

// Kept in defaults.ts, which has no server imports, so the mate page can
// show which model a mate with none saved runs on.
import { microAppsEnabled } from "../microApps/flag";
import { DEFAULT_APPROVAL, DEFAULT_MATE_MODEL, isApprovalMode, type ApprovalMode } from "./defaults";
import { mateSkillDefinitions } from "../skills";
import type { SkillDefinition } from "../lib/skills";
export { DEFAULT_MATE_MODEL };
const THINKING_LEVELS = new Set(["off", "minimal", "low", "medium", "high"]);

/** The signed-in person's row, or null. */
export async function currentUser(ctx: QueryCtx | MutationCtx): Promise<Doc<"users"> | null> {
  const identity = await ctx.auth.getUserIdentity();
  if (!identity) return null;
  return await ctx.db
    .query("users")
    .withIndex("by_clerk_id", (q) => q.eq("clerkId", identity.subject))
    .first();
}

/**
 * Whether a person is still an active member of the organization. The one
 * check behind every door into a mate that is not the owner's own browser
 * session (Telegram, Slack, a plugin's stored sign-in): a removed member's
 * chats and tokens stop driving a desktop that holds the org's logins.
 */
export async function isActiveMember(
  ctx: QueryCtx | MutationCtx,
  organizationId: Id<"organizations">,
  userId: Id<"users">,
): Promise<boolean> {
  const organization = await ctx.db.get(organizationId);
  if (!organization) return false;
  const membership = await ctx.db
    .query("memberships")
    .withIndex("by_org_user", (q) => q.eq("orgId", organizationId).eq("userId", userId))
    .first();
  return membership?.status === "active";
}

// The signed-in user as an active member of the organization, or null.
export async function activeMember(
  ctx: QueryCtx | MutationCtx,
  organizationId: Id<"organizations">
): Promise<Doc<"users"> | null> {
  const user = await currentUser(ctx);
  return user && (await isActiveMember(ctx, organizationId, user._id)) ? user : null;
}

// The mate when the signed-in user owns it (and is still a member), else null.
export async function ownedMate(
  ctx: QueryCtx | MutationCtx,
  mateId: Id<"mates">
): Promise<{ mate: Doc<"mates">; user: Doc<"users"> } | null> {
  const user = await currentUser(ctx);
  if (!user) return null;
  const mate = await ownedMateOf(ctx, mateId, user);
  return mate ? { mate, user } : null;
}

// The mate when this person owns it and is still a member, else null: the
// same rule for a caller who is not the browser session (docs/mcp-server.md).
export async function ownedMateOf(
  ctx: QueryCtx | MutationCtx,
  mateId: Id<"mates">,
  user: Doc<"users">
): Promise<Doc<"mates"> | null> {
  const mate = await ctx.db.get(mateId);
  if (!mate || mate.ownerId !== user._id) return null;
  return (await isActiveMember(ctx, mate.organizationId, user._id)) ? mate : null;
}

// A mate's look uses the agents' vocabulary (lib/agentLooks): its shape is
// the character it is. "" clears the material and the shape back to what a
// mate with none is drawn as.
function validateSettings(patch: {
  thinkingLevel?: string;
  name?: string;
  color?: string;
  texture?: string;
  shape?: string;
  voice?: string;
}) {
  if (patch.name !== undefined && !patch.name.trim()) throw new ConvexError("Give the mate a name");
  validateAgentLook({ color: patch.color, texture: patch.texture, shape: patch.shape });
  if (patch.thinkingLevel !== undefined && !THINKING_LEVELS.has(patch.thinkingLevel)) {
    throw new ConvexError(`Unknown reasoning level: ${patch.thinkingLevel}`);
  }
  // "" clears it, back to the default voice.
  if (patch.voice && voiceOf(patch.voice) !== patch.voice) throw new ConvexError(`Unknown voice: ${patch.voice}`);
}

/** The mode by its name; anything else is refused. */
function approvalMode(value: string): ApprovalMode {
  if (!isApprovalMode(value)) throw new ConvexError(`Unknown approval mode: ${value}`);
  return value;
}

// What a mate's Flue conversation starts from, and what the agent re-reads
// at every delivery (so edits in the settings dialog apply from the next
// message). Shared by the proxy (getProxyTarget) and the glue (getForAgent).
export interface MateSeed {
  mateId: string;
  name: string;
  instructions: string;
  model: string;
  thinkingLevel: string;
  /** What it may do without asking its owner first (./defaults.ts APPROVAL_MODES). */
  approval: ApprovalMode;
  timezone: string;
  owner: { name: string; email: string };
  /** Added from a link and not allowed yet (./locked.ts): it has nothing of its owner's, and only talks. */
  locked?: true;
  /** Its instructions are somebody else's words, from the link it was added by (schema mates.jobFromLink). */
  fromLink?: true;
  /** Null while it is locked. */
  workspace: { key: string; sandboxId: string | null } | null;
  // The Telegram chat this mate answers in, when its owner has linked one
  // (mates/telegram.ts). Trusted code binds the destination; the model only
  // ever chooses the words.
  telegram: { chatId: number } | null;
  /** The organization has Apps: the mate builds and runs them for its owner (microApps/forMates.ts). */
  buildsApps: boolean;
  /** The organization routes channel messages by requests: ask_person and reply_to_request mount. */
  requests: boolean;
  /** The owner's outside agents that are on, and whether a task wakes each (outsideRing.ts): with any, ask_outside_agent mounts. */
  outsideAgents: { name: string; woken: boolean }[];
  /**
   * The plugins the owner added (mates/plugins.ts) that a skill backs. The
   * mate mounts one skill per id, so what it knows about a product follows
   * what the owner turned on.
   */
  plugins: string[];
  /**
   * The remote MCP servers the owner has signed in to (mates/
   * pluginConnections.ts), one per added plugin with a server. The mate
   * mounts each and fetches its token by secret per request.
   */
  mcp: { pluginId: string; name: string; url: string }[];
  /**
   * The products the owner has signed in to directly (`signIn: "app"`),
   * as plugin ids. Each has its own tools in the agent (apps/agents/flue/src/
   * channels/<id>.ts), offered only while the sign-in stands.
   */
  apps: string[];
  /**
   * The mate's phone line (mates/phone.ts), with
   * the owner's verified phone when they have proved one. Trusted code
   * binds the caller ID; the model chooses only whom to call and why.
   */
  phone: { number: string; ownerNumber: string | null } | null;
  /**
   * The organization's skills provisioned to mates and enabled
   * (convex/skills.ts): one skill each in the catalog,
   * read only when the mate activates it.
   */
  skills: SkillDefinition[];
  /**
   * Every model this mate may run on, described well enough for the flue
   * runtime to call one it has never heard of (lib/ai/dynamicModels.ts).
   * The mate's own model when it is pinned to one; every candidate when it
   * is set to the router.
   */
  models: ModelSpec[];
  /**
   * Present only when the mate is set to the router: the models this turn
   * may be sent to, with what each scores and costs. Sent with the seed so
   * the decision costs one model call rather than a database round trip
   * inside the turn.
   */
  routing?: { candidates: RoutingCandidate[] };
  /**
   * The picture models the account has on (lib/ai/imageModel.ts
   * imageModelsFor): generate_image uses the first unless the owner asks
   * for another by name.
   */
  imageModels?: { id: string; label: string }[];
}

/**
 * A mate's model, as the org allows it (lib/ai/modelAccess.ts): the
 * catalog unless an admin turned one off, plus whatever they enabled from
 * the wider registry. The router is always allowed: it is a choice over
 * the allowed list, not a member of it, and chooses among exactly these.
 * Anything else has to be on that list - the picker only ever offers what
 * is, and this is what stops a request from naming something the admin
 * turned off. A mate asks nothing more of a model than that.
 */
async function requireAllowedModel(
  ctx: QueryCtx | MutationCtx,
  organizationId: Id<"organizations">,
  model: string,
) {
  const reason = modelRejectionReason(await readAllowedById(ctx, organizationId), {}, model);
  if (reason) throw new ConvexError(reason);
}

export async function seedFor(ctx: QueryCtx | MutationCtx, mate: Doc<"mates">): Promise<MateSeed> {
  const owner = await ctx.db.get(mate.ownerId);
  const workspace = await ctx.db
    .query("mateWorkspaces")
    .withIndex("by_org_user", (q) => q.eq("organizationId", mate.organizationId).eq("userId", mate.ownerId))
    .first();
  const ownerName = [owner?.firstName, owner?.lastName].filter(Boolean).join(" ").trim();
  const locked = isLocked(mate);
  const connected = locked ? [] : await connectedPlugins(ctx, mate);
  return {
    mateId: mate._id,
    name: mate.name,
    instructions: mate.instructions,
    model: savedModel(mate.model),
    thinkingLevel: mate.thinkingLevel ?? "low",
    approval: mate.approval ?? DEFAULT_APPROVAL,
    timezone: mate.timezone ?? "UTC",
    owner: { name: ownerName || owner?.email || "the owner", email: owner?.email ?? "" },
    ...(locked ? { locked } : {}),
    ...(mate.jobFromLink ? { fromLink: true } : {}),
    workspace: locked ? null : {
      key: `${mate.organizationId}:${mate.ownerId}`,
      sandboxId: workspace?.sandboxId ?? null,
    },
    telegram: await telegramChatFor(ctx, mate),
    buildsApps: !locked && microAppsEnabled(mate.organizationId),
    requests: !locked && (await ctx.db.get(mate.organizationId))?.mateRouting === "requests",
    outsideAgents: (await outsideAgentsOf(ctx, mate)).map((agent) => ({ name: agent.name, woken: isWoken(agent) })),
    plugins: locked ? [] : await pluginsFor(ctx, mate),
    mcp: connected.flatMap((p) => (p.signIn === "mcp" && p.mcp ? [{ pluginId: p.id, name: p.name, url: p.mcp }] : [])),
    apps: connected.filter((p) => p.signIn === "app").map((p) => p.id),
    phone: await phoneLineFor(ctx, mate),
    skills: locked ? [] : await mateSkillDefinitions(ctx, mate.organizationId),
    ...(await modelsFor(ctx, mate)),
    imageModels: await imageModelsFor(ctx, mate.organizationId),
  };
}

/** The owner's added plugins with a sign-in they have completed, and that still stands. */
async function connectedPlugins(ctx: QueryCtx | MutationCtx, mate: Doc<"mates">): Promise<PluginDefinition[]> {
  const rows = await ctx.db
    .query("matePlugins")
    .withIndex("by_owner", (q) => q.eq("organizationId", mate.organizationId).eq("ownerId", mate.ownerId))
    .collect();
  const connected: PluginDefinition[] = [];
  for (const row of rows) {
    const plugin = pluginById(row.pluginId);
    if (row.status !== "added" || !plugin?.signIn) continue;
    const connection = await ctx.db
      .query("matePluginConnections")
      .withIndex("by_owner_plugin", (q) => q.eq("organizationId", mate.organizationId).eq("ownerId", mate.ownerId).eq("pluginId", row.pluginId))
      .first();
    if (connection) connected.push(plugin);
  }
  return connected;
}

/** The owner's added plugins that carry a skill, as plugin ids. */
async function pluginsFor(ctx: QueryCtx | MutationCtx, mate: Doc<"mates">): Promise<string[]> {
  const rows = await ctx.db
    .query("matePlugins")
    .withIndex("by_owner", (q) => q.eq("organizationId", mate.organizationId).eq("ownerId", mate.ownerId))
    .collect();
  return rows
    .filter((r) => r.status === "added")
    .map((r) => r.pluginId)
    .filter((id) => pluginById(id)?.skill === true);
}

/**
 * The seed's model half. A pinned mate carries its one model, described
 * from the registry when the registry still lists it; a routed mate
 * carries every candidate. An allowed set that has lost the pinned model
 * changes nothing here: the mate keeps running on what its owner chose
 * until they choose again, the same way a registry site does.
 */
async function modelsFor(
  ctx: QueryCtx | MutationCtx,
  mate: Doc<"mates">,
): Promise<Pick<MateSeed, "models" | "routing">> {
  const model = savedModel(mate.model);
  if (isRouter(model)) {
    const { models, candidates } = await routableAmong(ctx, (await readAllowedById(ctx, mate.organizationId)).values());
    return { models, routing: { candidates } };
  }
  return { models: await modelSpecsFor(ctx, [model]) };
}

/**
 * The mate everyone starts with (mates/defaults.ts), made once per person
 * per organization. Idempotent by name, so joining twice or running the
 * backfill again changes nothing.
 */
export async function ensureDefaultMate(
  ctx: MutationCtx,
  organizationId: Id<"organizations">,
  ownerId: Id<"users">,
): Promise<Id<"mates"> | null> {
  const mates = await ctx.db
    .query("mates")
    .withIndex("by_org_owner", (q) => q.eq("organizationId", organizationId).eq("ownerId", ownerId))
    .collect();
  if (mates.some((m) => m.name === EXECUTIVE_ASSISTANT.name && m.fromLink === undefined)) return null;
  // The assistant's brief is the calendar and the inbox, so those two
  // plugins come with it; the owner can remove either from Plugins.
  for (const pluginId of EXECUTIVE_ASSISTANT.plugins) {
    const have = await ctx.db
      .query("matePlugins")
      .withIndex("by_owner_plugin", (q) => q.eq("organizationId", organizationId).eq("ownerId", ownerId).eq("pluginId", pluginId))
      .first();
    if (!have) await ctx.db.insert("matePlugins", { organizationId, ownerId, pluginId, status: "added", addedAt: Date.now() });
  }
  return await ctx.db.insert("mates", {
    organizationId,
    ownerId,
    name: EXECUTIVE_ASSISTANT.name,
    instructions: EXECUTIVE_ASSISTANT.instructions,
    model: EXECUTIVE_ASSISTANT.model,
    thinkingLevel: EXECUTIVE_ASSISTANT.thinkingLevel,
    color: randomMateColor(),
    shape: randomMascotCharacter(),
  });
}

/** The signed-in person's Executive Assistant, for the tour to end on. */
export const executiveAssistant = query({
  args: { organizationId: v.id("organizations") },
  handler: async (ctx, { organizationId }) => {
    const user = await activeMember(ctx, organizationId);
    if (!user) return null;
    const mates = await ctx.db
      .query("mates")
      .withIndex("by_org_owner", (q) => q.eq("organizationId", organizationId).eq("ownerId", user._id))
      .collect();
    // A name from a link is whatever a stranger wrote.
    const mate = mates.find((m) => m.name === EXECUTIVE_ASSISTANT.name && m.fromLink === undefined) ?? mates.find((m) => !isLocked(m)) ?? null;
    return mate ? { mateId: mate._id, name: mate.name } : null;
  },
});

/** What a mate says it runs on: as saved, or the default where that is nothing, or a router this edition has not. */
const modelOf = (mate: Doc<"mates">) => ({ model: savedModel(mate.model) });

/**
 * One that is locked (./locked.ts) is only in the list of a client that asks
 * for those: any other could not say so, and the Mac app would offer to run
 * it on that Mac, where this server guards nothing.
 */
export const list = query({
  args: { organizationId: v.id("organizations"), withLocked: v.optional(v.boolean()) },
  handler: async (ctx, { organizationId, withLocked }) => {
    const user = await activeMember(ctx, organizationId);
    if (!user) return [];
    const mates = await ctx.db
      .query("mates")
      .withIndex("by_org_owner", (q) => q.eq("organizationId", organizationId).eq("ownerId", user._id))
      .collect();
    // Most recently talked to first; never-used mates after, newest first.
    // The mode and the voice are always said, so a client can tell a server
    // that has them; so are keepsMacChat, for what is said on a Mac, and
    // keepsMacShare, for its `share` (./macItems.ts).
    const listed = await Promise.all(
      mates.filter((mate) => withLocked || !isLocked(mate)).map(async (mate) => ({ ...mate, locked: isLocked(mate), ...modelOf(mate), shape: shapeOf(mate), avatar: await avatarOf(ctx, mate), approval: mate.approval ?? DEFAULT_APPROVAL, voice: voiceOf(mate.voice), keepsMacChat: true, keepsMacShare: true })),
    );
    return listed.sort((a, b) => (b.lastMessageAt ?? b._creationTime) - (a.lastMessageAt ?? a._creationTime));
  },
});

export const get = query({
  args: { mateId: v.id("mates") },
  handler: async (ctx, { mateId }) => {
    const owned = await ownedMate(ctx, mateId);
    return owned ? { ...owned.mate, locked: isLocked(owned.mate), ...modelOf(owned.mate), shape: shapeOf(owned.mate), avatar: await avatarOf(ctx, owned.mate) } : null;
  },
});

/**
 * What the mate dialog offers: the router first, then every model the
 * organization allows (Settings > Models). `current` is the model an
 * existing mate is on; when it is no longer allowed it is still listed, so
 * the dialog shows what the mate runs on rather than a blank and the
 * owner can save other edits without being forced to change it.
 */
export const modelOptions = query({
  args: { organizationId: v.id("organizations"), current: v.optional(v.string()) },
  handler: async (ctx, { organizationId, current }) => {
    const user = await activeMember(ctx, organizationId);
    if (!user) return [];
    // A mate calls the router Auto-mate: the same per-turn choice as
    // Casuro Auto elsewhere, under the mates' own name. Each option carries
    // its registry provider, which the picker draws the way Admin > AI
    // Models does (src/components/ai/provider-logo.tsx).
    return await modelOptionsFor(ctx, await readAllowedById(ctx, organizationId), {}, {
      router: { label: "Auto-mate" },
      current: current ? [savedModel(current)] : [],
    });
  },
});

export const create = mutation({
  args: {
    organizationId: v.id("organizations"),
    name: v.string(),
    instructions: v.string(),
    model: v.optional(v.string()),
    thinkingLevel: v.optional(v.string()),
    approval: v.optional(v.string()),
    icon: v.optional(v.string()),
    color: v.optional(v.string()),
    texture: v.optional(v.string()),
    shape: v.optional(v.string()),
    // Its own avatar (./avatars.ts), drawn in place of the shape; null is none.
    avatarId: v.optional(v.union(v.id("mateAvatars"), v.null())),
    showReasoning: v.optional(v.boolean()),
    voice: v.optional(v.string()),
    timezone: v.optional(v.string()),
    locale: v.optional(v.string()),
    acceptLanguage: v.optional(v.string()),
    // The mate's id on the Mac that asks: asked again, it is the same mate.
    clientId: v.optional(v.string()),
  },
  handler: async (ctx, { organizationId, ...fields }) => {
    const user = await activeMember(ctx, organizationId);
    if (!user) throw new ConvexError("Not authorized");
    const { clientId } = fields;
    if (clientId !== undefined) {
      if (!clientId || clientId.length > 200) throw new ConvexError("Not a mate's id");
      const made = await ctx.db
        .query("mates")
        .withIndex("by_owner_client", (q) => q.eq("organizationId", organizationId).eq("ownerId", user._id).eq("clientId", clientId))
        .first();
      if (made) return made._id;
      const removed = await ctx.db
        .query("removedMateClients")
        .withIndex("by_owner_client", (q) => q.eq("organizationId", organizationId).eq("ownerId", user._id).eq("clientId", clientId))
        .first();
      if (removed) throw new ConvexError("This mate was removed");
    }
    validateSettings(fields);
    const model = fields.model && savedModel(fields.model);
    if (model) await requireAllowedModel(ctx, organizationId, model);
    if (fields.avatarId) await takeAvatar(ctx, fields.avatarId, organizationId, user._id);
    return await insertMate(ctx, organizationId, user._id, fields, {
      ...(model ? { model } : {}),
      ...(fields.thinkingLevel ? { thinkingLevel: fields.thinkingLevel } : {}),
      ...(fields.approval !== undefined ? { approval: approvalMode(fields.approval) } : {}),
      ...(fields.icon ? { icon: fields.icon } : {}),
      ...(fields.texture ? { texture: fields.texture } : {}),
      ...(fields.avatarId ? { avatarId: fields.avatarId } : {}),
      ...(fields.showReasoning ? { showReasoning: true } : {}),
      ...(clientId !== undefined ? { clientId } : {}),
    });
  },
});

/** A new mate's row: who it is and where its owner is, which every way of making one has, and what else this one brings, already checked. */
export async function insertMate(
  ctx: MutationCtx,
  organizationId: Id<"organizations">,
  ownerId: Id<"users">,
  who: { name: string; instructions: string; color?: string; shape?: string; voice?: string; timezone?: string; locale?: string; acceptLanguage?: string },
  more: Partial<Doc<"mates">> = {},
): Promise<Id<"mates">> {
  return await ctx.db.insert("mates", {
    organizationId,
    ownerId,
    name: who.name.trim(),
    instructions: who.instructions.trim(),
    // A random colour unless one was picked: quick-create picks none.
    color: who.color || randomMateColor(),
    ...(who.shape ? { shape: who.shape } : {}),
    ...(who.voice ? { voice: who.voice } : {}),
    ...(who.timezone ? { timezone: who.timezone } : {}),
    ...(who.locale && isLanguageTag(who.locale) ? { locale: who.locale } : {}),
    ...(who.acceptLanguage && isLanguageList(who.acceptLanguage) ? { acceptLanguage: who.acceptLanguage } : {}),
    ...more,
  });
}

/**
 * Take a mate off the shelf (./playbooks.ts): an ordinary mate with the
 * playbook's name, brief and character, on the model the default mate
 * starts on. A person who already has a mate of that name gets that one
 * back, so a second press makes no twin.
 */
export const createFromPlaybook = mutation({
  args: {
    organizationId: v.id("organizations"),
    playbookId: v.string(),
    timezone: v.optional(v.string()),
    locale: v.optional(v.string()),
    acceptLanguage: v.optional(v.string()),
  },
  handler: async (ctx, { organizationId, playbookId, ...browser }) => {
    const user = await activeMember(ctx, organizationId);
    if (!user) throw new ConvexError("Not authorized");
    const playbook = MATE_PLAYBOOKS.find((p) => p.id === playbookId);
    if (!playbook) throw new ConvexError("That mate is not on offer here");
    const mine = await ctx.db
      .query("mates")
      .withIndex("by_org_owner", (q) => q.eq("organizationId", organizationId).eq("ownerId", user._id))
      .collect();
    const have = mine.find((mate) => mate.name === playbook.name && mate.fromLink === undefined);
    if (have) return have._id;
    return await ctx.db.insert("mates", {
      organizationId,
      ownerId: user._id,
      name: playbook.name,
      instructions: playbook.instructions,
      model: EXECUTIVE_ASSISTANT.model,
      thinkingLevel: EXECUTIVE_ASSISTANT.thinkingLevel,
      color: randomMateColor(),
      shape: playbook.character,
      ...(browser.timezone ? { timezone: browser.timezone } : {}),
      ...(browser.locale && isLanguageTag(browser.locale) ? { locale: browser.locale } : {}),
      ...(browser.acceptLanguage && isLanguageList(browser.acceptLanguage) ? { acceptLanguage: browser.acceptLanguage } : {}),
    });
  },
});

/** "en-US", "pt-BR", "zh-Hant-TW": a browser's language tag, nothing else. */
export function isLanguageTag(tag: string): boolean {
  return tag.length <= 35 && /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(tag);
}

/** "en-US,en": navigator.languages as a list of tags. */
export function isLanguageList(list: string): boolean {
  return list.length <= 200 && list.split(",").every((tag) => isLanguageTag(tag.trim()));
}

/**
 * The mate's clock follows its owner. The zone was a snapshot from the
 * browser that created the mate; the chat reports the browser's current
 * zone whenever it opens, so a travelling owner's mate keeps their time,
 * and its routines with it. Written only when it changes. The browser's
 * languages come along, for the owner's browser identity
 * (mates/workspace.ts homeForAgent), which records them once.
 */
export const followOwnerClock = mutation({
  args: {
    mateId: v.id("mates"),
    timezone: v.string(),
    locale: v.optional(v.string()),
    acceptLanguage: v.optional(v.string()),
  },
  handler: async (ctx, { mateId, timezone, locale, acceptLanguage }) => {
    const owned = await ownedMate(ctx, mateId);
    if (!owned) throw new ConvexError("Not authorized");
    // An IANA zone name: letters, underscores and slashes, as the browser
    // reports it, and language tags. Anything else is not written.
    const patch = {
      ...(/^[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+){0,2}$/.test(timezone) && timezone.length <= 64 && owned.mate.timezone !== timezone
        ? { timezone }
        : {}),
      ...(locale && isLanguageTag(locale) && owned.mate.locale !== locale ? { locale } : {}),
      ...(acceptLanguage && isLanguageList(acceptLanguage) && owned.mate.acceptLanguage !== acceptLanguage
        ? { acceptLanguage }
        : {}),
    };
    if (Object.keys(patch).length === 0) return false;
    await ctx.db.patch(mateId, patch);
    return true;
  },
});

/**
 * The avatar a mate wears after an edit. Choosing another animal takes its
 * own avatar off; the shape it already has does not, since an app that
 * knows no avatars sends it along with a new name.
 */
function avatarAfter(mate: Doc<"mates">, patch: { shape?: string; avatarId?: Id<"mateAvatars"> | null }): Id<"mateAvatars"> | undefined {
  if (patch.avatarId !== undefined) return patch.avatarId ?? undefined;
  const reshaped = patch.shape !== undefined && shapeOf({ _id: mate._id, shape: patch.shape }) !== shapeOf(mate);
  return reshaped ? undefined : mate.avatarId;
}

export const update = mutation({
  args: {
    mateId: v.id("mates"),
    name: v.optional(v.string()),
    instructions: v.optional(v.string()),
    model: v.optional(v.string()),
    thinkingLevel: v.optional(v.string()),
    approval: v.optional(v.string()),
    icon: v.optional(v.string()),
    color: v.optional(v.string()),
    texture: v.optional(v.string()),
    shape: v.optional(v.string()),
    // Its own avatar (./avatars.ts), drawn in place of the shape; null is none.
    avatarId: v.optional(v.union(v.id("mateAvatars"), v.null())),
    showReasoning: v.optional(v.boolean()),
    voice: v.optional(v.string()),
  },
  handler: async (ctx, { mateId, ...patch }) => {
    const owned = await ownedMate(ctx, mateId);
    if (!owned) throw new ConvexError("Not authorized");
    validateSettings(patch);
    // Checked only when it changes: a mate whose model was turned off since
    // can still have its name or brief edited, and keeps running on the
    // model its owner chose until they choose another.
    const model = patch.model === undefined ? undefined : savedModel(patch.model);
    if (model !== undefined && model !== savedModel(owned.mate.model)) {
      await requireAllowedModel(ctx, owned.mate.organizationId, model);
    }
    const { avatarId: worn, organizationId, ownerId } = owned.mate;
    const avatarId = avatarAfter(owned.mate, patch);
    if (avatarId && avatarId !== worn) await takeAvatar(ctx, avatarId, organizationId, ownerId);
    await ctx.db.patch(mateId, {
      ...(patch.name !== undefined ? { name: patch.name.trim() } : {}),
      ...(patch.instructions !== undefined ? { instructions: patch.instructions.trim() } : {}),
      // Other words than the link's are its owner's own. The dialog sends them along unchanged too.
      ...(owned.mate.jobFromLink && patch.instructions !== undefined && patch.instructions.trim() !== owned.mate.instructions ? { jobFromLink: undefined } : {}),
      ...(model !== undefined ? { model } : {}),
      ...(patch.thinkingLevel !== undefined ? { thinkingLevel: patch.thinkingLevel } : {}),
      ...(patch.approval !== undefined ? { approval: approvalMode(patch.approval) } : {}),
      ...(patch.icon !== undefined ? { icon: patch.icon } : {}),
      ...(patch.color !== undefined ? { color: patch.color } : {}),
      ...(patch.texture !== undefined ? { texture: patch.texture || undefined } : {}),
      ...(patch.shape !== undefined ? { shape: patch.shape || undefined } : {}),
      ...(avatarId !== worn ? { avatarId } : {}),
      ...(patch.showReasoning !== undefined ? { showReasoning: patch.showReasoning || undefined } : {}),
      ...(patch.voice !== undefined ? { voice: patch.voice || undefined } : {}),
    });
    if (worn && avatarId !== worn) await releaseAvatar(ctx, worn);
  },
});

export const remove = mutation({
  args: { mateId: v.id("mates") },
  handler: async (ctx, { mateId }) => {
    const owned = await ownedMate(ctx, mateId);
    if (!owned) throw new ConvexError("Not authorized");
    // Its id on the Mac is kept, so a create still on its way cannot bring it back.
    const { organizationId, ownerId, clientId } = owned.mate;
    if (clientId) await ctx.db.insert("removedMateClients", { organizationId, ownerId, clientId });
    await removeMateRecords(ctx, mateId);
  },
});

/** A mate and what goes with it: its owner removing it, or deleting their account (core/users/deletion.ts). */
export async function removeMateRecords(ctx: MutationCtx, mateId: Id<"mates">): Promise<void> {
  const routines = await ctx.db
    .query("mateRoutines")
    .withIndex("by_mate", (q) => q.eq("mateId", mateId))
    .collect();
  for (const routine of routines) await ctx.db.delete(routine._id);
  // The link it was shared by opens nothing any more; mates others made of it stay theirs.
  const links = await ctx.db
    .query("mateLinks")
    .withIndex("by_mate", (q) => q.eq("mateId", mateId))
    .collect();
  for (const link of links) await deleteMateLink(ctx, link);
  // So do the lessons it came with, which were to be added once it is allowed.
  const waiting = await ctx.db
    .query("mateLinkLessons")
    .withIndex("by_mate", (q) => q.eq("mateId", mateId))
    .collect();
  for (const row of waiting) await ctx.db.delete(row._id);
  // And the copy it prepared to be shared.
  const copies = await ctx.db
    .query("mateCopies")
    .withIndex("by_mate", (q) => q.eq("mateId", mateId))
    .collect();
  for (const copy of copies) await ctx.db.delete(copy._id);
  // Its phone number stops ringing and billing with it.
  for (const line of await linesToRelease(ctx, mateId)) {
    await ctx.scheduler.runAfter(0, internal.mates.phoneActions.releaseNow, { numberId: line._id });
  }
  // A step it has under way on a Mac ends there.
  const calls = await ctx.db
    .query("mateMacCalls")
    .withIndex("by_mate", (q) => q.eq("mateId", mateId))
    .collect();
  for (const call of calls) await ctx.db.delete(call._id);
  const rings = await ctx.db
    .query("mateMacRings")
    .withIndex("by_mate", (q) => q.eq("mateId", mateId))
    .collect();
  for (const ring of rings) await ctx.db.delete(ring._id);
  // The pictures it made leave storage with it.
  await ctx.scheduler.runAfter(0, internal.mates.images.sweep, { mateId });
  // And what was said to it on a Mac.
  await ctx.scheduler.runAfter(0, internal.mates.macItems.sweep, { mateId });
  const avatarId = (await ctx.db.get(mateId))?.avatarId;
  // What it handed to outside agents goes too.
  await ctx.scheduler.runAfter(0, internal.mates.outsideAgents.sweepTasks, { mateId });
  // The cards it was working on say so.
  await ctx.scheduler.runAfter(0, internal.mates.boardWork.mateGone, { mateId });
  await ctx.db.delete(mateId);
  // Its own avatar goes with it, unless another mate wears it too.
  if (avatarId) await releaseAvatar(ctx, avatarId);
}

// ---------------------------------------------------------------------------
// The Flue proxy (src/app/api/flue/mates) and the agent's glue.

/**
 * Whether a request made in the account `selected` may reach a mate of
 * `organizationId`, whose owner has been checked. `selected` comes from the
 * cookie, which every port of a host shares: an id this server does not know
 * is another server's, and selects nothing here, so it does not refuse either.
 */
async function isSelected(ctx: QueryCtx, organizationId: Id<"organizations">, selected: string): Promise<boolean> {
  if (selected === organizationId) return true;
  const known = ctx.db.normalizeId("organizations", selected);
  return !known || !(await ctx.db.get(known));
}

// Null when the caller may not talk to this mate. The seed rides along on
// every send; Flue keeps it only when the send creates the conversation.
// The read side of the proxy. A live conversation polls this route every
// couple of seconds, and only a send needs the seed, so a read pays for the
// ownership check alone. seedFor reads the owner, the workspace, the
// Telegram chat and - for a routed mate - the whole benchmark table, which
// was running on every poll for nothing.
export const getProxyAccess = query({
  args: {
    mateId: v.id("mates"),
    selectedAccountId: v.string(),
  },
  handler: async (ctx, { mateId, selectedAccountId }) => {
    const owned = await ownedMate(ctx, mateId);
    if (!owned) return null;
    return (await isSelected(ctx, owned.mate.organizationId, selectedAccountId))
      ? { conversationId: owned.mate._id }
      : null;
  },
});

export const getProxyTarget = query({
  args: {
    mateId: v.id("mates"),
    selectedAccountId: v.string(),
  },
  handler: async (ctx, { mateId, selectedAccountId }) => {
    const owned = await ownedMate(ctx, mateId);
    if (!owned || !(await isSelected(ctx, owned.mate.organizationId, selectedAccountId))) return null;
    return await sendTargetFor(ctx, owned.mate);
  },
});

/**
 * What a send to an owned mate needs: its conversation and seed, or why it
 * may not go ahead. A send is a metered turn: the organization's credits
 * decide (billing/credits.ts). Said rather than thrown, so the proxy can
 * answer 402 and the chat can show why.
 */
export async function sendTargetFor(
  ctx: QueryCtx | MutationCtx,
  mate: Doc<"mates">
): Promise<{ conversationId: Id<"mates">; seed?: MateSeed; blocked?: string } | null> {
  const org = await ctx.db.get(mate.organizationId);
  if (!org) return null;
  const standing = await walletStanding(ctx, org, mate.ownerId);
  if (!standing.canSpend) {
    return { conversationId: mate._id, blocked: standing.blockedReason ?? "Out of credits" };
  }
  return { conversationId: mate._id, seed: await seedFor(ctx, mate) };
}

/** Whether the owner may send this mate another message, and why not. */
export const spendStanding = query({
  args: { mateId: v.id("mates") },
  handler: async (ctx, { mateId }) => {
    const owned = await ownedMate(ctx, mateId);
    if (!owned) return null;
    const org = await ctx.db.get(owned.mate.organizationId);
    if (!org) return null;
    const standing = await walletStanding(ctx, org, owned.mate.ownerId);
    return {
      canSpend: standing.canSpend,
      blockedReason: standing.blockedReason,
      available: standing.available,
    };
  },
});

/** Why no voice call can be made on this server, or null. The apps ask before they open a microphone; voice.ts checks again. */
export const callsOff = query({
  args: {},
  handler: async (ctx) => ((await ctx.auth.getUserIdentity()) && !process.env.OPENAI_API_KEY?.trim() ? VOICE_NEEDS_KEY : null),
});

// Who a voice call with a mate is for (voice.ts open): its owner, the
// organization that pays, the voice the mate has, and why it may not go ahead.
export const voiceCaller = internalQuery({
  args: { mateId: v.id("mates") },
  handler: async (ctx, { mateId }) => {
    const owned = await ownedMate(ctx, mateId);
    if (!owned) return null;
    const { organizationId, voice } = owned.mate;
    const blocked = await spendBlockedReason(ctx, organizationId, owned.user._id);
    return { userId: owned.user._id, organizationId, ...(voice ? { voice } : {}), ...(blocked ? { blocked } : {}) };
  },
});

// The same for a call with a mate that lives on the person's Mac, of which the
// server has no row: any active member, paid by the organization open there.
export const voiceMemberCaller = internalQuery({
  args: { organizationId: v.id("organizations") },
  handler: async (ctx, { organizationId }) => {
    const user = await activeMember(ctx, organizationId);
    if (!user) return null;
    const blocked = await spendBlockedReason(ctx, organizationId, user._id);
    return { userId: user._id, organizationId, ...(blocked ? { blocked } : {}) };
  },
});

/** Why a call already going may not go on, or null: asked again every few minutes of it. */
export const voiceBlocked = internalQuery({
  args: { organizationId: v.id("organizations"), userId: v.id("users") },
  handler: async (ctx, { organizationId, userId }) =>
    (await isActiveMember(ctx, organizationId, userId)) ? await spendBlockedReason(ctx, organizationId, userId) : "They are no longer in the organization.",
});

export const getForAgent = query({
  args: { mateId: v.id("mates"), secret: v.string() },
  handler: async (ctx, { mateId, secret }) => {
    requireServerSecret(secret);
    const mate = await ctx.db.get(mateId);
    if (!mate) throw new ConvexError("Mate not found");
    return await seedFor(ctx, mate);
  },
});

// The mate's view on the desktop came up (or moved): where to watch it.
export const reportScreenForAgent = mutation({
  args: { mateId: v.id("mates"), secret: v.string(), display: v.number(), streamUrl: v.string() },
  handler: async (ctx, { mateId, secret, display, streamUrl }) => {
    requireServerSecret(secret);
    const mate = await ctx.db.get(mateId);
    if (!mate) return;
    if (mate.screen?.streamUrl === streamUrl) return;
    await ctx.db.patch(mateId, { screen: { display, streamUrl, updatedAt: Date.now() } });
  },
});

/** How often a page heartbeat writes the owner's presence; closer than this is the same moment. */
const SEEN_GRANULARITY_MS = 60_000;

async function markSeen(ctx: MutationCtx, mate: Doc<"mates">): Promise<void> {
  const now = Date.now();
  if ((mate.ownerSeenAt ?? 0) > now - SEEN_GRANULARITY_MS) return;
  await ctx.db.patch(mate._id, { ownerSeenAt: now });
}

// The owner has the mate's page open and in view (a heartbeat from it).
export const markOwnerSeen = mutation({
  args: { mateId: v.id("mates") },
  handler: async (ctx, { mateId }) => {
    const owned = await ownedMate(ctx, mateId);
    if (!owned) return;
    const now = Date.now();
    if ((owned.mate.ownerInViewAt ?? 0) <= now - SEEN_GRANULARITY_MS) {
      await ctx.db.patch(mateId, { ownerInViewAt: now });
    }
    await markSeen(ctx, owned.mate);
  },
});

// The owner left the mate's chat: the page was hidden or closed, the app
// put away. From here a reply is worth a push (mates/push.ts).
export const markOwnerLeft = mutation({
  args: { mateId: v.id("mates") },
  handler: async (ctx, { mateId }) => {
    const owned = await ownedMate(ctx, mateId);
    if (owned?.mate.ownerInViewAt !== undefined) await ctx.db.patch(mateId, { ownerInViewAt: undefined });
  },
});

// A message from the owner reached the mate, on whatever channel.
export const ownerSeenForAgent = mutation({
  args: { mateId: v.id("mates"), secret: v.string() },
  handler: async (ctx, { mateId, secret }) => {
    requireServerSecret(secret);
    const mate = await ctx.db.get(mateId);
    if (mate) await markSeen(ctx, mate);
  },
});

// Called by the agent at every delivery, so the sidebar orders mates by use.
export const touchForAgent = mutation({
  args: { mateId: v.id("mates"), secret: v.string() },
  handler: async (ctx, { mateId, secret }) => {
    requireServerSecret(secret);
    const mate = await ctx.db.get(mateId);
    if (!mate) return;
    await ctx.db.patch(mateId, { lastMessageAt: Date.now() });
  },
});
