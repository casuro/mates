import { defineSchema, defineTable } from "convex/server";
import {
  editionCostFields,
  editionOrganizationFields,
  editionPhoneNumberFields,
  editionTables,
  editionUserFields,
  editionWorkspaceFields,
  withOrganizationIndexes,
  withUserIndexes,
} from "./editionTables";
import { v } from "convex/values";
import { appGithubRecord } from "./lib/appGithub";
import { botVendor, browserOutcome } from "./lib/browserOutcomes";
import { outsideKind } from "./lib/outsideKinds";
import { mateSchedule } from "./mates/schedule";

/** A lane of a project's board (mates/boardWork.ts). */
export const boardColumn = v.union(v.literal("todo"), v.literal("in_progress"), v.literal("in_review"), v.literal("done"));
/** Who made a card or does it: a person, a mate, or an outside agent, by id. */
export const boardWho = v.object({ kind: v.union(v.literal("user"), v.literal("mate"), v.literal("outside")), id: v.string() });

/** One state of a mate's own avatar (mateAvatars). */
const avatarState = v.object({
  status: v.union(v.literal("making"), v.literal("ready"), v.literal("failed")),
  storageId: v.optional(v.id("_storage")),
  callId: v.optional(v.string()),
  error: v.optional(v.string()),
});

export default defineSchema({
  storage: defineTable({
    storageId: v.string(),
    ownerId: v.string(),
    organizationId: v.optional(v.string()),
    fileName: v.string(),
    fileType: v.string(),
  })
    .index("by_storage_id", ["storageId"])
    .index("by_owner_id", ["ownerId"])
    .index("by_organization_id", ["organizationId"]),

  // Per-organization AI model overrides. `key` is either a group key
  // ("apps") or a single call-site key ("apps.ai"), both defined
  // in convex/lib/ai/registry.ts. Resolution is site -> group -> code default,
  // so the absence of a row means "use the default" and clearing an override is
  // a delete. Defaults themselves are never stored here.
  orgModelOverrides: defineTable({
    organizationId: v.id("organizations"),
    key: v.string(),
    // Must exist in convex/lib/ai/catalog.ts; validated in the mutation.
    model: v.string(),
    updatedBy: v.id("users"),
    updatedAt: v.number(),
  })
    .index("by_org_key", ["organizationId", "key"])
    .index("by_org", ["organizationId"]),

  users: withUserIndexes(defineTable({
    // Clerk user ID (primary reference). Optional to allow pre-creating user from invites
    clerkId: v.optional(v.string()),
    email: v.string(), // User's primary email
    firstName: v.optional(v.string()),
    lastName: v.optional(v.string()),
    imageUrl: v.optional(v.string()),
    lastSeenAt: v.optional(v.number()),
    // Deprecated: replaced by hasSeenProductTour. Kept because existing
    // documents still contain the field.
    hasSeenWelcomeModal: v.optional(v.boolean()),
    hasSeenProductTour: v.optional(v.boolean()),
    // When the person agreed, in the iPhone app, that what they send a
    // mate goes to the AI providers behind its model (App Store guideline
    // 5.1.2(i)); the app asks until this is set.
    aiConsentAt: v.optional(v.number()),
    syncedAt: v.number(), // When last synced from Clerk or system
    // The person deleted their account (core/users/deletion.ts): the row
    // stays for the team data that points at it, without their details.
    deletedAt: v.optional(v.number()),
    source: v.optional(
      v.union(
        v.literal("external"), // Made outside the platform, before they signed in
        v.literal("native"), // Created directly on the platform
      ),
    ),
    // An account that is shut out, and why (lib/accountHold.ts).
    suspendedAt: v.optional(v.number()),
    suspendedReason: v.optional(v.string()),
    ...editionUserFields,
  })
    .index("by_clerk_id", ["clerkId"])
    .index("by_email", ["email"])),

  organizations: withOrganizationIndexes(defineTable({
    name: v.string(),
    // An admin's switch: every mate in the org is
    // findable by its owner and siblings only, whatever its own setting.
    mateDiscoveryOwnerOnly: v.optional(v.boolean()),
    // How messages in mate channels wake mates:
    // "requests" routes them through requests and the feed; absent, the
    // plain mention wakes, with the lane only recorded.
    mateRouting: v.optional(v.literal("requests")),
    slug: v.optional(v.string()),
    domain: v.optional(v.string()),
    imageUrl: v.optional(v.string()),
    memberCount: v.optional(v.number()),
    syncedAt: v.optional(v.number()),
    // Whether members buy a phone number for their mate on their own
    // ("auto", the default when absent) or ask an admin ("admin").
    phoneNumberApproval: v.optional(v.union(v.literal("auto"), v.literal("admin"))),
    // The website given at sign-up; the logo is read off it into imageUrl
    // (core/organizations/actions.ts), and the first-run wizard waits for
    // brandingStatus: "pending" | "completed" | "failed".
    website: v.optional(v.string()),
    brandingStatus: v.optional(v.string()),
    // The built-in skills this organization disabled, by id
    // (lib/skills.ts). Its own skills carry `enabled`.
    skillsOff: v.optional(v.array(v.string())),
    ...editionOrganizationFields,
  })
    .index("by_name", ["name"])
    .index("by_slug", ["slug"])
    .index("by_domain", ["domain"])),

  // Organization memberships (Convex is the source of truth)
  memberships: defineTable({
    createdAt: v.number(),
    invitedByUserId: v.optional(v.id("users")),
    orgId: v.id("organizations"),
    role: v.union(
      // OR keep string but validate in code
      v.literal("owner"),
      v.literal("admin"),
      v.literal("recruiter"),
      v.literal("hiring_manager"),
      v.literal("interviewer"),
      v.literal("member"), // generic collaborator
      v.literal("viewer"),
    ),
    status: v.union(
      // drives access & UI behavior
      v.literal("active"), // signed-in capable (usually has clerkId)
      v.literal("external"), // Legacy, from an integration that is gone; waits for its person's yes as an invited one does
      v.literal("invited"), // invite sent; not accepted yet
      v.literal("disabled"),
    ),
    sources: v.optional(v.array(v.string())), // Track sources like "ats", "manual", "invite"
    updatedAt: v.optional(v.number()),
    userId: v.id("users"),
  })
    .index("by_org", ["orgId"])
    .index("by_user", ["userId"])
    .index("by_org_user", ["orgId", "userId"])
    .index("by_org_status", ["orgId", "status"]) // helpful for pickers
    .index("by_org_role", ["orgId", "role"]),

  // Organization invites (Convex is the source of truth)
  invites: defineTable({
    acceptedUserId: v.optional(v.id("users")), // Only set when invite is accepted
    createdAt: v.float64(),
    email: v.string(),
    // Delivery of the invitation email, recorded by the send action so the
    // Members page can show a failed send instead of hiding it.
    emailStatus: v.optional(
      v.union(v.literal("pending"), v.literal("sent"), v.literal("failed"))
    ),
    emailError: v.optional(v.string()),
    emailSentAt: v.optional(v.float64()),
    expiresAt: v.float64(),
    invitedByUserId: v.id("users"),
    invitedUserId: v.id("users"),
    membershipId: v.id("memberships"),
    orgId: v.id("organizations"),
    role: v.string(),
    status: v.string(),
    token: v.string(),
    updatedAt: v.optional(v.float64()),
  })
    .index("by_org", ["orgId"])
    .index("by_user", ["invitedUserId"])
    .index("by_status", ["status"])
    .index("by_token", ["token"]),

  // People who came from a hiring system's integration, which is gone.
  userExternalAccounts: defineTable({
    userId: v.id("users"),
    organizationId: v.id("organizations"),
    provider: v.literal("merge"),
    connectionId: v.string(),
    externalService: v.string(), // ATS provider name (greenhouse, lever, ashby, ...)
    externalObject: v.union(v.literal("user"), v.literal("candidate")),
    externalId: v.string(), // Merge user id (id from Merge response) - required
    remoteId: v.string(), // Remote ATS user identifier (remote_id from Merge response) - required
    accessRole: v.optional(v.string()),
    disabled: v.optional(v.boolean()),
    lastSyncedAt: v.number(),
    meta: v.optional(v.any()),
  })
    .index("by_org", ["organizationId"])
    .index("by_user", ["userId"])
    .index("by_provider_external", ["provider", "externalObject", "externalId"])
    .index("by_external_id", ["externalId"]) // Index for externalId lookups
    .index("by_remote_id", ["remoteId"]), // Index for remoteId lookups

  // === AI MVP (lean + extendable) =============================================

  // One immutable accounting record for each attempted provider/model call.
  // Content lives in its feature tables; raw provider usage is metadata only.
  aiCostEvents: defineTable({
    idempotencyKey: v.string(),
    occurredAt: v.number(),
    settledAt: v.optional(v.number()),
    status: v.union(v.literal("attempted"), v.literal("completed"), v.literal("failed")),
    ownerType: v.union(v.literal("platform"), v.literal("organization"), v.literal("user")),
    organizationId: v.optional(v.id("organizations")),
    userId: v.optional(v.id("users")),

    // Origin, three ways: what we asked for, who billed us, which code
    // path wrote the row. Plans and limits are written against siteKey;
    // reconciliation against an invoice uses provider; recordedBy is the
    // first question when a number looks wrong.
    siteKey: v.string(),
    costCategory: v.string(),  // snapshot of the site's category at write time
    provider: v.string(),
    recordedBy: v.string(),
    subjectType: v.optional(v.string()),
    subjectId: v.optional(v.string()),
    correlationId: v.optional(v.string()),

    // What was consumed. quantity and unit are what let a Deepgram second
    // and an OpenRouter token live in one table; the token columns are
    // filled by LLM rows only and follow OpenTelemetry's GenAI names.
    model: v.string(),
    quantity: v.optional(v.number()),
    unit: v.string(),
    inputTokens: v.optional(v.number()),
    outputTokens: v.optional(v.number()),
    cacheReadTokens: v.optional(v.number()),
    cacheWriteTokens: v.optional(v.number()),
    reasoningTokens: v.optional(v.number()),

    // What it cost us, in integer micro-USD. Floats do not sum in a
    // ledger. Negative for a correction; absent until settled.
    costMicros: v.optional(v.number()),
    costStatus: v.union(
      v.literal("pending"),
      v.literal("provider_reported"),
      v.literal("estimated"),
      v.literal("unavailable"),
      v.literal("unknown")
    ),
    error: v.optional(v.string()),

    providerRequestId: v.optional(v.string()),

    // Marks a call whose model the router picked, and the router's own
    // question; written when the row is opened, by whoever routed it.
    routed: v.optional(v.boolean()),
    ...editionCostFields,
    // Small, flat, and never load-bearing: nothing that bills, limits or
    // reconciles reads it. A field one of those needs becomes a column.
    meta: v.optional(
      v.record(v.string(), v.union(v.string(), v.number(), v.boolean()))
    ),
  })
    .index("by_time", ["occurredAt"])
    // Rows still open, oldest first: what reconcileStale pages through.
    .index("by_status_time", ["status", "occurredAt"])
    .index("by_org_time", ["organizationId", "occurredAt"])
    // A day's spend on one site, read before a call a cap applies to.
    .index("by_org_site_time", ["organizationId", "siteKey", "occurredAt"])
    .index("by_user_time", ["userId", "occurredAt"])
    // Time last, so one subject's rows over a span are one range read.
    .index("by_org_subject", ["organizationId", "subjectType", "subjectId", "occurredAt"])
    .index("by_idempotency", ["idempotencyKey"]),

  // API keys for the environment API
  apiKeys: defineTable({
    organizationId: v.id("organizations"), // Organization scoping
    name: v.string(), // User-friendly name for the key
    keyHash: v.string(), // bcrypt hash of the API key
    keyPrefix: v.string(), // First 8 characters for UI display
    isActive: v.boolean(), // Enable/disable functionality
    createdBy: v.id("users"), // User who created the key
    createdAt: v.number(), // Creation timestamp
    lastUsedAt: v.optional(v.number()), // Last usage timestamp
    usageCount: v.optional(v.number()), // Number of times used
  })
    .index("by_organization", ["organizationId"])
    .index("by_organization_active", ["organizationId", "isActive"])
    .index("by_prefix", ["keyPrefix"]),

  // An organization's skills library: know-how its agents load when a
  // task calls for it. Casuro's built-ins live in code
  // (lib/skills.ts).
  skills: defineTable({
    organizationId: v.id("organizations"),
    // The name agents know it by, from the title; unique in the org.
    slug: v.string(),
    title: v.string(),
    // The agent's catalog line: when to use it.
    description: v.string(),
    // Markdown, read by the agent only when it activates the skill.
    instructions: v.string(),
    // The agents it is provisioned to: "mate".
    targets: v.array(v.string()),
    // Off: no agent loads it.
    enabled: v.boolean(),
    createdBy: v.id("users"),
    updatedBy: v.optional(v.id("users")),
    updatedAt: v.number(),
    // Archived skills leave the library.
    archivedAt: v.optional(v.number()),
  })
    .index("by_org", ["organizationId"])
    .index("by_org_slug", ["organizationId", "slug"]),

  // ---------------------------------------------------------------------------
  // Mates (convex/mates/): a person's assistants, each a Flue conversation
  // (conversation id = mates._id) working on that person's own computer.

  mates: defineTable({
    organizationId: v.id("organizations"),
    // Mates are private to whoever made them: their mates share one desktop
    // and its logins (mateWorkspaces), which nobody else should see.
    ownerId: v.id("users"),
    name: v.string(),
    // The id the mate has on the Mac it was made on, so that making it here
    // twice gives one (mates/index.ts create).
    clientId: v.optional(v.string()),
    // Who the mate is and what it is for, in the owner's words.
    instructions: v.string(),
    // A catalog model id (convex/lib/ai/catalog.ts); absent = the default.
    model: v.optional(v.string()),
    thinkingLevel: v.optional(v.string()),
    // What the mate may do without asking its owner first (mates/defaults.ts
    // APPROVAL_MODES). Absent is "ask".
    approval: v.optional(v.union(v.literal("ask"), v.literal("edits"), v.literal("auto"), v.literal("full"))),
    // ICON_CHOICES / COLOR_CHOICES ids (src/components/panel/agent-visuals).
    icon: v.optional(v.string()),
    color: v.optional(v.string()),
    // Unused: what a mate was made of before there were only animals.
    texture: v.optional(v.string()),
    // The animal it is (lib/agentLooks.ts MASCOT_CHARACTERS), or a shape from
    // before; what to draw is shapeOf there, never this by itself.
    shape: v.optional(v.string()),
    // An avatar its owner had made, drawn in place of the shape, which stays
    // for apps that know no other and for an avatar that is gone.
    avatarId: v.optional(v.id("mateAvatars")),
    // Whether the chat shows the mate's reasoning and tool calls, or only
    // what it says. Absent is off: the answer, not the working.
    showReasoning: v.optional(v.boolean()),
    // How it sounds on a call, one of src/lib/mate-chat/voices.ts; absent is
    // the default.
    voice: v.optional(v.string()),
    // The owner's IANA time zone when the mate was made; routines are
    // scheduled in it.
    timezone: v.optional(v.string()),
    // The owner's browser language (navigator.language) and its list
    // ("en-US,en", navigator.languages), reported with the zone; what the
    // owner's browser identity is recorded with (mateWorkspaces.browserHome).
    locale: v.optional(v.string()),
    acceptLanguage: v.optional(v.string()),
    lastMessageAt: v.optional(v.number()),
    // When the owner last had the mate in front of them: its page open and
    // visible, or a message from them on any channel. What the mate goes by
    // when deciding whether the chat is enough to reach them.
    // Whether this mate takes requests for its owner : true pins it, false
    // turns it off; unset, the mate its owner was last with does.
    receivesRequests: v.optional(v.boolean()),
    ownerSeenAt: v.optional(v.number()),
    // When a page or the phone app last had this mate's chat in view: only
    // their heartbeat writes it, and leaving clears it. A push for a reply
    // is skipped while it is fresh (mates/push.ts); a sent message does not
    // count, since the phone may go straight back into a pocket.
    ownerInViewAt: v.optional(v.number()),
    // The mate's own view on the owner's desktop (apps/agents/flue
    // sandboxes/browser.ts): the noVNC page for its display, with its key.
    // Reported by the agent; only meaningful while the desktop runs.
    screen: v.optional(
      v.object({
        display: v.number(),
        streamUrl: v.string(),
        updatedAt: v.number(),
      }),
    ),
    // The mate's card, shaped like an A2A Agent
    // Card so it can be served as one later: what it is for, and its
    // skills with tags others search by.
    description: v.optional(v.string()),
    skills: v.optional(
      v.array(
        v.object({
          id: v.string(),
          name: v.string(),
          description: v.optional(v.string()),
          tags: v.array(v.string()),
        }),
      ),
    ),
    // Who can find and contact the mate: its owner and their other mates
    // ("owner", the default when absent), or anyone in the org ("org").
    // Findable grants no data; sharing is mateSharingPolicies.
    discoverable: v.optional(v.union(v.literal("owner"), v.literal("org"))),
    // The link it was added from (mates/links.ts), which may be gone since.
    // Such a mate is locked until its owner allows it (mates/locked.ts).
    fromLink: v.optional(v.id("mateLinks")),
    // When its owner did. Only said of a mate with fromLink.
    allowedAt: v.optional(v.number()),
    // Its instructions are still those of the link: somebody else's words. Its
    // owner changing them makes them theirs.
    jobFromLink: v.optional(v.literal(true)),
  })
    .index("by_org", ["organizationId"])
    .index("by_org_owner", ["organizationId", "ownerId"])
    .index("by_owner_client", ["organizationId", "ownerId", "clientId"]),

  // One-shot codes that bind a Telegram chat to a mate. The owner starts a
  // link in Casuro, opens t.me with the code, and the first /start spends
  // it: the chat is only ever bound by someone holding a code we issued to
  // that owner, which is what keeps strangers out of a machine holding
  // their logins.
  // Which catalog models an organization allows. A row exists only where
  // someone has decided against the default, which is that every catalog
  // model is available; turning one off hides it from every task picker.
  orgModelAccess: defineTable({
    organizationId: v.id("organizations"),
    modelId: v.string(),
    enabled: v.boolean(),
    updatedAt: v.number(),
  })
    .index("by_org", ["organizationId"])
    .index("by_org_model", ["organizationId", "modelId"]),

  // The model registry: one row per model we can call, synced from
  // OpenRouter (prices, modalities, context, what parameters it accepts)
  // and from artificialanalysis.ai (how capable and how fast it is).
  // OpenRouter is the source of truth for what a model *is*; the catalog
  // (convex/lib/ai/catalog.ts) decides which of them we allow.
  aiModels: defineTable({
    /** OpenRouter slug, e.g. "anthropic/claude-opus-5". */
    modelId: v.string(),
    name: v.string(),
    provider: v.string(),
    description: v.optional(v.string()),

    // --- from OpenRouter ---
    contextLength: v.optional(v.number()),
    maxCompletionTokens: v.optional(v.number()),
    /** "text" | "image" | "file" | "audio". */
    inputModalities: v.array(v.string()),
    outputModalities: v.array(v.string()),
    /** USD per 1M tokens. */
    price1mInput: v.number(),
    price1mOutput: v.number(),
    price1mCacheRead: v.optional(v.number()),
    price1mCacheWrite: v.optional(v.number()),
    supportsTools: v.boolean(),
    supportsReasoning: v.boolean(),
    /** The least it can be told to think: "none" where it can be off. Absent when OpenRouter does not say. */
    lowestEffort: v.optional(v.string()),
    supportsStructuredOutputs: v.boolean(),
    /** OpenRouter's own listing date, for "new" badges and ordering. */
    releasedAt: v.optional(v.number()),

    // --- from artificialanalysis.ai, where the model is measured ---
    intelligence: v.optional(v.number()),
    codingIndex: v.optional(v.number()),
    mathIndex: v.optional(v.number()),
    outputTokensPerSecond: v.optional(v.number()),
    timeToFirstTokenSeconds: v.optional(v.number()),
    /** USD for one typical turn; see TASK_PROFILE in lib/ai/routing.ts. */
    costPerTask: v.optional(v.number()),
    /** The Artificial Analysis row this was measured from. */
    aaSlug: v.optional(v.string()),

    /** True when the catalog offers this model; the rest are browsable. */
    inCatalog: v.boolean(),
    /** Catalog tier, when it is one of ours. */
    tier: v.optional(v.string()),
    syncedAt: v.number(),
  })
    .index("by_model", ["modelId"])
    .index("by_catalog", ["inCatalog"]),

  mateTelegramCodes: defineTable({
    organizationId: v.id("organizations"),
    ownerId: v.id("users"),
    code: v.string(),
    expiresAt: v.number(),
    usedAt: v.optional(v.number()),
  }).index("by_code", ["code"]).index("by_owner", ["organizationId", "ownerId"]),

  // A Telegram chat belongs to a person, not to one of their mates: they
  // link once, and a row of buttons under the keyboard switches which mate
  // is listening. activeMateId is what that switch sets.
  mateTelegramChats: defineTable({
    organizationId: v.id("organizations"),
    ownerId: v.id("users"),
    chatId: v.number(),
    activeMateId: v.optional(v.id("mates")),
    linkedAt: v.number(),
  })
    .index("by_chat", ["chatId"])
    .index("by_owner", ["organizationId", "ownerId"]),

  // The computer a person's mates share: one cloud machine per person
  // per organization. The Flue agents write here when they start or
  // reconnect it (mates.workspace.*); the mate page reads the stream URL.
  mateWorkspaces: defineTable({
    organizationId: v.id("organizations"),
    userId: v.id("users"),
    sandboxId: v.optional(v.string()),
    // What the browser engine keeps for the owner between launches, as JSON
    // (apps/agents/flue src/sandboxes/browser-engine.ts): handed back at
    // every launch, whatever computer it runs on.
    browserIdentity: v.optional(v.string()),
    // The rest of that identity, recorded with it (mates/workspace.ts):
    // the screen and Firefox major the config was generated for, and the
    // owner's timezone and languages from their own browser, which the
    // page is told. `defaulted` says the
    // owner's browser had not reported them and the defaults stood in.
    browserHome: v.optional(
      v.object({
        screen: v.string(),
        timezone: v.string(),
        locale: v.string(),
        acceptLanguage: v.string(),
        engineMajor: v.string(),
        defaulted: v.boolean(),
        at: v.number(),
      })
    ),
    ...editionWorkspaceFields,
    // Unused: streams are per mate now (mates.screen). Kept so rows from
    // the shared-stream days still validate.
    streamUrl: v.optional(v.string()),
    status: v.union(
      v.literal("off"),
      v.literal("starting"),
      v.literal("running"),
    ),
    updatedAt: v.number(),
  }).index("by_org_user", ["organizationId", "userId"]),

  // What was said to a Dynamic mate on its owner's Mac while that Mac
  // answered (mates/macItems.ts): beside the
  // conversation Flue holds, which takes no words without a turn. Written
  // by the desktop app, shown in the chat by time, given to the mate at its
  // next turn; swept with its mate.
  mateMacItems: defineTable({
    mateId: v.id("mates"),
    organizationId: v.id("organizations"),
    // Made on the Mac, for ever: the same one again is a repeat.
    itemId: v.string(),
    deviceId: v.string(),
    deviceName: v.string(),
    // The order of arrival here, per mate, from 1: what the mate's cursor
    // counts in, since words arrive late with old times. 0 is one the mate
    // was told the old way, packed into a message: never given again.
    seq: v.number(),
    // When it was said, in milliseconds, by this side's clock.
    at: v.number(),
    role: v.union(v.literal("user"), v.literal("mate")),
    text: v.string(),
    agent: v.optional(v.union(v.literal("claude"), v.literal("codex"))),
    // Not said in the chat, so only the mate is given it: its notes on that
    // Mac as they were when copied, or a line on what happened ("You said
    // yes: ..."). Absent is a message.
    kind: v.optional(v.union(v.literal("notes"), v.literal("event"))),
    // The reply after which its copy to share was ready: the chat shows it there.
    share: v.optional(v.literal(true)),
  })
    .index("by_mate_item", ["mateId", "itemId"])
    .index("by_mate_seq", ["mateId", "seq"])
    .index("by_mate_kind_seq", ["mateId", "kind", "seq"])
    .index("by_mate_at", ["mateId", "at"]),

  // One step a mate answered by Casuro takes on its owner's Mac, while it is
  // under way (mates/macCalls.ts): asked by the Flue host, taken and
  // answered by the desktop app that sent the message. Gone once read.
  mateMacCalls: defineTable({
    mateId: v.id("mates"),
    // The mate's, never the caller's: only this person's app sees the call.
    ownerId: v.id("users"),
    organizationId: v.id("organizations"),
    // The running app the message came from, by the id it made at its start.
    macId: v.string(),
    op: v.string(),
    // JSON.
    args: v.string(),
    // "ended" is a call given up on after the Mac took it, kept so the Mac
    // sees that it should stop.
    status: v.union(v.literal("waiting"), v.literal("taken"), v.literal("done"), v.literal("failed"), v.literal("ended")),
    result: v.optional(v.string()),
    createdAt: v.number(),
    takenAt: v.optional(v.number()),
    beatAt: v.optional(v.number()),
  })
    .index("by_owner_mac_status", ["ownerId", "macId", "status"])
    .index("by_mate", ["mateId"]),

  // One call a mate at work on its owner's Mac asked for
  // (mates/phoneFromMac.ts), written before anything rings, so the same
  // `key` never rings twice. `ring` names the call's room.
  mateMacRings: defineTable({
    mateId: v.id("mates"),
    key: v.string(),
    ring: v.string(),
    createdAt: v.number(),
    // What the Mac was told. Absent while the host is being asked.
    answer: v.optional(
      v.union(
        v.object({ placed: v.literal(true), to: v.string(), from: v.string(), note: v.string() }),
        v.object({ placed: v.literal(false), reason: v.string() }),
      ),
    ),
    // When what came of it went to the mate in Casuro, since no Mac took it.
    givenAt: v.optional(v.number()),
  })
    .index("by_mate", ["mateId"])
    .index("by_mate_key", ["mateId", "key"])
    .index("by_ring", ["ring"]),

  // The Mac's id of a mate its owner removed (mates.clientId): a Mac that
  // asks for it again, not knowing, is refused rather than given a new one.
  removedMateClients: defineTable({
    organizationId: v.id("organizations"),
    ownerId: v.id("users"),
    clientId: v.string(),
  }).index("by_owner_client", ["organizationId", "ownerId", "clientId"]),

  // A picture a mate made with generate_image (mates/images.ts): the bytes
  // in file storage, shown in the reply from storage's own address. Written
  // by the Flue host; swept with its mate.
  mateImages: defineTable({
    mateId: v.id("mates"),
    organizationId: v.id("organizations"),
    ownerId: v.id("users"),
    storageId: v.id("_storage"),
    prompt: v.string(),
    model: v.string(),
    mediaType: v.string(),
    bytes: v.number(),
    createdAt: v.number(),
    // The address the reply shows it from, so a reply can name the model
    // and the description behind a picture (images.details). Absent on
    // the first pictures made.
    url: v.optional(v.string()),
    // Its size in pixels, so a reply holds its exact shape before it has
    // loaded. Absent when the host could not read it, and on older ones.
    width: v.optional(v.number()),
    height: v.optional(v.number()),
  })
    .index("by_mate", ["mateId"])
    .index("by_storage", ["storageId"])
    .index("by_url", ["url"]),

  // An avatar a person had made for a mate (mates/avatars.ts): up to four
  // drafts, then one character in three states, each a file in storage. A
  // slot being made holds the id of the call making it, so an answer to a
  // call since replaced is dropped. usedAt is set while a mate wears it;
  // without it the row is a draft, and is cleaned up a day after its last change.
  mateAvatars: defineTable({
    organizationId: v.id("organizations"),
    userId: v.id("users"),
    // Made here, or on the person's Mac and only kept here.
    by: v.union(v.literal("cloud"), v.literal("mac")),
    words: v.string(),
    references: v.array(v.id("_storage")),
    drafts: v.array(v.object({ callId: v.optional(v.string()), storageId: v.optional(v.id("_storage")) })),
    pick: v.optional(v.number()),
    // The character every state is made from: the picked draft made again in full.
    master: v.optional(v.id("_storage")),
    states: v.optional(v.object({ standing: avatarState, laptop: avatarState, phone: avatarState })),
    status: v.union(v.literal("drafting"), v.literal("drafted"), v.literal("making"), v.literal("ready"), v.literal("failed")),
    error: v.optional(v.string()),
    usedAt: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_org_user", ["organizationId", "userId"])
    .index("by_user", ["userId"])
    .index("by_used", ["usedAt", "updatedAt"]),

  // A picture uploaded before its mate is known (one a model drew in its
  // own reply): held here until mates/images.ts `save` claims it, and
  // deleted from storage within the hour if nothing does (sweepStaged).
  stagedMateImages: defineTable({
    storageId: v.id("_storage"),
    stagedAt: v.number(),
  })
    .index("by_storage", ["storageId"])
    .index("by_staged", ["stagedAt"]),

  // The last backup of one mate view's Chrome profile on a person's desktop
  // (mates/mateProfiles.ts): a zstd tar in file storage, so a desktop that
  // is gone comes back signed in. One row per workspace key and display;
  // display 0 (never a mate's) holds the desktop's cookie jar and view
  // allocation instead. Written by the Flue host, never by a page.
  mateProfiles: defineTable({
    workspaceKey: v.string(),
    display: v.number(),
    storageId: v.id("_storage"),
    // sha256 of the archive, so a desktop can tell its copy is current.
    hash: v.string(),
    bytes: v.number(),
    // The Chrome that wrote it ("149"); empty for the jar.
    chromeMajor: v.string(),
    at: v.number(),
  }).index("by_workspace_display", ["workspaceKey", "display"]),

  // Which mate is working on a site (an eTLD+1) on a person's computer
  // right now (mates/siteLeases.ts): one at a time, so two mates never act
  // on the same account at once. Short-lived, renewed by every browser
  // action, dropped when the mate moves to another site or its turn ends.
  mateSiteLeases: defineTable({
    workspaceKey: v.string(),
    domain: v.string(),
    mateId: v.id("mates"),
    expiresAt: v.number(),
  })
    .index("by_workspace_domain", ["workspaceKey", "domain"])
    .index("by_workspace_mate", ["workspaceKey", "mateId"]),

  // Scheduled instructions for a mate ("every morning at 7, brief me"). The
  // mate creates them from chat; a cron (mates.routines.tick) fires them.
  // A plugin the owner has added for their mates (lib/matePlugins is the
  // catalog). Per owner, not per mate: mates of one owner already share a
  // desktop and its logins, so they share what that desktop can reach.
  //
  // No credential lives here. When plugins start carrying tokens, those
  // belong somewhere encrypted, not in a row the app reads freely.
  matePlugins: defineTable({
    organizationId: v.id("organizations"),
    ownerId: v.id("users"),
    // A lib/matePlugins id ("notion", "telegram", ...).
    pluginId: v.string(),
    status: v.union(
      // On: the mates may use it.
      v.literal("added"),
      // Added, but still waiting for the owner to authorise it.
      v.literal("needs_auth"),
    ),
    addedAt: v.number(),
    // Why it is not working, for the panel.
    lastError: v.optional(v.string()),
  })
    .index("by_owner", ["organizationId", "ownerId"])
    .index("by_owner_plugin", ["organizationId", "ownerId", "pluginId"]),

  // The owner's sign-in to a plugin (mates/pluginConnections.ts): its
  // remote MCP server, or the product's own OAuth app (Slack). The client
  // we registered or hold, and the tokens, encrypted at rest and only ever
  // decrypted for the mate's own requests. Per owner like matePlugins,
  // since an owner's mates share one desktop and its logins. A direct
  // app's row also says who signed in (`account`, as that product's
  // webhooks name a sender), which mate answers there, and the way back.
  matePluginConnections: defineTable({
    organizationId: v.id("organizations"),
    ownerId: v.id("users"),
    pluginId: v.string(),
    resource: v.string(),
    authorizationServer: v.string(),
    tokenEndpoint: v.string(),
    clientId: v.string(),
    encryptedAccessToken: v.string(),
    encryptedRefreshToken: v.optional(v.string()),
    expiresAt: v.optional(v.number()),
    scope: v.optional(v.string()),
    connectedAt: v.number(),
    refreshedAt: v.optional(v.number()),
    lastError: v.optional(v.string()),
    account: v.optional(v.object({ teamId: v.string(), userId: v.string() })),
    mateId: v.optional(v.id("mates")),
    dmChannelId: v.optional(v.string()),
  })
    .index("by_owner_plugin", ["organizationId", "ownerId", "pluginId"])
    .index("by_account", ["pluginId", "account.teamId", "account.userId"]),

  // A mate's own phone number: bought from a carrier (Telnyx or Plivo) onto
  // our SIP trunk. One per mate. "provisioning" holds the mate's place while
  // the purchase runs, so a second click cannot buy a second number;
  // "releasing" keeps it answering until the period it was paid for ends.
  matePhoneNumbers: defineTable({
    organizationId: v.id("organizations"),
    ownerId: v.id("users"),
    mateId: v.id("mates"),
    status: v.union(v.literal("provisioning"), v.literal("active"), v.literal("releasing"), v.literal("released")),
    /** E.164. */
    phoneNumber: v.string(),
    /** Where the number was bought; absent on numbers bought before Plivo, which are Telnyx's. */
    carrier: v.optional(v.union(v.literal("telnyx"), v.literal("plivo"))),
    /** The number's id at its carrier (Plivo's is the digits). */
    carrierNumberId: v.optional(v.string()),
    /** Telnyx's id on numbers bought before `carrierNumberId`. */
    telnyxNumberId: v.optional(v.string()),
    /**
     * What carries this number's calls, which follows the carrier's
     * connection it sits on: OpenAI's own SIP,
     * or LiveKit where absent.
     */
    callRoute: v.optional(v.literal("openai")),
    /**
     * Times a purchase that did not come to an end was looked into
     * (mates/phoneActions.ts settlePurchase). While the row is provisioning,
     * `carrier`, `callRoute` and `phoneNumber` say what was ordered, and no
     * `carrier` that nothing was.
     */
    settleAttempts: v.optional(v.number()),
    // The owner's own phone, proven by calling the mate with a code shown
    // in Casuro. A call from it is the owner; anything acting on their
    // accounts also asks for the PIN, since caller ID can be spoofed.
    ownerCallerNumber: v.optional(v.string()),
    ownerVerifiedAt: v.optional(v.number()),
    // When the mate last rang the owner on its own initiative (a call
    // worth telling them about while they were away): at most once an hour.
    selfRingAt: v.optional(v.number()),
    verification: v.optional(v.object({ codeHash: v.string(), expiresAt: v.number(), failures: v.number() })),
    pinHash: v.optional(v.string()),
    pinSalt: v.optional(v.string()),
    pinFailures: v.optional(v.number()),
    pinLockedUntil: v.optional(v.number()),
    enabledAt: v.number(),
    releaseAt: v.optional(v.number()),
    releasedAt: v.optional(v.number()),
    // Who asked for the number, or the admin who approved it.
    agreedAt: v.optional(v.number()),
    agreedBy: v.optional(v.id("users")),
    ...editionPhoneNumberFields,
  })
    .index("by_number", ["phoneNumber"])
    .index("by_mate", ["mateId"])
    .index("by_owner", ["organizationId", "ownerId"]),

  // A member asking an admin for a number for their mate, when the
  // organization requires approval. One open request per mate; the number
  // is not held at Telnyx while it waits, and nothing is charged until an
  // admin approves (mates/phoneActions.ts approve).
  matePhoneRequests: defineTable({
    organizationId: v.id("organizations"),
    mateId: v.id("mates"),
    requesterId: v.id("users"),
    /** The number picked, E.164, and its area code for a substitute. */
    phoneNumber: v.string(),
    areaCode: v.string(),
    status: v.union(v.literal("pending"), v.literal("approved"), v.literal("declined"), v.literal("cancelled")),
    requestedAt: v.number(),
    decidedBy: v.optional(v.id("users")),
    decidedAt: v.optional(v.number()),
    declineReason: v.optional(v.string()),
    /** The number actually bought on approval, when it had to differ. */
    boughtNumber: v.optional(v.string()),
    /** When the member agreed to the price, before asking. */
    agreedAt: v.optional(v.number()),
  })
    .index("by_org_status", ["organizationId", "status"])
    .index("by_mate", ["mateId"]),

  // One row per call on a mate's number, either way. The voice agent opens
  // it when the call connects and closes it when the call ends; what the
  // call cost is in the ledger under the same room name.
  matePhoneCalls: defineTable({
    organizationId: v.id("organizations"),
    ownerId: v.id("users"),
    mateId: v.id("mates"),
    numberId: v.id("matePhoneNumbers"),
    direction: v.union(v.literal("inbound"), v.literal("outbound")),
    /** The other end, E.164, or "anonymous" when withheld. */
    otherParty: v.string(),
    role: v.union(v.literal("owner"), v.literal("guest")),
    livekitRoom: v.string(),
    startedAt: v.number(),
    endedAt: v.optional(v.number()),
    seconds: v.optional(v.number()),
    /** What came of it, in a word: "answered", "message", "refused", "missed", "failed". */
    outcome: v.optional(v.string()),
    summary: v.optional(v.string()),
    /** When the owner was last seen with the mate (mates.ownerSeenAt), as the call closed. */
    ownerSeenAt: v.optional(v.number()),
    /** The message a caller left (take_message), as given. */
    message: v.optional(v.object({ callerName: v.string(), reachAt: v.string(), text: v.string() })),
    transcript: v.optional(
      v.array(v.object({ speaker: v.union(v.literal("caller"), v.literal("mate")), text: v.string(), at: v.number() })),
    ),
    /**
     * Whether the mate has been told (the phone.call signal): "pending"
     * from the moment the call closes, "sent" once Flue took it, "failed"
     * after a day of tries. Calls closed before this was kept have none.
     */
    reportState: v.optional(v.union(v.literal("pending"), v.literal("sent"), v.literal("failed"))),
    reportAttempts: v.optional(v.number()),
    reportError: v.optional(v.string()),
    reportedAt: v.optional(v.number()),
  })
    .index("by_mate_started", ["mateId", "startedAt"])
    .index("by_room", ["livekitRoom"]),

  // The greeting above the Home prompt (convex/lib/homeGreeting.ts): the
  // last one written for a person in an account, and the part of which day
  // it was written for, so a visit in the same part reads it back instead
  // of running the model again.
  homeGreetings: defineTable({
    userId: v.id("users"),
    organizationId: v.id("organizations"),
    text: v.string(),
    // "<local date>:<part of day>", lib/homeGreeting.ts greetingSlot.
    slot: v.string(),
    generatedAt: v.number(),
  }).index("by_user_org", ["userId", "organizationId"]),

  mateRoutines: defineTable({
    mateId: v.id("mates"),
    organizationId: v.id("organizations"),
    title: v.string(),
    prompt: v.string(),
    schedule: mateSchedule,
    // It came with a mate added from a link: somebody else wrote it.
    fromLink: v.optional(v.literal(true)),
    status: v.union(v.literal("active"), v.literal("paused")),
    nextRunAt: v.number(),
    // One occurrence keeps its identity and payload through HTTP retries.
    pending: v.optional(v.object({ occurrenceAt: v.number(), payload: v.optional(v.string()), attempts: v.optional(v.number()) })),
    lastRunAt: v.optional(v.number()),
    // Why the last run did not go out, for the panel.
    lastError: v.optional(v.string()),
  })
    .index("by_mate", ["mateId"])
    .index("by_status_next", ["status", "nextRunAt"]),

  // Mates channels: people and mates of one org in
  // a thread together. Principals are named by string ids that would
  // survive federation (convex/lib/mateChannels.ts principalId), never by
  // a bare row id.
  mateChannels: defineTable({
    organizationId: v.id("organizations"),
    type: v.union(v.literal("public"), v.literal("private"), v.literal("direct")),
    // Absent for a direct channel.
    name: v.optional(v.string()),
    purpose: v.optional(v.string()),
    createdBy: v.string(),
    // The 1:1 Flue conversation whose request opened the channel (a mate's
    // conversation id is its mates._id), so results can be reported back.
    originConversationId: v.optional(v.string()),
    // Who pays for agent turns here: a user principal.
    chargeTo: v.string(),
    // The seq of the newest event; the next one is lastSeq + 1.
    lastSeq: v.number(),
    createdAt: v.number(),
    // When the opener last reported back: until a person posts again,
    // an agent's post wakes only who it mentions.
    reportedAt: v.optional(v.number()),
    // When the feed next screens the posts waiting here (mates/feed.ts).
    feedScreenAt: v.optional(v.number()),
    // When it was deleted (channels.ts destroy): nobody is in it and nobody
    // can find it; its events stay as the audit log.
    deletedAt: v.optional(v.number()),
  })
    .index("by_org_type", ["organizationId", "type"])
    // An agent's channels opened in the last day (LIMITS).
    .index("by_creator_time", ["createdBy", "createdAt"]),

  // Append-only: a channel's history and the audit log in one table.
  // Events outside any channel (a refused discovery, a refused dispatch)
  // have no channelId and seq 0.
  mateChannelEvents: defineTable({
    organizationId: v.id("organizations"),
    channelId: v.optional(v.id("mateChannels")),
    seq: v.number(),
    // channel.message, channel.member, channel.invite, channel.share,
    // channel.approval, channel.policy, channel.report, channel.notify;
    // directory.denied, dispatch.denied outside a channel.
    type: v.string(),
    senderId: v.string(),
    senderKind: v.union(v.literal("user"), v.literal("agent")),
    body: v.optional(v.string()),
    attrs: v.optional(
      v.object({
        targetId: v.optional(v.string()),
        scope: v.optional(v.string()),
        level: v.optional(v.string()),
        hop: v.optional(v.number()),
        idempotencyKey: v.optional(v.string()),
        mentions: v.optional(v.array(v.string())),
        reason: v.optional(v.string()),
        // A channel.share from use_ability: which ability, and the names of
        // its arguments (never values).
        ability: v.optional(v.string()),
        argKeys: v.optional(v.array(v.string())),
        // The human message whose turn budget this event draws on.
        budgetEventId: v.optional(v.string()),
        // The router's lane for a message,
        // and the request a message or a channel.request event belongs to.
        lane: v.optional(v.union(v.literal("request"), v.literal("post"), v.literal("none"))),
        requestId: v.optional(v.string()),
        // A channel.request event: the state the request moved to.
        state: v.optional(v.string()),
      }),
    ),
    createdAt: v.number(),
  })
    .index("by_channel_seq", ["channelId", "seq"])
    .index("by_org_time", ["organizationId", "createdAt"])
    .index("by_sender_time", ["senderId", "createdAt"])
    // A mate's directory lookups in the last hour, by type (the discovery limit).
    .index("by_sender_type_time", ["senderId", "type", "createdAt"]),

  // Who is in a channel now, derived from channel.member events.
  mateChannelMembers: defineTable({
    organizationId: v.id("organizations"),
    channelId: v.id("mateChannels"),
    principalId: v.string(),
    kind: v.union(v.literal("user"), v.literal("agent")),
    // The row behind the principal, for joins and indexes.
    userId: v.optional(v.id("users")),
    mateId: v.optional(v.id("mates")),
    // 100 owner, 50 admin, 10 participant, 0 observer; agents never above 10.
    power: v.number(),
    joinedAt: v.number(),
    // The first event this member may read (history from their join on).
    historyFromSeq: v.number(),
    mutedAt: v.optional(v.number()),
    // A mate's open word to its owner (tell_owner): when it last carried
    // something here to its owner's conversation and no answer has come
    // back yet. Cleared by the owner posting here or the mate posting from
    // the owner's own turn; one at a time, so a channel cannot keep
    // ringing an owner.
    notifiedOwnerAt: v.optional(v.number()),
    // Opening the notice reads it without answering the request.
    notifiedOwnerReadAt: v.optional(v.number()),
    // A person's feed setting here:
    // posts that concern them (the default), every post, or none.
    watch: v.optional(v.union(v.literal("relevant"), v.literal("all"), v.literal("off"))),
  })
    .index("by_channel", ["channelId"])
    .index("by_channel_principal", ["channelId", "principalId"])
    .index("by_principal", ["principalId"])
    .index("by_org", ["organizationId"]),

  // Every time the room service woke a mate in a channel
  // (convex/mates/channelWake.ts): what the turn budgets and the mention
  // hop cap count, and the key that makes a wake happen once per
  // (event, mate). Never read by a model.
  // A request from one principal to one mate: its states follow A2A's task, it knows
  // where its answer goes, and every open state has a due time. Moved only
  // by mates/requests.ts.
  mateRequests: defineTable({
    organizationId: v.id("organizations"),
    channelId: v.id("mateChannels"),
    // Groups a request with its follow-ups (A2A contextId).
    contextId: v.string(),
    // One message that asked several mates; its answers return together.
    groupId: v.optional(v.string()),
    // A request a mate opened to answer another: its parent, the root of
    // the tree (whose turns every request in it spends), and how deep.
    parentId: v.optional(v.id("mateRequests")),
    rootId: v.optional(v.id("mateRequests")),
    depth: v.number(),
    askerId: v.string(),
    askerKind: v.union(v.literal("user"), v.literal("agent")),
    askerUserId: v.id("users"),
    askerMateId: v.optional(v.id("mates")),
    // Where updates go: the asking mate's conversation (its 1:1, or its
    // channel conversation for a request it opened while answering one).
    // Absent when a person asked in the channel, which shows the answer.
    returnTo: v.optional(v.string()),
    targetMateId: v.id("mates"),
    targetUserId: v.id("users"),
    question: v.string(),
    // The message that created it, when one did.
    eventId: v.optional(v.id("mateChannelEvents")),
    state: v.union(
      v.literal("submitted"),
      v.literal("working"),
      v.literal("input_required"),
      v.literal("completed"),
      v.literal("rejected"),
      v.literal("expired"),
      v.literal("canceled"),
      v.literal("failed"),
    ),
    // Whether the state is open: what the indexes below find.
    open: v.boolean(),
    waitingOn: v.optional(v.union(v.literal("owner"), v.literal("asker"), v.literal("child"))),
    // The open question, to the owner or to the asker, and when it was put.
    pendingQuestion: v.optional(v.string()),
    askedAt: v.optional(v.number()),
    reminded: v.optional(v.boolean()),
    answer: v.optional(v.string()),
    // Why it failed, was declined or expired.
    reason: v.optional(v.string()),
    // Model turns spent; counted on the root.
    turns: v.number(),
    dueAt: v.optional(v.number()),
    // Who pays for its turns: the person behind the asker.
    chargeTo: v.string(),
    createdAt: v.number(),
    updatedAt: v.number(),
    // Set once the asker was told of the final state (or the group's).
    returnedAt: v.optional(v.number()),
  })
    .index("by_channel_open", ["channelId", "open", "createdAt"])
    .index("by_open_due", ["open", "dueAt"])
    .index("by_group", ["groupId"])
    .index("by_parent", ["parentId"])
    .index("by_asker_time", ["askerId", "createdAt"])
    .index("by_asker_mate_time", ["askerMateId", "createdAt"])
    .index("by_target_time", ["targetMateId", "createdAt"])
    .index("by_target_user_open", ["targetUserId", "open", "waitingOn"])
    .index("by_org", ["organizationId"]),

  // An agent outside Casuro (Grok Bot first) one person's mates may hand
  // work to (mates/outsideAgents.ts, docs/mcp-server.md "Outside agents").
  // Its bearer token opens three tools at /mcp/agents and nothing else;
  // only the token's hash is kept. Dots has none: ChatGPT signs in as the
  // person, at /mcp/dots (mates/dots.ts).
  mateOutsideAgents: defineTable({
    organizationId: v.id("organizations"),
    ownerId: v.id("users"),
    name: v.string(),
    kind: outsideKind,
    tokenHash: v.optional(v.string()), // sha256 hex
    enabled: v.boolean(),
    // Its owner said "Always allow": their mates' tasks go to it without asking.
    autoSend: v.optional(v.boolean()),
    createdAt: v.number(),
    lastSeenAt: v.optional(v.number()),
    // The webhook that wakes it, and its key as the vault seals it (mates/outsideRing.ts); neither for a kind nothing wakes.
    webhookUrl: v.optional(v.string()),
    webhookKeySealed: v.optional(v.string()),
  })
    .index("by_token", ["tokenHash"])
    .index("by_org_owner", ["organizationId", "ownerId"])
    .index("by_owner_kind", ["ownerId", "kind"]),

  // Where ChatGPT asked to be called when a task waits for a person's dots
  // (mates/dots.ts). The id is a hash of the person, the address and the
  // event; the secret that signs each call is sealed by the vault. With no
  // expiresAt it does not end. lastOkAt is when it was last verified, renewed
  // or took an event; refusedSince the first refusal after that. They stay
  // when Dots is removed, so connecting it again works at once.
  mateDotSubscriptions: defineTable({
    ownerId: v.id("users"),
    subscriptionId: v.string(),
    url: v.string(),
    secretSealed: v.string(),
    expiresAt: v.optional(v.number()),
    lastOkAt: v.number(),
    refusedSince: v.optional(v.number()),
    createdAt: v.number(),
  })
    .index("by_owner", ["ownerId"])
    .index("by_subscription", ["subscriptionId"]),

  // Which MCP door an OAuth client signed in at first (mates/dots.ts):
  // "tasks" is /mcp/dots, "mates" is /mcp. It opens no other after that, so
  // an agent given tasks cannot reach the person's mates.
  mateMcpClients: defineTable({
    clientId: v.string(),
    door: v.union(v.literal("tasks"), v.literal("mates")),
    createdAt: v.number(),
  }).index("by_client", ["clientId"]),

  // One task a mate handed to an outside agent. Its states are a request's
  // (lib/mateRequests.ts), moved only by mates/outsideAgents.ts.
  mateOutsideTasks: defineTable({
    organizationId: v.id("organizations"),
    ownerId: v.id("users"),
    // Both absent when the owner sent it from a board and nobody is to be woken: the result stays on its card.
    mateId: v.optional(v.id("mates")),
    agentId: v.id("mateOutsideAgents"),
    // The mate conversation to wake with the result: its 1:1.
    returnTo: v.optional(v.string()),
    brief: v.string(),
    state: v.union(
      v.literal("submitted"),
      v.literal("working"),
      v.literal("completed"),
      v.literal("rejected"),
      v.literal("failed"),
      v.literal("canceled"),
    ),
    // Held by the agent that claimed it; its result must carry it.
    claimId: v.optional(v.string()),
    claimedAt: v.optional(v.number()),
    // What the agent sent back: untrusted text.
    result: v.optional(v.string()),
    // Why Casuro closed it without a result.
    reason: v.optional(v.string()),
    idempotencyKey: v.string(),
    dueAt: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
    // When the mate was woken with the outcome; absent when it could not be (no credits).
    returnedAt: v.optional(v.number()),
    // Its rings (mates/outsideRing.ts): how many, when the next retry is due, and how the last one went.
    ringCount: v.optional(v.number()),
    ringNextAt: v.optional(v.number()),
    ringStatus: v.optional(v.string()),
    ringAccepted: v.optional(v.boolean()),
  })
    .index("by_agent_state", ["agentId", "state", "createdAt"])
    .index("by_agent_time", ["agentId", "createdAt"])
    .index("by_mate_key", ["mateId", "idempotencyKey"])
    .index("by_org", ["organizationId"]),

  // A project and its board (mates/projects.ts).
  // `privateTo` set: only that person sees it. `isDefault` set: the team's
  // project for cards that name none, one per organization, made by
  // mates/projects.ts defaultProjectFor alone. `inboxOf` set: a personal
  // project from before that, made no more.
  mateProjects: defineTable({
    organizationId: v.id("organizations"),
    name: v.string(),
    color: v.union(v.literal("blue"), v.literal("green"), v.literal("orange"), v.literal("yellow"), v.literal("cyan"), v.literal("dark")),
    privateTo: v.optional(v.id("users")),
    inboxOf: v.optional(v.id("users")),
    isDefault: v.optional(v.literal(true)),
    createdBy: v.id("users"),
    // Cards in each lane, kept by mates/boardWork.ts with every card written.
    counts: v.object({ todo: v.number(), in_progress: v.number(), in_review: v.number(), done: v.number() }),
    createdAt: v.number(),
    activityAt: v.number(),
    archivedAt: v.optional(v.number()),
  })
    .index("by_org_private", ["organizationId", "privateTo", "archivedAt", "activityAt"])
    .index("by_org_inbox", ["organizationId", "inboxOf"])
    .index("by_org_default", ["organizationId", "isDefault"]),

  // A card. Written only by mates/boardWork.ts. Lanes are read in `rank`
  // order, the newest placed on top.
  mateBoardCards: defineTable({
    organizationId: v.id("organizations"),
    projectId: v.id("mateProjects"),
    title: v.string(),
    notes: v.optional(v.string()),
    column: boardColumn,
    rank: v.number(),
    creator: boardWho,
    assignee: v.optional(boardWho),
    // The person who wrote all of its title and notes; absent once anyone else, or a mate, wrote any.
    wordsBy: v.optional(v.id("users")),
    // The same, their own mates' words counting as theirs; absent once another person wrote any.
    wordsFrom: v.optional(v.id("users")),
    // The job began in a chat: its notes are that person's (`chatUserId`) alone.
    fromChat: v.optional(v.boolean()),
    // How a mate or an outside agent is getting on; the column follows it.
    work: v.optional(
      v.object({
        state: v.union(
          v.literal("waiting_ok"),
          v.literal("sent"),
          v.literal("working"),
          v.literal("needs_you"),
          v.literal("done"),
          v.literal("failed"),
        ),
        startedAt: v.optional(v.number()),
        endedAt: v.optional(v.number()),
        question: v.optional(v.string()),
        reason: v.optional(v.string()),
        result: v.optional(v.string()),
        approvalId: v.optional(v.id("mateApprovalRequests")),
      }),
    ),
    // The job behind the work: an outside task's or a wake's own key. One card per job.
    jobKey: v.optional(v.string()),
    starts: v.optional(v.number()),
    // Whose 1:1 the work runs in, and with which mate.
    chatUserId: v.optional(v.id("users")),
    chatMateId: v.optional(v.id("mates")),
    // `chatMateId` while the work is open: what a removed mate leaves behind.
    openMateId: v.optional(v.id("mates")),
    // Who the work waits for.
    waitingUserId: v.optional(v.id("users")),
    // The person another person gave it to, while it is theirs.
    givenTo: v.optional(v.id("users")),
    givenBy: v.optional(v.id("users")),
    givenAt: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_project_column", ["projectId", "column", "rank"])
    .index("by_org_given", ["organizationId", "givenTo", "givenAt"])
    .index("by_job", ["jobKey"])
    .index("by_open_mate", ["openMateId"])
    .index("by_org_waiting", ["organizationId", "waitingUserId"])
    .index("by_org_chat_user", ["organizationId", "chatUserId"]),

  // A post waiting for the feed's screen (mates/feed.ts): batched per
  // channel, screened once, then removed.
  mateFeedItems: defineTable({
    organizationId: v.id("organizations"),
    channelId: v.id("mateChannels"),
    eventId: v.id("mateChannelEvents"),
    senderId: v.string(),
    body: v.string(),
    // People the post names: told without screening.
    named: v.array(v.string()),
    // People never told about it (a request's answer: whoever asked, and the answering mate's owner).
    exclude: v.optional(v.array(v.string())),
    createdAt: v.number(),
  })
    .index("by_channel_time", ["channelId", "createdAt"])
    .index("by_org", ["organizationId"]),

  // What a person wants their mates to watch for, in their own words, used
  // by the feed's screen. One per person per organization.
  mateInterests: defineTable({
    organizationId: v.id("organizations"),
    userId: v.id("users"),
    summary: v.string(),
    updatedAt: v.number(),
  }).index("by_org_user", ["organizationId", "userId"]),

  // Something a mate tells its owner unasked (channels as its first source): held, then delivered now, at
  // the end of quiet hours, or in the daily digest, by a fixed policy.
  mateNotices: defineTable({
    organizationId: v.id("organizations"),
    ownerId: v.id("users"),
    mateId: v.id("mates"),
    source: v.literal("channel"),
    channelId: v.optional(v.id("mateChannels")),
    eventId: v.optional(v.id("mateChannelEvents")),
    dedupeKey: v.string(),
    title: v.string(),
    body: v.string(),
    reason: v.optional(v.string()),
    urgency: v.union(v.literal("now"), v.literal("today"), v.literal("digest")),
    status: v.union(v.literal("held"), v.literal("delivered"), v.literal("dropped"), v.literal("digested")),
    // When a held notice is due to go out: now, the end of quiet hours, or the next morning digest.
    dueAt: v.optional(v.number()),
    deliveredAt: v.optional(v.number()),
    feedback: v.optional(v.union(v.literal("useful"), v.literal("not_useful"))),
    createdAt: v.number(),
  })
    .index("by_dedupe", ["dedupeKey"])
    .index("by_owner_time", ["ownerId", "createdAt"])
    .index("by_status_urgency_due", ["status", "urgency", "dueAt"])
    .index("by_org_owner", ["organizationId", "ownerId"]),

  // The outbox of wakes:
  // every wake of a mate, written in the mutation that decided it and sent
  // to Flue by mates/wakeOutbox.ts with retries, so a deploy or restart of
  // the Flue host delays a wake rather than losing it. `idempotencyKey` is
  // Flue's too, so a send that lands twice is admitted once.
  mateWakeDeliveries: defineTable({
    organizationId: v.id("organizations"),
    mateId: v.id("mates"),
    // `ch:<channelId>:ag:<mateId>` for a channel, the mate id for its 1:1.
    conversationId: v.string(),
    signal: v.object({
      type: v.string(),
      body: v.string(),
      attributes: v.record(v.string(), v.string()),
      idempotencyKey: v.string(),
    }),
    // The channel's trusted context, merged into the mate's seed (channelWake.ts wakeChannel).
    channel: v.optional(
      v.object({
        channelId: v.id("mateChannels"),
        requesterId: v.string(),
        audience: v.union(v.literal("owner"), v.literal("org_member")),
        chargeTo: v.string(),
        originConversationId: v.optional(v.string()),
        budgetEventId: v.optional(v.string()),
        hop: v.number(),
      }),
    ),
    // Set when this is not a wake but a mate's message to an app's builder
    // (microApps/mateAsks.ts): it goes to the builder's route, as a plain
    // message, with the same retries.
    appSessionId: v.optional(v.id("microAppSessions")),
    idempotencyKey: v.string(),
    status: v.union(v.literal("pending"), v.literal("delivered"), v.literal("dead")),
    attempts: v.number(),
    // When the next send is due; a send in flight holds the row until leaseUntil.
    nextAttemptAt: v.number(),
    leaseUntil: v.optional(v.number()),
    lastError: v.optional(v.string()),
    createdAt: v.number(),
    settledAt: v.optional(v.number()),
  })
    .index("by_key", ["idempotencyKey"])
    .index("by_status_next", ["status", "nextAttemptAt"])
    .index("by_status_created", ["status", "createdAt"])
    .index("by_org", ["organizationId"]),

  mateChannelWakes: defineTable({
    organizationId: v.id("organizations"),
    channelId: v.id("mateChannels"),
    mateId: v.id("mates"),
    // The event that woke it: a message's id, or `open:<channelId>`.
    causeId: v.string(),
    // The turn budget it drew on; absent in an agent-only channel.
    budgetEventId: v.optional(v.string()),
    hop: v.number(),
    // Who pays for the turn this wake starts: the person behind the
    // budget, or the channel's chargeTo when there is none. Every wake
    // writes it; rows from before it existed fall back to the channel's
    // chargeTo (ai/flueCosts.ts resolveOwner).
    chargeTo: v.optional(v.string()),
    idempotencyKey: v.string(),
    createdAt: v.number(),
  })
    .index("by_key", ["idempotencyKey"])
    .index("by_channel_mate_time", ["channelId", "mateId", "createdAt"])
    .index("by_budget", ["budgetEventId"])
    .index("by_channel_budget_time", ["channelId", "budgetEventId", "createdAt"])
    .index("by_channel_mate_budget", ["channelId", "mateId", "budgetEventId", "createdAt"])
    .index("by_org", ["organizationId"]),

  // What an owner's mates may share, as scope x audience -> level. No
  // userId is the org's floor, set by an admin; a mateId overrides the
  // user's row for one mate. The most restrictive of floor and choice wins.
  mateSharingPolicies: defineTable({
    organizationId: v.id("organizations"),
    userId: v.optional(v.id("users")),
    mateId: v.optional(v.id("mates")),
    // A plugin id (lib/mateChannels.ts Scope); the three first names are read as the plugins they meant.
    scope: v.string(),
    audience: v.union(v.literal("owner"), v.literal("org_member")),
    level: v.union(
      v.literal("none"),
      v.literal("free_busy"),
      v.literal("summary"),
      v.literal("full"),
      v.literal("ask_owner"),
    ),
    updatedAt: v.number(),
  })
    .index("by_org_user", ["organizationId", "userId"]),

  // An owner's answer to a request beyond policy. An approved row is
  // the grant the data tool looks up: same requester, scope and channel,
  // not expired.
  // A reply a person reported as objectionable (mates/reports.ts; App
  // Store guideline 1.2): what the mate wrote and what they said about it,
  // emailed to support as it is filed.
  mateReplyReports: defineTable({
    organizationId: v.id("organizations"),
    userId: v.id("users"),
    mateId: v.id("mates"),
    // The mate's model when it was reported, to know what wrote it.
    model: v.optional(v.string()),
    text: v.string(),
    reason: v.optional(v.string()),
    createdAt: v.number(),
  }).index("by_org", ["organizationId"]),

  // A phone that may be sent push notifications (mates/push.ts): written
  // when its owner allows them, removed at sign-out, when the account is
  // deleted, and when the push service says the token is dead.
  pushDevices: defineTable({
    userId: v.id("users"),
    // An Expo push token ("ExponentPushToken[...]").
    token: v.string(),
    platform: v.literal("ios"),
    build: v.optional(v.string()),
    lastSeenAt: v.number(),
  })
    .index("by_user", ["userId"])
    .index("by_token", ["token"]),

  mateApprovalRequests: defineTable({
    organizationId: v.id("organizations"),
    // Absent for a task to an outside agent, asked from the mate's 1:1: then
    // `outsideAgentId` is who it goes to and `detail` is the whole brief.
    channelId: v.optional(v.id("mateChannels")),
    outsideAgentId: v.optional(v.id("mateOutsideAgents")),
    mateId: v.id("mates"),
    ownerId: v.id("users"),
    requesterId: v.string(),
    scope: v.string(),
    level: v.union(v.literal("summary"), v.literal("full")),
    detail: v.string(),
    // The ability the mate asked for and the names of its arguments, when
    // the request came from use_ability; a grant with an ability lifts that
    // ability only.
    ability: v.optional(v.string()),
    argKeys: v.optional(v.array(v.string())),
    status: v.union(v.literal("pending"), v.literal("approved"), v.literal("denied"), v.literal("expired")),
    createdAt: v.number(),
    expiresAt: v.number(),
    decidedAt: v.optional(v.number()),
  })
    .index("by_owner_status", ["ownerId", "status"])
    .index("by_channel_requester", ["channelId", "requesterId"])
    .index("by_org", ["organizationId"]),

  // What a plugin's MCP server lists for an owner, kept for the abilities
  // a mate has in a channel:
  // refreshed from the server when older than an hour. The
  // input schema is JSON text (a schema's "$" keys cannot be stored).
  matePluginTools: defineTable({
    organizationId: v.id("organizations"),
    ownerId: v.id("users"),
    pluginId: v.string(),
    tools: v.array(v.object({ name: v.string(), description: v.optional(v.string()), inputSchema: v.optional(v.string()) })),
    listedAt: v.number(),
  }).index("by_owner_plugin", ["organizationId", "ownerId", "pluginId"]),

  // Every page a mate's browser reached, and what it was: fine, a bot
  // check, a block, or a failed open (mates/browserOutcomes.ts). The
  // registrable domain only, never a path or page text. `configId` names the
  // browser configuration (template, Chrome major, flags, screen, engine),
  // so each change to it is its own series.
  browserOutcomes: defineTable({
    workspaceKey: v.string(),
    mateId: v.id("mates"),
    organizationId: v.id("organizations"),
    configId: v.string(),
    domain: v.string(),
    outcome: browserOutcome,
    vendor: v.optional(botVendor),
    // The owner was asked to clear it.
    handoff: v.optional(v.boolean()),
    at: v.number(),
  })
    .index("by_org_time", ["organizationId", "at"])
    .index("by_domain_time", ["domain", "at"]),

  // Apps.
  // An app's own records live in its own Postgres; these rows are only what
  // Casuro knows about it.
  // Who sent each message in an app builder's conversation, by Flue's
  // submission id: Flue keeps what was said, not who said it, and an app's
  // builder is shared by everyone who manages the app. Written by the web
  // app's proxy once Flue admits the message (api/flue/apps).
  microAppMessageSenders: defineTable({
    sessionId: v.id("microAppSessions"),
    submissionId: v.string(),
    userId: v.id("users"),
  }).index("by_session_submission", ["sessionId", "submissionId"]),

  microApps: defineTable({
    organizationId: v.id("organizations"),
    createdBy: v.id("users"),
    name: v.string(),
    slug: v.string(),
    status: v.union(v.literal("draft"), v.literal("live"), v.literal("paused"), v.literal("deleted")),
    visibility: v.union(v.literal("private"), v.literal("public")),
    liveReleaseId: v.optional(v.id("microAppReleases")),
    sessionId: v.optional(v.id("microAppSessions")),
    tokenHash: v.string(), // sha256 hex of the app's live platform token
    // The preview space's own token,
    // so the builder's sandbox never holds the live one.
    previewTokenHash: v.optional(v.string()),
    // Where its builder works (microApps/localWork.ts); absent is dynamic.
    host: v.optional(v.union(v.literal("dynamic"), v.literal("mac"), v.literal("cloud"))),
    // The app's id on the Mac it was made on: asked for again, it is the same app.
    clientId: v.optional(v.string()),
    // One deploy at a time per app, and which release the machine runs.
    deployLease: v.optional(v.object({ owner: v.string(), until: v.number() })),
    deployedReleaseId: v.optional(v.id("microAppReleases")),
    infra: v.optional(
      v.object({
        machine: v.object({
          provider: v.literal("fly"),
          appName: v.string(),
          machineId: v.optional(v.string()),
          url: v.optional(v.string()),
        }),
        database: v.object({
          provider: v.literal("neon"),
          projectId: v.string(),
          liveBranchId: v.string(),
          previewBranchId: v.string(),
        }),
        // credentialsExpireAt: no longer written. Rows from when files were
        // on R2, whose prefix keys expired, may still carry it.
        files: v.object({ bucket: v.string(), prefix: v.string(), credentialsExpireAt: v.optional(v.number()) }),
      })
    ),
    // Why the last provisioning attempt failed, for the page to show; cleared
    // when one succeeds. Kept so a failure is
    // recorded on the app itself.
    provisionError: v.optional(v.string()),
    // Removing what a deleted app holds outside this database
    // (microApps/provision.ts, teardown): when it was deleted, when the next
    // pass is due (absent on apps deleted before this was recorded, which
    // are due at once), whether one is under way, how many in a row failed
    // and why the last one did, and when everything was confirmed gone.
    deletedAt: v.optional(v.number()),
    teardownAt: v.optional(v.number()),
    teardownRunning: v.optional(v.boolean()),
    teardownFailures: v.optional(v.number()),
    teardownError: v.optional(v.string()),
    tornDownAt: v.optional(v.number()),
    // Going public (microApps/publicApps.ts): the safety check the app's
    // published version must pass first, run again on every update while
    // it is public. "review" waits for a person at Casuro.
    launch: v.optional(
      v.object({
        state: v.union(v.literal("checking"), v.literal("passed"), v.literal("review"), v.literal("refused")),
        commit: v.string(),
        reasons: v.optional(v.array(v.string())),
        requestedBy: v.optional(v.id("users")),
        // The mate that asked for its owner, told how the check went.
        askedByMate: v.optional(v.id("mates")),
        at: v.number(),
      }),
    ),
    // Taken down by Casuro after a report: the gateway shows a page saying
    // so, and its owner cannot publish it, resume it or make it public.
    takenDown: v.optional(v.object({ at: v.number(), reason: v.string() })),
    // Its README.md as of its last saved version (microApps/builder.ts
    // recordTurn): what a playbook made from it tells the people who start
    // from it. Absent while the app has none.
    readme: v.optional(v.string()),
    // Sign-in for the app's own users: set when
    // the builder turned it on, with the claim token of the temporary Clerk
    // app its preview started with, for its owner to take into their own
    // Clerk account. Never sent to the app.
    userSignIn: v.optional(
      v.object({ provider: v.literal("clerk"), claimToken: v.optional(v.string()), at: v.number() }),
    ),
    // The owner secrets the app's code reads (its casuro.json "secrets",
    // as of its last saved version), so Secrets can ask for each one; with
    // the one host each is sent to and how, which is how the builder's
    // preview uses it without holding it (microApps/secrets.ts, "The
    // preview never holds an owner's key").
    neededSecrets: v.optional(
      v.array(
        v.object({
          name: v.string(),
          description: v.string(),
          host: v.optional(v.string()),
          header: v.optional(v.string()),
          format: v.optional(v.string()),
        })
      )
    ),
    // The job routes its code declares (its casuro.json "jobs", as of its
    // last saved version; microApps/jobs.ts): the preview's, and what the
    // gateway refuses to anyone but Casuro's clock on the preview host.
    // `everyMinutes` is a schedule; without it the route runs only when
    // the app enqueues it.
    jobs: v.optional(v.array(v.object({ path: v.string(), everyMinutes: v.optional(v.number()) }))),
    // The routes an outside service calls (its casuro.json "webhooks", as
    // of its last saved version; microApps/webhooks.ts). The preview opens
    // these; the live app opens its live release's.
    webhooks: v.optional(v.array(v.string())),
    // A picture of the app's first page, taken in the builder's sandbox
    // after each saved version (apps/agents/flue src/sandboxes/app-cover.ts):
    // the app's card on the Apps page and in its Publish panel. `commit`
    // is the version it shows, so a stale one is retaken.
    // The page the cover is a picture of, when the owner chose one (the
    // builder's set_cover); unset is the app's first page.
    coverPath: v.optional(v.string()),
    cover: v.optional(
      v.object({
        storageId: v.id("_storage"),
        url: v.string(),
        commit: v.optional(v.string()),
        // The page it shows, when not the first.
        path: v.optional(v.string()),
        // How it was taken (the host's COVER_RECIPE): a cover from an
        // older recipe is retaken even when the version has not changed.
        recipe: v.optional(v.number()),
        at: v.number(),
      }),
    ),
    repo: v.object({ kind: v.literal("casuro"), key: v.string() }),
    // A copy of the repository in its owner's GitHub (a mirror; microApps/github.ts): where it is, and how the last
    // push went. Removing it changes nothing on GitHub.
    github: v.optional(appGithubRecord),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_slug", ["slug"])
    .index("by_organization", ["organizationId"])
    .index("by_creator", ["createdBy"])
    .index("by_creator_client", ["organizationId", "createdBy", "clientId"])
    .index("by_teardown", ["status", "tornDownAt", "teardownAt"])
    // The platform API finds an app by its token's hash.
    .index("by_token_hash", ["tokenHash"])
    .index("by_preview_token_hash", ["previewTokenHash"]),

  // The vault's per-app locks (convex/lib/vault.ts): an
  // X25519 public key, and its private key sealed to Casuro's shared lock
  // (`wrappedBy`, g-<id>), itself wrapped by the AWS KMS master key.
  // Retired by a rotation, deleted with the app.
  vaultKeys: defineTable({
    appId: v.id("microApps"),
    publicKey: v.string(),
    wrapped: v.string(),
    wrappedBy: v.string(),
    createdAt: v.number(),
    retiredAt: v.optional(v.number()),
  }).index("by_app", ["appId"]),

  microAppSecrets: defineTable({
    appId: v.id("microApps"),
    space: v.union(v.literal("live"), v.literal("preview")),
    name: v.string(),
    cipher: v.string(), // sealed with the app's lock (convex/vault/keys.ts); older rows lib/legacyKeycrypto
    source: v.union(v.literal("platform"), v.literal("owner")),
    // The one host its owner agreed an owner's key is sent to, or null for
    // one they gave the app itself; absent on a row from before this was
    // kept, for which it is where the app sends it now (microApps/secrets.ts,
    // "Where a key may go").
    sentTo: v.optional(v.union(v.string(), v.null())),
    updatedAt: v.number(),
    updatedBy: v.optional(v.id("users")),
  }).index("by_app_space_name", ["appId", "space", "name"]),

  microAppReleases: defineTable({
    appId: v.id("microApps"),
    number: v.number(),
    commit: v.string(),
    tag: v.string(),
    image: v.optional(v.string()),
    status: v.union(
      v.literal("building"),
      v.literal("migrating"),
      v.literal("starting"),
      v.literal("live"),
      v.literal("failed"),
      v.literal("superseded")
    ),
    restorePoint: v.optional(v.number()),
    // The Neon branch the migrations were tried on; deleted once the release ends.
    scratchBranchId: v.optional(v.string()),
    // Set when a release failed after migrating live and the live branch
    // was reset to restorePoint.
    databaseRestored: v.optional(v.boolean()),
    error: v.optional(v.string()),
    rollbackOf: v.optional(v.id("microAppReleases")),
    // The data model the builder had written down when this release was
    // made: an update that would change a published app's data model is
    // confirmed by its owner first (releases.release, acceptDataModel).
    dataModel: v.optional(v.string()),
    // The job routes this release's code declares: while it is live, its
    // schedules run and the gateway keeps its job paths for the clock.
    jobs: v.optional(v.array(v.object({ path: v.string(), everyMinutes: v.optional(v.number()) }))),
    // The webhook routes this release's commit declared: what the gateway
    // opens while it is live (microApps/webhooks.ts).
    webhooks: v.optional(v.array(v.string())),
    // The mate that published it for its owner, told when it is live or failed.
    askedByMate: v.optional(v.id("mates")),
    createdBy: v.id("users"),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_app_number", ["appId", "number"]),

  microAppSessions: defineTable({
    appId: v.id("microApps"),
    organizationId: v.id("organizations"),
    createdBy: v.id("users"),
    stage: v.union(v.literal("design"), v.literal("build"), v.literal("ready")),
    dataModel: v.optional(v.string()),
    dataModelApprovedAt: v.optional(v.number()),
    // The playbook this app was started from (microApps/playbooks.ts): its
    // code and data model were copied in when it was made. `seeded` turns
    // true once the builder's host has applied its migrations and sample
    // data to this app's own preview database.
    playbook: v.optional(
      v.object({
        playbookId: v.id("microAppPlaybooks"),
        title: v.string(),
        seeded: v.boolean(),
      })
    ),
    // The mate the builder works as, when its maker picked one on the Apps
    // page: the builder wears its name and face, runs on its model and
    // thinking level, and follows its instructions beside its own rules
    // (microApps/builderMate.ts). The maker's own mate; absent is Casuro's
    // builder.
    mateId: v.optional(v.id("mates")),
    // What a mate asked this app's builder for and has not heard back about
    // (microApps/mateAsks.ts): waiting for the app's setup, on its way, or
    // with the builder. Cleared as the mate is told how it went.
    mateAsk: v.optional(
      v.object({
        mateId: v.id("mates"),
        state: v.union(v.literal("setup"), v.literal("sending"), v.literal("working")),
        // Kept only while it waits for the setup, with whether all of it was
        // asked in turns the mate's owner started.
        message: v.optional(v.string()),
        ownerAsked: v.optional(v.boolean()),
        // The builder's reply that answers it, once it is with the builder.
        submissionId: v.optional(v.string()),
        // A reply that ended while it was still on its way: it may be this one's.
        ended: v.optional(
          v.object({
            submissionId: v.string(),
            outcome: v.union(v.literal("completed"), v.literal("failed"), v.literal("aborted")),
            said: v.string(),
          }),
        ),
        // The mate's tool call that made the app, so a repeat of it makes no second app.
        callId: v.optional(v.string()),
        at: v.number(),
      }),
    ),
    // The last message to the builder came from a mate on its own (a
    // routine, news of an app), not from a person or a turn a person
    // started: the builder may build, but not run the app (microApps/manage.ts).
    unprompted: v.optional(v.boolean()),
    sandboxId: v.optional(v.string()),
    previewUrl: v.optional(v.string()),
    // The headers the preview sandbox's address asks for (JSON; from before
    // there was a choice of provider, E2B's traffic access token alone),
    // encrypted; the gateway sends them, so the sandbox takes no public traffic.
    previewTrafficCipher: v.optional(v.string()),
    headCommit: v.optional(v.string()),
    // The one builder turn under way, on a Mac or in the cloud (microApps/turnClaim.ts).
    turnClaim: v.optional(
      v.object({
        by: v.union(v.literal("mac"), v.literal("cloud")),
        device: v.optional(v.string()),
        name: v.optional(v.string()),
        until: v.number(),
      }),
    ),
    // Since when the app's own first page works in the preview, while its
    // first version is still being built (builder.setFirstPage): the
    // builder page shows the preview from then on. It says nothing about a
    // saved version, which is headCommit, and is cleared by the first one.
    firstPageAt: v.optional(v.number()),
    // What the app was described as when it was created (the Apps page's
    // prompt): sent as the builder's first message when its chat first
    // opens (apps.takePendingPrompt), then cleared.
    pendingPrompt: v.optional(v.string()),
    // The builder's model and thinking level, picked in its message box
    // (microApps/builderModel.ts); unset is the organization's default.
    builderModel: v.optional(v.string()),
    thinkingLevel: v.optional(
      v.union(v.literal("off"), v.literal("minimal"), v.literal("low"), v.literal("medium"), v.literal("high")),
    ),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_app", ["appId"]),

  // What visitors reported about an app from its /_casuro/report page.
  microAppReports: defineTable({
    appId: v.id("microApps"),
    reason: v.union(v.literal("phishing"), v.literal("spam"), v.literal("illegal"), v.literal("other")),
    details: v.optional(v.string()),
    contact: v.optional(v.string()),
    status: v.union(v.literal("open"), v.literal("closed")),
    createdAt: v.number(),
  })
    .index("by_app", ["appId"])
    .index("by_status", ["status", "createdAt"]),

  // A playbook: a finished app kept on the shelf, for anyone to start
  // their own from (microApps/playbooks.ts). Its code is a copy of the
  // source app's repository bundle at one commit, under its own key in the
  // platform's file store, so the source app can change or go without
  // touching it.
  //
  // It belongs to the account that made it (organizationId). `visibility`
  // says who finds it in the library: that account alone ("organization"),
  // or every account ("public"). Only Casuro's own carry `official` (set
  // from the command line, never by a page). `uses` counts the apps started
  // from it and microAppPlaybookUses keeps each one, which is what paying a
  // playbook's maker will be reckoned from. Rows from before ownership
  // have no organizationId: they are Casuro's, official and public.
  microAppPlaybooks: defineTable({
    organizationId: v.optional(v.id("organizations")),
    createdBy: v.optional(v.id("users")),
    visibility: v.optional(v.union(v.literal("organization"), v.literal("public"))),
    official: v.optional(v.boolean()),
    uses: v.optional(v.number()),
    slug: v.string(),
    kind: v.literal("app"),
    title: v.string(),
    // One line: what the app is for.
    about: v.string(),
    repoKey: v.string(),
    headCommit: v.string(),
    // The data model in plain words, as the source app's builder wrote it.
    dataModel: v.optional(v.string()),
    neededSecrets: v.optional(
      v.array(
        v.object({
          name: v.string(),
          description: v.string(),
          host: v.optional(v.string()),
          header: v.optional(v.string()),
          format: v.optional(v.string()),
        })
      )
    ),
    // Its job routes (microApps.jobs), so an app started from it schedules
    // them from its first publish.
    jobs: v.optional(v.array(v.object({ path: v.string(), everyMinutes: v.optional(v.number()) }))),
    // The source app's webhook routes, given to an app started from it.
    webhooks: v.optional(v.array(v.string())),
    // Its picture: its own copy of the source app's cover, or one its maker
    // uploaded (coverCustom), which saving again keeps.
    cover: v.optional(v.object({ storageId: v.id("_storage"), url: v.string() })),
    coverCustom: v.optional(v.boolean()),
    // The source app's README.md when it was saved: how to use the
    // playbook. The copy's builder reads the file itself.
    readme: v.optional(v.string()),
    // Lower first on the shelf.
    order: v.number(),
    published: v.boolean(),
    sourceAppId: v.optional(v.id("microApps")),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_slug", ["slug"])
    .index("by_source", ["sourceAppId"]),

  // One row for every app started from a playbook: who took it, into which
  // account, and when. The record a playbook's maker is paid from, once
  // playbooks earn.
  microAppPlaybookUses: defineTable({
    playbookId: v.id("microAppPlaybooks"),
    // The playbook's own account when it was taken (absent: Casuro's).
    ownerOrganizationId: v.optional(v.id("organizations")),
    appId: v.id("microApps"),
    organizationId: v.id("organizations"),
    userId: v.id("users"),
    at: v.number(),
  })
    .index("by_playbook_at", ["playbookId", "at"])
    .index("by_owner_at", ["ownerOrganizationId", "at"]),

  // What a release printed while it was built and put live: the release
  // job's own lines and its commands' output, in pieces as they came
  // (apps/agents/flue src/sandboxes/app-release.ts), credentials taken out
  // before they left the job. Kept with the release, so a version's log
  // can be read while it builds and long after.
  microAppReleaseLogs: defineTable({
    releaseId: v.id("microAppReleases"),
    appId: v.id("microApps"),
    // The piece's place in the log, from 0.
    seq: v.number(),
    text: v.string(),
    at: v.number(),
  }).index("by_release_seq", ["releaseId", "seq"]),

  microAppCommits: defineTable({
    appId: v.id("microApps"),
    sessionId: v.id("microAppSessions"),
    sha: v.string(),
    message: v.string(),
    files: v.array(v.string()),
    // The job routes casuro.json declared at this commit, so a release of
    // it carries its own (microApps/jobs.ts).
    jobs: v.optional(v.array(v.object({ path: v.string(), everyMinutes: v.optional(v.number()) }))),
    // casuro.json's "webhooks" at this commit, so a release of it opens
    // exactly those; absent on commits saved before webhook routes.
    webhooks: v.optional(v.array(v.string())),
    // The bundle this version was saved in; absent on versions from when an
    // app had one bundle, written over by every save.
    bundle: v.optional(v.string()),
    // What built it, when that was on a Mac ("Claude Code").
    by: v.optional(v.string()),
    at: v.number(),
  })
    .index("by_app_at", ["appId", "at"])
    .index("by_app_sha", ["appId", "sha"]),

  microAppMembers: defineTable({
    appId: v.id("microApps"),
    email: v.string(), // lower-cased
    userId: v.optional(v.id("users")),
    role: v.union(v.literal("admin"), v.literal("member")),
    invitedBy: v.id("users"),
    createdAt: v.number(),
  })
    .index("by_app", ["appId"])
    .index("by_app_email", ["appId", "email"]),

  microAppHandoffs: defineTable({
    codeHash: v.string(), // sha256 hex
    appId: v.id("microApps"),
    userId: v.id("users"),
    role: v.union(v.literal("admin"), v.literal("member")),
    space: v.optional(v.union(v.literal("live"), v.literal("preview"))), // absent: live
    // sha256 of the state the gateway set in the browser that started the
    // sign-in; the code is redeemed only with it.
    stateHash: v.optional(v.string()),
    expiresAt: v.number(),
    usedAt: v.optional(v.number()),
  })
    .index("by_code_hash", ["codeHash"])
    .index("by_expires", ["expiresAt"]),

  microAppUsage: defineTable({
    appId: v.id("microApps"),
    day: v.string(), // "YYYY-MM-DD", UTC
    requests: v.number(),
    aiMicros: v.number(),
    // Written while Casuro sent apps' email; nothing writes or reads it now.
    emails: v.optional(v.number()),
    // Jobs the app enqueued that day (microApps/jobs.ts); absent is none.
    jobs: v.optional(v.number()),
  }).index("by_app_day", ["appId", "day"]),

  // Jobs (microApps/jobs.ts): Casuro
  // keeps an app's clock, since a published app's machine sleeps when idle
  // and restarts on every publish. One row a schedule of the live app,
  // armed while it is live: `token` names the one scheduled tick that is
  // its own, so a tick from before a change does nothing.
  microAppJobSchedules: defineTable({
    appId: v.id("microApps"),
    path: v.string(),
    everyMinutes: v.number(),
    nextRunAt: v.number(),
    token: v.string(),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_app", ["appId"]),

  // One row a job run: a schedule's tick, the app's own enqueue, or the
  // owner's "Run now". Called through the gateway as Casuro's clock; a
  // failed call is tried again after a growing wait, up to maxAttempts.
  microAppJobRuns: defineTable({
    appId: v.id("microApps"),
    space: v.union(v.literal("live"), v.literal("preview")),
    path: v.string(),
    source: v.union(v.literal("schedule"), v.literal("app"), v.literal("owner")),
    // The request's JSON body as text, size-capped; absent sends none.
    payload: v.optional(v.string()),
    dueAt: v.number(),
    attempts: v.number(),
    maxAttempts: v.number(),
    state: v.union(v.literal("queued"), v.literal("running"), v.literal("succeeded"), v.literal("failed")),
    lastError: v.optional(v.string()),
    lastStatus: v.optional(v.number()),
    createdAt: v.number(),
    startedAt: v.optional(v.number()),
    finishedAt: v.optional(v.number()),
    updatedAt: v.number(),
  })
    .index("by_app_created", ["appId", "createdAt"])
    .index("by_app_state", ["appId", "state"])
    .index("by_app_path_state", ["appId", "path", "state"])
    .index("by_app_finished", ["appId", "finishedAt"]),

  // What each catalog model scores and costs, from artificialanalysis.ai
  // (convex/ai/benchmarks.ts, refreshed weekly). Kept out of catalog.ts
  // because it is measured rather than declared: it moves without a deploy,
  // and the router reads it to choose (convex/lib/ai/routing.ts).
  modelBenchmarks: defineTable({
    /** A catalog model id, e.g. "z-ai/glm-5.3-flash". */
    modelId: v.string(),
    /** Their slug, as pinned in the catalog. */
    aaSlug: v.string(),
    /** Artificial Analysis Intelligence Index, roughly 0-60, higher better. */
    intelligence: v.number(),
    codingIndex: v.optional(v.number()),
    mathIndex: v.optional(v.number()),
    /** USD per 1M tokens, from OpenRouter itself: what we are billed. */
    orPrice1mInput: v.optional(v.number()),
    orPrice1mOutput: v.optional(v.number()),
    /** USD per 1M tokens, as Artificial Analysis measures it. */
    price1mInput: v.number(),
    price1mOutput: v.number(),
    price1mBlended: v.number(),
    /** USD for one typical mate turn; see TASK_PROFILE in lib/ai/routing.ts. */
    costPerTask: v.number(),
    outputTokensPerSecond: v.optional(v.number()),
    timeToFirstTokenSeconds: v.optional(v.number()),
    fetchedAt: v.number(),
  }).index("by_model", ["modelId"]),

  // A person's lessons, which Wingmate in the Mac app teaches (lessons/lessons.ts).
  // They are the person's own, whichever organization they are in, and go with
  // their account.
  lessons: defineTable({
    userId: v.id("users"),
    /** The lesson's own id, made where it was written: the Mac app or the web. */
    key: v.string(),
    title: v.string(),
    description: v.string(),
    /** Markdown, as the Mac app reads it. */
    body: v.string(),
    /** What its link ends with, while it is shared (lessons/shared.ts): whoever has it reads the lesson. Never logged. */
    token: v.optional(v.string()),
    updatedAt: v.number(),
  })
    .index("by_user_key", ["userId", "key"])
    .index("by_token", ["token"]),

  // Mates shared by link (mates/links.ts), each as the text its owner chose
  // to share: a snapshot, not the mate. Stopped, the row is gone.
  mateLinks: defineTable({
    userId: v.id("users"),
    mateId: v.id("mates"),
    /** What its link ends with: whoever has it reads the text. Never logged. */
    token: v.string(),
    /** Markdown (src/lib/mate-file.ts). */
    text: v.string(),
    /** Copies of the mate's own pictures, this link's alone, when the text says "picture: own". Deleted with it (lib/mateAvatar.ts deleteMateLink). */
    pictures: v.optional(v.object({ standing: v.id("_storage"), laptop: v.optional(v.id("_storage")), phone: v.optional(v.id("_storage")) })),
    updatedAt: v.number(),
  })
    .index("by_user", ["userId"])
    .index("by_mate", ["mateId"])
    .index("by_token", ["token"]),

  // The lessons that came with a mate from a link, until its owner allows it
  // and they go to the Library (mates/links.ts). Goes with the mate.
  mateLinkLessons: defineTable({
    mateId: v.id("mates"),
    lessons: v.array(v.object({ key: v.string(), title: v.string(), description: v.string(), body: v.string() })),
  }).index("by_mate", ["mateId"]),

  // A file the mate prepared for its owner to share (mates/links.ts), until
  // they do. Nobody else reads it. Goes with the mate.
  mateCopies: defineTable({
    mateId: v.id("mates"),
    text: v.string(),
    updatedAt: v.number(),
  }).index("by_mate", ["mateId"]),

  // When a person added a mate from a link, for the most in a day.
  mateLinkAdds: defineTable({
    userId: v.id("users"),
    at: v.number(),
  }).index("by_user_at", ["userId", "at"]),

  // What this edition keeps beyond the tables above (editionTables.ts).
  ...editionTables,
});
