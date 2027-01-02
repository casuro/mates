import { ConvexError, v } from "convex/values";
import { makeFunctionReference } from "convex/server";
import { internalAction, internalMutation, internalQuery, mutation, query, type MutationCtx, type QueryCtx } from "../_generated/server";
import { isLocked, requireAllowed } from "./locked";

/**
 * The longest a call may run (apps/agents/flue/src/phone/agent.ts MAX_CALL_MS)
 * plus a margin: a call still open after this was never finished by the
 * agent (a worker restart, a crash) and is closed as dropped.
 */
export const STALE_CALL_MS = 16 * 60 * 1000;

/** How long a purchase in progress holds its organization's turn; a crashed one stops holding it after this. */
export const PURCHASE_LOCK_MS = 5 * 60 * 1000;

/** Longer than an action may run (10 minutes): a purchase still open after this is nobody's any more. */
export const PURCHASE_WATCH_MS = 12 * 60 * 1000;

/** How long after each look at an unfinished purchase the next one comes; the last repeats. */
export const SETTLE_RETRY_MS = [10 * 60_000, 30 * 60_000, 2 * 3_600_000, 6 * 3_600_000, 24 * 3_600_000];
import type { Doc, Id } from "../_generated/dataModel";
import { requireServerSecret } from "../lib/serverSecret";
import { coverRefusal, walletStanding } from "../billing/credits";
import { internal } from "../_generated/api";
import { settleCostEvent, startCostEvent, toMicros, type CostEventIdentity } from "../lib/ai/costLedger";
import { editionPhoneNumberFields } from "../editionTables";
import { PHONE_BILL_ENDED, callPriceTopUpMicros, carrierOverPriceMicros, phoneBill, phoneEligibility, phonePaidUntil, phonePayer } from "../billing/phonePrice";
import { costSite } from "../lib/ai/costSites";
import {
  LIVEKIT_AGENT_USD_PER_MINUTE,
  LIVEKIT_SIP_USD_PER_MINUTE,
  PLIVO_INBOUND_USD_PER_MINUTE,
  PLIVO_OUTBOUND_USD_PER_MINUTE,
  TELNYX_INBOUND_USD_PER_MINUTE,
  TELNYX_OUTBOUND_USD_PER_MINUTE,
  TELNYX_SIP_LEG_STEP_SECONDS,
  TELNYX_VOICE_API_USD_PER_MINUTE,
  billedSeconds,
  livekitInferenceUsd,
  perMinute,
} from "../lib/ai/rates";
import { VOICE_MODEL, VOICE_USD_PER_MINUTE } from "../lib/mateVoice";
import { isActiveMember, ownedMate, seedFor } from "./index";
import { carrierConfigured, type PhoneCarrier } from "../lib/phoneCarrier";
import { flueTarget } from "./routines";
import { macRingOf } from "../lib/macRings";
import { voiceOf } from "../../src/lib/mate-chat/voices";
import {
  PIN_LOCK_MS,
  PIN_MAX_FAILURES,
  PHONE_CREDITS_PER_MINUTE,
  VERIFICATION_MAX_FAILURES,
  VERIFICATION_TTL_MS,
  type CallRoute,
  digitsOnly,
  isPin,
  newSalt,
  newVerificationCode,
  normalizeUsNumber,
  sha256,
} from "../lib/matePhone";

// A mate's phone number. Buying and releasing
// talk to the carrier, so they are actions (phoneActions.ts) that
// call the steps here; everything else is a query or a mutation.
//
const phoneCarrierValidator = v.union(v.literal("telnyx"), v.literal("plivo"));
export const callRouteValidator = v.union(v.literal("livekit"), v.literal("openai"));

/** A line's route; the row says nothing for LiveKit, as every number bought before there was a choice. */
const routeOf = (line: Pick<Doc<"matePhoneNumbers">, "callRoute">): CallRoute => line.callRoute ?? "livekit";
const storedRoute = (route: CallRoute) => (route === "openai" ? route : undefined);

/** The carrier's own minutes, per direction (lib/ai/rates.ts). */
const CARRIER_USD_PER_MINUTE: Record<PhoneCarrier, Record<"inbound" | "outbound", number>> = {
  telnyx: { inbound: TELNYX_INBOUND_USD_PER_MINUTE, outbound: TELNYX_OUTBOUND_USD_PER_MINUTE },
  plivo: { inbound: PLIVO_INBOUND_USD_PER_MINUTE, outbound: PLIVO_OUTBOUND_USD_PER_MINUTE },
};

// Who is on the line is decided here, never by the voice agent: a call from
// the owner's verified number is the owner, anyone else is a guest the mate
// takes a message for. The agent asks resolveForAgent once per call and
// acts on the role it gets back.

type Line = Doc<"matePhoneNumbers">;

/** Whether this person manages the account's billing: its owners and admins. */
async function isBillingAdminOf(ctx: QueryCtx | MutationCtx, org: Doc<"organizations">, userId: Id<"users">): Promise<boolean> {
  const membership = await ctx.db
    .query("memberships")
    .withIndex("by_org_user", (q) => q.eq("orgId", org._id).eq("userId", userId))
    .first();
  return membership?.role === "admin" || membership?.role === "owner";
}

async function upgradeUrlFor(ctx: QueryCtx | MutationCtx, org: Doc<"organizations">, userId: Id<"users">): Promise<string | null> {
  if (!(await isBillingAdminOf(ctx, org, userId))) return null;
  // Billing is one page in Settings.
  return "/settings/billing";
}

/**
 * Whether this person's Get it becomes a request: only in an organization
 * that turned approval on, and never for its admins, whose request would
 * be approved by themselves.
 */
export async function needsApproval(
  ctx: QueryCtx | MutationCtx,
  org: Doc<"organizations">,
  userId: Id<"users">,
): Promise<boolean> {
  if ((org.phoneNumberApproval ?? "auto") === "auto") return false;
  const membership = await ctx.db
    .query("memberships")
    .withIndex("by_org_user", (q) => q.eq("orgId", org._id).eq("userId", userId))
    .first();
  return !(membership?.role === "admin" || membership?.role === "owner");
}

/** The number a mate answers on, if it has one that still rings. */
export async function lineOf(ctx: QueryCtx | MutationCtx, mateId: Id<"mates">): Promise<Line | null> {
  const rows = await ctx.db.query("matePhoneNumbers").withIndex("by_mate", (q) => q.eq("mateId", mateId)).collect();
  return rows.find((row) => row.status !== "released") ?? null;
}

async function lineByNumber(ctx: QueryCtx | MutationCtx, phoneNumber: string): Promise<Line | null> {
  const rows = await ctx.db.query("matePhoneNumbers").withIndex("by_number", (q) => q.eq("phoneNumber", phoneNumber)).collect();
  return rows.find((row) => row.status === "active" || row.status === "releasing") ?? null;
}

/** What the owner's page may see of a line: never the hashes. */
function lineView(line: Line) {
  const now = Date.now();
  return {
    id: line._id,
    status: line.status,
    phoneNumber: line.phoneNumber,
    ownerCallerNumber: line.ownerCallerNumber ?? null,
    ownerVerifiedAt: line.ownerVerifiedAt ?? null,
    verifying: Boolean(line.verification && line.verification.expiresAt > now),
    hasPin: Boolean(line.pinHash),
    pinLockedUntil: line.pinLockedUntil && line.pinLockedUntil > now ? line.pinLockedUntil : null,
    enabledAt: line.enabledAt,
    releaseAt: line.releaseAt ?? null,
  };
}

async function ownedLine(ctx: QueryCtx | MutationCtx, mateId: Id<"mates">) {
  const owned = await ownedMate(ctx, mateId);
  if (!owned) throw new ConvexError("Not authorized");
  const line = await lineOf(ctx, mateId);
  if (!line || line.status === "provisioning") throw new ConvexError("This mate has no phone number yet");
  return { ...owned, line };
}

// --- The owner's page ---

/** The mate's number, or why it cannot have one yet. */
export const line = query({
  args: { mateId: v.id("mates") },
  handler: async (ctx, { mateId }) => {
    const owned = await ownedMate(ctx, mateId);
    if (!owned) return null;
    const org = await ctx.db.get(owned.mate.organizationId);
    const row = await lineOf(ctx, mateId);
    return {
      configured: carrierConfigured(),
      // Whether Get it asks an admin rather than buying (mates/phoneRequests.ts).
      needsApproval: org ? await needsApproval(ctx, org, owned.user._id) : false,
      // Where this person upgrades when a number needs a paid plan: their
      // own billing page, the organization's if they are its admin, or
      // nowhere when only an admin can.
      upgradeUrl: org ? await upgradeUrlFor(ctx, org, owned.user._id) : null,
      eligibility: org ? phoneEligibility(org) : { ok: false as const, reason: "Organization not found" },
      line: row ? lineView(row) : null,
    };
  },
});

/** The mate's most recent calls, newest first, without their transcripts. */
export const calls = query({
  args: { mateId: v.id("mates"), limit: v.optional(v.number()) },
  handler: async (ctx, { mateId, limit }) => {
    const owned = await ownedMate(ctx, mateId);
    if (!owned) return [];
    const rows = await ctx.db
      .query("matePhoneCalls")
      .withIndex("by_mate_started", (q) => q.eq("mateId", mateId))
      .order("desc")
      .take(Math.min(Math.max(limit ?? 20, 1), 100));
    // The list shows who, when, how long and what came of it; the transcript
    // is the bulk of a row and is read one call at a time (call).
    return rows.map(({ transcript, ...call }) => ({ ...call, transcriptLines: transcript?.length ?? 0 }));
  },
});

/** One call in full, transcript included, for the owner of its mate. */
export const call = query({
  args: { callId: v.id("matePhoneCalls") },
  handler: async (ctx, { callId }) => {
    const row = await ctx.db.get(callId);
    if (!row) return null;
    const owned = await ownedMate(ctx, row.mateId);
    return owned ? row : null;
  },
});

/**
 * Prove which phone is the owner's: Casuro shows a code, the owner calls
 * the mate from their own phone and says or keys it, and the caller number
 * of that call becomes the owner's (verifyOwnerForAgent).
 */
export const startOwnerVerification = mutation({
  args: { mateId: v.id("mates") },
  handler: async (ctx, { mateId }) => {
    const { line } = await ownedLine(ctx, mateId);
    const code = newVerificationCode();
    const expiresAt = Date.now() + VERIFICATION_TTL_MS;
    await ctx.db.patch(line._id, { verification: { codeHash: await sha256(`${line._id}:${code}`), expiresAt, failures: 0 } });
    return { code, expiresAt, callNumber: line.phoneNumber };
  },
});

/** Forget the owner's phone: every caller is a guest until it is verified again. */
export const forgetOwnerPhone = mutation({
  args: { mateId: v.id("mates") },
  handler: async (ctx, { mateId }) => {
    const { line } = await ownedLine(ctx, mateId);
    await ctx.db.patch(line._id, { ownerCallerNumber: undefined, ownerVerifiedAt: undefined, verification: undefined });
  },
});

/** No PIN: the verified phone alone is the proof. The owner's choice. */
export const clearPin = mutation({
  args: { mateId: v.id("mates") },
  handler: async (ctx, { mateId }) => {
    const { line } = await ownedLine(ctx, mateId);
    await ctx.db.patch(line._id, { pinHash: undefined, pinSalt: undefined, pinFailures: undefined, pinLockedUntil: undefined });
  },
});

/** The four digits the mate asks for before it acts on the owner's accounts. */
export const setPin = mutation({
  args: { mateId: v.id("mates"), pin: v.string() },
  handler: async (ctx, { mateId, pin }) => {
    const { line } = await ownedLine(ctx, mateId);
    if (!isPin(pin)) throw new ConvexError("A PIN is four digits");
    const pinSalt = newSalt();
    await ctx.db.patch(line._id, {
      pinSalt,
      pinHash: await sha256(`${pinSalt}:${pin}`),
      pinFailures: 0,
      pinLockedUntil: undefined,
    });
  },
});

// --- Steps of the purchase and release (phoneActions.ts) ---

/** Everything search and disable need to decide, as the signed-in owner. */
export const enableContext = internalQuery({
  args: { mateId: v.id("mates") },
  handler: async (ctx, { mateId }) => {
    const owned = await ownedMate(ctx, mateId);
    if (!owned) return null;
    requireAllowed(owned.mate);
    const org = await ctx.db.get(owned.mate.organizationId);
    if (!org) return null;
    const current = await lineOf(ctx, mateId);
    return {
      mateId,
      mateName: owned.mate.name,
      organizationId: org._id,
      organizationName: org.name,
      userId: owned.user._id,
      // Who can add a card, and whether Get it asks an admin instead of buying.
      billingAdmin: await isBillingAdminOf(ctx, org, owned.user._id),
      needsApproval: await needsApproval(ctx, org, owned.user._id),
      eligibility: phoneEligibility(org),
      payer: phonePayer(org),
      paidUntil: phonePaidUntil(org),
      // Only what the actions act on; the hashes stay here.
      line: current
        ? { id: current._id, status: current.status, bill: phoneBill(current) }
        : null,
    };
  },
});

/**
 * What a purchase for this mate's owner needs, without a signed-in caller:
 * the purchase runs as the owner whether they clicked Get it themselves or
 * an admin approved their request (phoneActions.ts purchase). Null when
 * the mate is not that person's, or they are no longer a member.
 */
export const purchaseContext = internalQuery({
  args: { mateId: v.id("mates"), ownerId: v.id("users") },
  handler: async (ctx, { mateId, ownerId }) => {
    const mate = await ctx.db.get(mateId);
    if (!mate || mate.ownerId !== ownerId) return null;
    if (!(await isActiveMember(ctx, mate.organizationId, ownerId))) return null;
    const org = await ctx.db.get(mate.organizationId);
    if (!org) return null;
    return {
      organizationId: org._id,
      eligibility: phoneEligibility(org),
      payer: phonePayer(org),
      hasLine: Boolean(await lineOf(ctx, mateId)),
    };
  },
});

/**
 * Hold the mate's place before anything is charged or bought. A mutation
 * is serialised, so of two clicks only one gets past here.
 */
export const reserve = internalMutation({
  args: {
    mateId: v.id("mates"),
    ownerId: v.id("users"),
    phoneNumber: v.string(),
    /** Who asked for it, or approved it, and what they agreed to (phoneActions.ts purchase). */
    agreedBy: v.id("users"),
    terms: v.object(editionPhoneNumberFields),
  },
  handler: async (ctx, { mateId, ownerId, phoneNumber, agreedBy, terms }) => {
    const mate = await ctx.db.get(mateId);
    if (!mate || mate.ownerId !== ownerId) throw new ConvexError("Not authorized");
    requireAllowed(mate);
    if (await lineOf(ctx, mateId)) throw new ConvexError("This mate already has a phone number");
    if (await lineByNumber(ctx, phoneNumber)) throw new ConvexError("That number is taken; pick another");
    const now = Date.now();
    // One purchase at a time per organization: an edition may count its
    // numbers to bill them, and two at once would both read the same count.
    const settingUp = await ctx.db
      .query("matePhoneNumbers")
      .withIndex("by_owner", (q) => q.eq("organizationId", mate.organizationId))
      .collect();
    if (settingUp.some((row) => row.status === "provisioning" && now - row.enabledAt < PURCHASE_LOCK_MS)) {
      throw new ConvexError("Another number is being set up for your organization. Try again in a moment.");
    }
    const numberId = await ctx.db.insert("matePhoneNumbers", {
      organizationId: mate.organizationId,
      ownerId,
      mateId,
      status: "provisioning",
      phoneNumber,
      enabledAt: now,
      agreedAt: now,
      agreedBy,
      ...terms,
    });
    // Whatever becomes of the purchase, somebody comes back to look: a number
    // paid for and never written down would answer nothing.
    await ctx.scheduler.runAfter(PURCHASE_WATCH_MS, internal.mates.phoneActions.settlePurchase, { numberId, attempt: 0 });
    return numberId;
  },
});

/** What is about to be ordered, written down before the carrier is asked: settlePurchase works from it. */
export const noteOrder = internalMutation({
  args: {
    numberId: v.id("matePhoneNumbers"),
    phoneNumber: v.string(),
    carrier: phoneCarrierValidator,
    callRoute: callRouteValidator,
  },
  handler: async (ctx, { numberId, phoneNumber, carrier, callRoute }) => {
    const row = await ctx.db.get(numberId);
    if (row?.status !== "provisioning") throw new ConvexError("This purchase is over");
    await ctx.db.patch(numberId, { phoneNumber, carrier, callRoute: storedRoute(callRoute) });
  },
});

/** What an edition keeps of a charge, written down as soon as it is made, so it can be undone whatever happens next. */
export const noteTerms = internalMutation({
  args: { numberId: v.id("matePhoneNumbers"), terms: v.object(editionPhoneNumberFields) },
  handler: async (ctx, { numberId, terms }) => await ctx.db.patch(numberId, terms),
});

/**
 * Take the turn to look into a purchase that did not end, and book the next
 * look before this one starts, since an action that dies runs no more. Null
 * when it did end, or another look has this turn.
 */
export const claimSettlement = internalMutation({
  args: { numberId: v.id("matePhoneNumbers"), attempt: v.number() },
  handler: async (ctx, { numberId, attempt }) => {
    const row = await ctx.db.get(numberId);
    if (row?.status !== "provisioning" || (row.settleAttempts ?? 0) !== attempt) return null;
    await ctx.db.patch(numberId, { settleAttempts: attempt + 1 });
    await ctx.scheduler.runAfter(SETTLE_RETRY_MS[Math.min(attempt, SETTLE_RETRY_MS.length - 1)], internal.mates.phoneActions.settlePurchase, { numberId, attempt: attempt + 1 });
    const mate = await ctx.db.get(row.mateId);
    const org = await ctx.db.get(row.organizationId);
    return {
      mateId: row.mateId,
      mateName: mate?.name ?? "Your mate",
      phoneNumber: row.phoneNumber,
      /** Null: no carrier was ever asked. */
      carrier: row.carrier ?? null,
      route: routeOf(row),
      bill: phoneBill(row),
      // Whether there is still somebody to have the number.
      wanted: Boolean(mate && org && phoneEligibility(org).ok && (await isActiveMember(ctx, row.organizationId, row.ownerId))),
      /** Another line of ours answers on it, so what the carrier shows is that one's. */
      taken: Boolean(await lineByNumber(ctx, row.phoneNumber)),
      ownerEmail: (await ctx.db.get(row.ownerId))?.email ?? null,
    };
  },
});

export const activate = internalMutation({
  args: {
    numberId: v.id("matePhoneNumbers"),
    carrier: phoneCarrierValidator,
    callRoute: callRouteValidator,
    carrierNumberId: v.string(),
    /** The number bought, when the one reserved was gone by then. */
    phoneNumber: v.optional(v.string()),
  },
  handler: async (ctx, { numberId, carrier, callRoute, carrierNumberId, phoneNumber }) => {
    await ctx.db.patch(numberId, {
      status: "active",
      carrier,
      callRoute: storedRoute(callRoute),
      settleAttempts: undefined,
      carrierNumberId,
      enabledAt: Date.now(),
      ...(phoneNumber ? { phoneNumber } : {}),
    });
  },
});

/** A purchase that did not finish leaves nothing behind. */
export const abandon = internalMutation({
  args: { numberId: v.id("matePhoneNumbers") },
  handler: async (ctx, { numberId }) => {
    const row = await ctx.db.get(numberId);
    if (row?.status === "provisioning") await ctx.db.delete(numberId);
  },
});

/** True when this call switched the line off; false when it already was. */
export const markReleasing = internalMutation({
  args: { numberId: v.id("matePhoneNumbers"), releaseAt: v.number() },
  handler: async (ctx, { numberId, releaseAt }): Promise<boolean> => {
    const row = await ctx.db.get(numberId);
    if (row?.status !== "active") return false;
    await ctx.db.patch(numberId, { status: "releasing", releaseAt, ...PHONE_BILL_ENDED });
    return true;
  },
});

export const markReleased = internalMutation({
  args: { numberId: v.id("matePhoneNumbers") },
  handler: async (ctx, { numberId }) => {
    await ctx.db.patch(numberId, {
      status: "released",
      releasedAt: Date.now(),
      verification: undefined,
      pinHash: undefined,
      pinSalt: undefined,
    });
  },
});

export const getLine = internalQuery({
  args: { numberId: v.id("matePhoneNumbers") },
  handler: async (ctx, { numberId }) => await ctx.db.get(numberId),
});

/** What the mate's seed says about its line: the number, and the owner's verified phone. */
export async function phoneLineFor(
  ctx: QueryCtx | MutationCtx,
  mate: Doc<"mates">,
): Promise<{ number: string; ownerNumber: string | null } | null> {
  if (isLocked(mate)) return null;
  const line = await lineOf(ctx, mate._id);
  if (!line || line.status === "provisioning") return null;
  return { number: line.phoneNumber, ownerNumber: line.ownerCallerNumber ?? null };
}

/** The lines a mate holds, for removing the mate (mates.remove). */
export async function linesToRelease(ctx: QueryCtx | MutationCtx, mateId: Id<"mates">): Promise<Line[]> {
  const rows = await ctx.db.query("matePhoneNumbers").withIndex("by_mate", (q) => q.eq("mateId", mateId)).collect();
  return rows.filter((row) => row.status === "active" || row.status === "releasing");
}

/**
 * An owner who leaves, or is disabled, takes no phone line with them: each
 * of their mates' numbers is released now. Called from the membership mutations (core/users/memberships.ts).
 */
export async function releaseLinesForOwner(
  ctx: MutationCtx,
  organizationId: Id<"organizations">,
  ownerId: Id<"users">,
  reason?: "unpaid",
): Promise<void> {
  const rows = await ctx.db
    .query("matePhoneNumbers")
    .withIndex("by_owner", (q) => q.eq("organizationId", organizationId).eq("ownerId", ownerId))
    .collect();
  for (const row of rows) {
    if (row.status === "active" || row.status === "releasing") {
      await ctx.scheduler.runAfter(0, internal.mates.phoneActions.releaseNow, { numberId: row._id, ...(reason ? { reason } : {}) });
    }
  }
}

/**
 * The organization is gone, or may have no numbers any more: every line in
 * it goes back.
 */
export const releaseForOrganization = internalMutation({
  args: { organizationId: v.id("organizations"), reason: v.optional(v.literal("unpaid")) },
  handler: async (ctx, { organizationId, reason }) => {
    const members = await ctx.db
      .query("memberships")
      .withIndex("by_org", (q) => q.eq("orgId", organizationId))
      .collect();
    for (const member of members) await releaseLinesForOwner(ctx, organizationId, member.userId, reason);
  },
});

// --- What a call cost ---

/** The speech and model usage the voice agent measured on a call. */
const usageArgs = v.object({
  stt: v.optional(v.object({ model: v.string(), seconds: v.number() })),
  tts: v.optional(v.object({ model: v.string(), seconds: v.number(), provider: v.optional(v.union(v.literal("openai"), v.literal("livekit-inference"))) })),
  llm: v.optional(
    v.object({
      model: v.string(),
      inputTokens: v.number(),
      outputTokens: v.number(),
      // Who served the model: OpenAI on our key, or LiveKit Inference (the default).
      provider: v.optional(v.union(v.literal("openai"), v.literal("livekit-inference"))),
    }),
  ),
  // GPT-Live's own count of a call with no LiveKit in it (OPENAI_SIP_ROOM_PREFIX).
  live: v.optional(v.object({ model: v.string(), seconds: v.number() })),
});

/**
 * A call the carrier sent straight to OpenAI (apps/agents/phone/src/openai-sip) is kept under this and OpenAI's session id
 * where a LiveKit call has its room.
 */
export const OPENAI_SIP_ROOM_PREFIX = "openai-sip:";

interface CallCostRow {
  component: string;
  siteKey: string;
  provider: string;
  model: string;
  quantity: number;
  costUsd: number;
  inputTokens?: number;
  outputTokens?: number;
}

interface CallLine {
  direction: "inbound" | "outbound";
  seconds: number;
  carrier: PhoneCarrier;
  openaiSip?: boolean;
  /** Nobody picked up: the carrier charges nothing for ringing. */
  unanswered?: boolean;
}

/**
 * What the carrier charges for a call. The phone leg is billed by the whole
 * minute. A call in on OpenAI's route at Telnyx has two legs that our server
 * steers, the caller's and the one to OpenAI, and pays the Voice API for
 * each; calls out there are a plain trunk call.
 */
function carrierUsd({ direction, seconds, carrier, openaiSip, unanswered }: CallLine): number {
  if (unanswered) return 0;
  const line = perMinute(billedSeconds(seconds), CARRIER_USD_PER_MINUTE[carrier][direction]);
  if (carrier !== "telnyx" || !openaiSip || direction !== "inbound") return line;
  return line + perMinute(billedSeconds(seconds) + billedSeconds(seconds, TELNYX_SIP_LEG_STEP_SECONDS), TELNYX_VOICE_API_USD_PER_MINUTE);
}

/**
 * Every part of a call is billed by the minute, so each becomes one ledger
 * row priced from the rate card (`estimated`): the carrier's minutes, LiveKit's
 * SIP and agent minutes, and through LiveKit Inference the speech-to-text
 * audio, the spoken audio, and the model's session time. A call the carrier
 * sent straight to OpenAI has no LiveKit part: its rows are the carrier's
 * minutes and GPT-Live's, by OpenAI's count, or the call's length when the
 * count never came.
 */
export function callCostRows(
  call: CallLine,
  usage: {
    stt?: { model: string; seconds: number };
    tts?: { model: string; seconds: number; provider?: "openai" | "livekit-inference" };
    llm?: { model: string; inputTokens: number; outputTokens: number; provider?: "openai" | "livekit-inference" };
    live?: { model: string; seconds: number };
  },
): CallCostRow[] {
  const minutesOf = (seconds: number) => Math.max(0, seconds);
  const rows: CallCostRow[] = [
    {
      component: call.carrier,
      siteKey: "mates.phone.line",
      provider: call.carrier,
      model: call.direction,
      quantity: minutesOf(call.seconds),
      costUsd: carrierUsd(call),
    },
  ];
  if (call.openaiSip) {
    const { model, seconds } = usage.live ?? { model: VOICE_MODEL, seconds: call.seconds };
    rows.push({ component: "llm", siteKey: "mates.phone.model", provider: "openai", model, quantity: minutesOf(seconds), costUsd: perMinute(minutesOf(seconds), VOICE_USD_PER_MINUTE) });
    return rows;
  }
  rows.push({
    component: "livekit",
    siteKey: "mates.phone.line",
    provider: "livekit",
    model: "sip+agent",
    quantity: minutesOf(call.seconds),
    costUsd: perMinute(call.seconds, LIVEKIT_SIP_USD_PER_MINUTE + LIVEKIT_AGENT_USD_PER_MINUTE),
  });
  if (usage.stt) {
    rows.push({ component: "stt", siteKey: "mates.phone.speech", provider: "livekit-inference", model: usage.stt.model, quantity: minutesOf(usage.stt.seconds), costUsd: livekitInferenceUsd("stt", usage.stt.model, usage.stt.seconds) });
  }
  if (usage.tts) {
    rows.push({ component: "tts", siteKey: "mates.phone.speech", provider: usage.tts.provider ?? "livekit-inference", model: usage.tts.model, quantity: minutesOf(usage.tts.seconds), costUsd: livekitInferenceUsd("tts", usage.tts.model, usage.tts.seconds) });
  }
  if (usage.llm) {
    rows.push({
      component: "llm",
      siteKey: "mates.phone.model",
      provider: usage.llm.provider ?? "livekit-inference",
      model: usage.llm.model,
      quantity: minutesOf(call.seconds),
      costUsd: livekitInferenceUsd("llm", usage.llm.model, call.seconds),
      inputTokens: usage.llm.inputTokens,
      outputTokens: usage.llm.outputTokens,
    });
  }
  return rows;
}

async function recordCallCost(ctx: MutationCtx, call: Doc<"matePhoneCalls">, usage: Parameters<typeof callCostRows>[1]): Promise<void> {
  const now = Date.now();
  const identityFor = (component: string, siteKey: string, provider: string, model: string): CostEventIdentity => ({
    idempotencyKey: `phone:${call.livekitRoom}:${component}`,
    occurredAt: call.startedAt,
    ownerType: "organization",
    organizationId: call.organizationId,
    userId: call.ownerId,
    siteKey,
    costCategory: costSite(siteKey).costCategory,
    recordedBy: "core",
    provider,
    model,
    unit: "seconds",
    // The mate, so the usage table names it like the mate's turns; the
    // call itself is found through the room name.
    subjectType: "mate",
    subjectId: call.mateId,
    correlationId: call.livekitRoom,
  });
  const line = await ctx.db.get(call.numberId);
  const carrier = line?.carrier ?? "telnyx";
  const seconds = call.seconds ?? 0;
  const rows = callCostRows(
    {
      direction: call.direction,
      seconds,
      carrier,
      openaiSip: call.livekitRoom.startsWith(OPENAI_SIP_ROOM_PREFIX),
      // On LiveKit a call out counts from the dial, and one with not a word
      // on it, the mate's included, was never picked up.
      unanswered: call.direction === "outbound" && call.outcome === "missed" && !call.transcript?.length,
    },
    usage,
  );
  const providerMicros = rows.reduce((sum, row) => sum + toMicros(row.costUsd), 0);
  const ours = carrierOverPriceMicros(seconds, toMicros(rows[0].costUsd), providerMicros);
  if (ours > 0) {
    // The rest of the carrier's charge, as the platform's: in the ledger, on nobody's bill.
    const identity = identityFor(`${carrier}:platform`, rows[0].siteKey, carrier, call.direction);
    await startCostEvent(ctx, { ...identity, ownerType: "platform", organizationId: undefined, userId: undefined });
    await settleCostEvent(ctx, { idempotencyKey: identity.idempotencyKey, status: "completed", settledAt: now, costMicros: ours, costStatus: "estimated" });
  }
  for (const row of rows) {
    // One row per component per call, however many times the call is finished.
    const identity = identityFor(row.component, row.siteKey, row.provider, row.model);
    await startCostEvent(ctx, identity);
    await settleCostEvent(ctx, {
      idempotencyKey: identity.idempotencyKey,
      status: "completed",
      settledAt: now,
      quantity: row.quantity,
      costMicros: toMicros(row.costUsd) - (row === rows[0] ? ours : 0),
      costStatus: "estimated",
      ...(row.inputTokens !== undefined ? { inputTokens: row.inputTokens, outputTokens: row.outputTokens } : {}),
    });
  }
  const topUp = callPriceTopUpMicros(seconds, providerMicros);
  if (topUp > 0) {
    const identity = identityFor("price", "mates.phone.price", "casuro", "per-minute");
    await startCostEvent(ctx, identity);
    await settleCostEvent(ctx, {
      idempotencyKey: identity.idempotencyKey,
      status: "completed",
      settledAt: now,
      quantity: Math.max(0, seconds),
      costMicros: topUp,
      costStatus: "estimated",
    });
  }
}

// --- Called by the voice agent (apps/agents/flue/src/phone), never by a browser ---

/**
 * Who a call is for and who is calling. Null when the dialled number rings
 * no mate. `refusal` is a sentence to say before hanging up: the owner left
 * the organization, or their wallet cannot cover a minute.
 */
export const resolveForAgent = query({
  args: { secret: v.string(), dialled: v.string(), caller: v.string() },
  handler: async (ctx, { secret, dialled, caller }) => {
    requireServerSecret(secret);
    const number = normalizeUsNumber(dialled);
    const line = number ? await lineByNumber(ctx, number) : null;
    if (!line) return null;
    const mate = await ctx.db.get(line.mateId);
    const org = await ctx.db.get(line.organizationId);
    if (!mate || !org) return null;
    const owner = await ctx.db.get(line.ownerId);
    const callerNumber = normalizeUsNumber(caller);
    const role = callerNumber && line.ownerCallerNumber === callerNumber ? ("owner" as const) : ("guest" as const);

    let refusal: string | null = null;
    if (!(await isActiveMember(ctx, line.organizationId, line.ownerId))) {
      refusal = `${mate.name} is not taking calls on this number any more.`;
    } else {
      const why = coverRefusal(await walletStanding(ctx, org, line.ownerId), PHONE_CREDITS_PER_MINUTE * 2);
      if (why) refusal = `${mate.name} cannot take calls right now. Please try again later.`;
    }

    return {
      numberId: line._id,
      mateId: mate._id,
      organizationId: line.organizationId,
      ownerId: line.ownerId,
      phoneNumber: line.phoneNumber,
      // Which carrier's trunk a call out from this number leaves through.
      carrier: line.carrier ?? "telnyx",
      route: routeOf(line),
      mateName: mate.name,
      instructions: mate.instructions,
      // Somebody else wrote them (schema mates.jobFromLink).
      fromLink: mate.jobFromLink === true,
      voice: voiceOf(mate.voice),
      timezone: mate.timezone ?? null,
      ownerName: [owner?.firstName, owner?.lastName].filter(Boolean).join(" ").trim() || "the owner",
      role,
      ownerVerified: Boolean(line.ownerCallerNumber),
      hasPin: Boolean(line.pinHash),
      // A verification is open: this caller may be the owner proving their phone.
      verifying: Boolean(line.verification && line.verification.expiresAt > Date.now()),
      refusal,
    };
  },
});

/**
 * Whether the mate may ring `to` now, and from which number. The check a
 * call out passes before Flue dispatches the agent (channels/phone.ts):
 * the line is live, the number is a US one, and the owner's wallet can
 * cover a couple of minutes. Whether the owner asked for this call is the
 * prompt's rule; `isOwner` says which rule applies.
 */
/** The owner's quiet hours, in their time zone: the mate never rings them on its own from 22:00 to 08:00. */
export const QUIET_HOURS = { from: 22, to: 8 } as const;
/** At most one ring to the owner on the mate's own initiative in this long. */
export const SELF_RING_EVERY_MS = 60 * 60_000;

/** The hour (0-23) it is at `at` in `timeZone`; UTC when the zone is unknown. */
export function hourIn(timeZone: string | undefined, at: number): number {
  const hour = (zone: string) => Number(new Intl.DateTimeFormat("en-US", { timeZone: zone, hour: "numeric", hourCycle: "h23" }).format(at));
  try {
    return hour(timeZone || "UTC");
  } catch {
    return hour("UTC");
  }
}

/**
 * Whether the mate may ring on its own initiative, and why not. Only the
 * owner, on their verified phone, outside their quiet hours, once an hour;
 * anyone else needs the owner to ask first.
 */
export function selfRingRefusal(
  line: Pick<Doc<"matePhoneNumbers">, "ownerCallerNumber" | "selfRingAt">,
  callee: string,
  timeZone: string | undefined,
  now: number,
): string | null {
  if (!line.ownerCallerNumber || callee !== line.ownerCallerNumber) {
    return "On your own initiative you may ring only the owner, on their verified phone. Ask the owner before calling anyone else.";
  }
  const hour = hourIn(timeZone, now);
  if (hour >= QUIET_HOURS.from || hour < QUIET_HOURS.to) {
    return "It is the owner's night (22:00 to 08:00 their time). Leave it in the chat, or on Telegram or Slack, for the morning.";
  }
  if (line.selfRingAt && now - line.selfRingAt < SELF_RING_EVERY_MS) {
    return "You already rang the owner on your own within the hour. Leave this in the chat instead.";
  }
  return null;
}

export const prepareOutboundForAgent = mutation({
  args: {
    secret: v.string(),
    mateId: v.id("mates"),
    to: v.string(),
    // "owner": they asked for this call. "mine": the mate decided to ring.
    initiative: v.optional(v.union(v.literal("owner"), v.literal("mine"))),
  },
  handler: async (ctx, { secret, mateId, to, initiative }) => {
    requireServerSecret(secret);
    const line = await lineOf(ctx, mateId);
    if (!line || line.status === "provisioning") return { ok: false as const, reason: "This mate has no phone number." };
    const callee = normalizeUsNumber(to);
    if (!callee) return { ok: false as const, reason: "Only US numbers can be called, as +1 and ten digits." };
    if (callee === line.phoneNumber) return { ok: false as const, reason: "That is the mate's own number." };
    const org = await ctx.db.get(line.organizationId);
    if (!org || !(await isActiveMember(ctx, line.organizationId, line.ownerId))) {
      return { ok: false as const, reason: "The owner is no longer a member." };
    }
    const why = coverRefusal(await walletStanding(ctx, org, line.ownerId), PHONE_CREDITS_PER_MINUTE * 2);
    if (why) return { ok: false as const, reason: why };
    if (initiative === "mine") {
      const now = Date.now();
      const refusal = selfRingRefusal(line, callee, (await ctx.db.get(mateId))?.timezone, now);
      if (refusal) return { ok: false as const, reason: refusal };
      await ctx.db.patch(line._id, { selfRingAt: now });
    }
    return { ok: true as const, from: line.phoneNumber, to: callee, isOwner: line.ownerCallerNumber === callee, route: routeOf(line) };
  },
});

/** The code the owner keys on the call; on a match their number is theirs. */
export const verifyOwnerForAgent = mutation({
  args: { secret: v.string(), numberId: v.id("matePhoneNumbers"), caller: v.string(), code: v.string() },
  handler: async (ctx, { secret, numberId, caller, code }) => {
    requireServerSecret(secret);
    const line = await ctx.db.get(numberId);
    const callerNumber = normalizeUsNumber(caller);
    const pending = line?.verification;
    if (!line || !pending || pending.expiresAt <= Date.now()) return { ok: false as const, reason: "no_verification" as const };
    if (!callerNumber) return { ok: false as const, reason: "withheld" as const };
    // Accept the last six digits for older clients that sent spoken codes.
    if ((await sha256(`${line._id}:${digitsOnly(code).slice(-6)}`)) !== pending.codeHash) {
      const failures = pending.failures + 1;
      const lockedOut = failures >= VERIFICATION_MAX_FAILURES;
      await ctx.db.patch(line._id, {
        verification: lockedOut ? undefined : { ...pending, failures },
      });
      return { ok: false as const, reason: lockedOut ? ("too_many_failures" as const) : ("wrong_code" as const) };
    }
    await ctx.db.patch(line._id, { ownerCallerNumber: callerNumber, ownerVerifiedAt: Date.now(), verification: undefined });
    return { ok: true as const };
  },
});

/** Whether the spoken or keyed PIN is the owner's. Locks after repeated misses. */
export const checkPinForAgent = mutation({
  args: { secret: v.string(), numberId: v.id("matePhoneNumbers"), pin: v.string() },
  handler: async (ctx, { secret, numberId, pin }) => {
    requireServerSecret(secret);
    const line = await ctx.db.get(numberId);
    if (!line?.pinHash || !line.pinSalt) return { ok: false as const, reason: "no_pin" as const };
    const now = Date.now();
    if (line.pinLockedUntil && line.pinLockedUntil > now) return { ok: false as const, reason: "locked" as const };
    if ((await sha256(`${line.pinSalt}:${digitsOnly(pin).slice(-4)}`)) === line.pinHash) {
      await ctx.db.patch(line._id, { pinFailures: 0, pinLockedUntil: undefined });
      return { ok: true as const };
    }
    const failures = (line.pinFailures ?? 0) + 1;
    const locked = failures >= PIN_MAX_FAILURES;
    await ctx.db.patch(line._id, { pinFailures: locked ? 0 : failures, pinLockedUntil: locked ? now + PIN_LOCK_MS : undefined });
    return { ok: false as const, reason: locked ? ("locked" as const) : ("wrong_pin" as const) };
  },
});

/** Open the call's row when it connects. The same room twice is the same call. */
export const startCallForAgent = mutation({
  args: {
    secret: v.string(),
    numberId: v.id("matePhoneNumbers"),
    direction: v.union(v.literal("inbound"), v.literal("outbound")),
    otherParty: v.string(),
    role: v.union(v.literal("owner"), v.literal("guest")),
    livekitRoom: v.string(),
  },
  handler: async (ctx, { secret, numberId, direction, otherParty, role, livekitRoom }) => {
    requireServerSecret(secret);
    const existing = await ctx.db.query("matePhoneCalls").withIndex("by_room", (q) => q.eq("livekitRoom", livekitRoom)).first();
    if (existing) return existing._id;
    const line = await ctx.db.get(numberId);
    if (!line) throw new ConvexError("Unknown phone line");
    return await openCall(ctx, line, { direction, otherParty: normalizeUsNumber(otherParty) ?? "anonymous", role, livekitRoom });
  },
});

async function openCall(
  ctx: MutationCtx,
  line: Doc<"matePhoneNumbers">,
  call: Pick<Doc<"matePhoneCalls">, "direction" | "otherParty" | "role" | "livekitRoom">,
): Promise<Id<"matePhoneCalls">> {
  const callId = await ctx.db.insert("matePhoneCalls", {
    organizationId: line.organizationId,
    ownerId: line.ownerId,
    mateId: line.mateId,
    numberId: line._id,
    ...call,
    startedAt: Date.now(),
  });
  // Whatever happens to the agent, the record closes and the minutes
  // are charged: the agent's own finish wins when it arrives first.
  await ctx.scheduler.runAfter(STALE_CALL_MS, internal.mates.phone.closeStaleCall, { callId });
  return callId;
}

/** A call whose start nobody could confirm may still be ringing for this long: OpenAI gives up after three minutes. */
export const UNCLEAR_CALL_MS = 5 * 60_000;

/**
 * The one permission to place a call straight through OpenAI. OpenAI rings
 * again for every request it is sent, a repeated one included, so the call
 * is written down here first and only the claim that wrote it may dial: the
 * same call claimed twice, or the same person already being rung from this
 * line, gets a no.
 */
export const claimOutboundForAgent = mutation({
  args: {
    secret: v.string(),
    numberId: v.id("matePhoneNumbers"),
    to: v.string(),
    role: v.union(v.literal("owner"), v.literal("guest")),
    livekitRoom: v.string(),
  },
  handler: async (ctx, { secret, numberId, to, role, livekitRoom }) => {
    requireServerSecret(secret);
    const same = await ctx.db.query("matePhoneCalls").withIndex("by_room", (q) => q.eq("livekitRoom", livekitRoom)).first();
    if (same) return { claimed: false as const, why: "same_call" as const };
    const line = await ctx.db.get(numberId);
    const callee = normalizeUsNumber(to);
    if (!line || line.callRoute !== "openai" || !callee || !livekitRoom.startsWith(OPENAI_SIP_ROOM_PREFIX)) throw new ConvexError("This line does not call out through OpenAI");
    const now = Date.now();
    const recent = await ctx.db
      .query("matePhoneCalls")
      .withIndex("by_mate_started", (q) => q.eq("mateId", line.mateId).gt("startedAt", now - STALE_CALL_MS))
      .collect();
    const ringing = recent.some(
      (call) => call.direction === "outbound" && call.otherParty === callee && (!call.endedAt || (call.outcome === "unclear" && now - call.startedAt < UNCLEAR_CALL_MS)),
    );
    if (ringing) return { claimed: false as const, why: "already_calling" as const };
    await openCall(ctx, line, { direction: "outbound", otherParty: callee, role, livekitRoom });
    return { claimed: true as const };
  },
});

/**
 * Refuse to run anywhere but on the deployment the caller named, so numbers
 * are never moved on production by somebody who meant dev.
 */
export function requireDeployment(name: string): void {
  const here = /^https:\/\/([^.]+)\./.exec(process.env.CONVEX_CLOUD_URL ?? "")?.[1];
  if (!here || here !== name) throw new ConvexError(`This deployment is ${here ?? "unnamed"}, not ${name}. Nothing was changed.`);
}

/** Every number that rings, for apps/agents/phone/scripts/move-mate-numbers.ts. */
export const numbersToMove = internalQuery({
  args: { deployment: v.string() },
  handler: async (ctx, { deployment }) => {
    requireDeployment(deployment);
    const rows = await ctx.db.query("matePhoneNumbers").collect();
    return rows.filter((row) => row.status === "active" || row.status === "releasing").map((row) => row.phoneNumber);
  },
});

/** One number as phoneActions.moveNumber needs it. */
export const lineToMove = internalQuery({
  args: { phoneNumber: v.string() },
  handler: async (ctx, { phoneNumber }) => {
    const line = await lineByNumber(ctx, phoneNumber);
    if (!line) return null;
    return {
      carrier: line.carrier ?? ("telnyx" as const),
      carrierNumberId: line.carrierNumberId ?? line.telnyxNumberId ?? null,
      route: routeOf(line),
      ownerVerified: Boolean(line.ownerCallerNumber),
      hasPin: Boolean(line.pinHash),
    };
  },
});

/**
 * Say what carries a number's calls, once its carrier sends them there
 * (phoneActions.ts moveNumber does both).
 */
export const setCallRoute = internalMutation({
  args: { phoneNumber: v.string(), route: callRouteValidator },
  handler: async (ctx, { phoneNumber, route }) => {
    const line = await lineByNumber(ctx, phoneNumber);
    if (!line) throw new ConvexError("No mate has this number");
    await ctx.db.patch(line._id, { callRoute: storedRoute(route) });
    return { mateId: line.mateId, route };
  },
});

/** A call the agent never finished: closed as dropped, telephony minutes charged. */
export const closeStaleCall = internalMutation({
  args: { callId: v.id("matePhoneCalls") },
  handler: async (ctx, { callId }) => {
    const call = await ctx.db.get(callId);
    if (!call || call.endedAt) return;
    const now = Date.now();
    await ctx.db.patch(callId, {
      endedAt: now,
      seconds: Math.round(Math.min(now - call.startedAt, STALE_CALL_MS) / 1000),
      outcome: "dropped",
      ownerSeenAt: (await ctx.db.get(call.mateId))?.ownerSeenAt,
      reportState: "pending",
      reportAttempts: 0,
    });
    const closed = await ctx.db.get(callId);
    if (closed) await recordCallCost(ctx, closed, {});
    // The agent is gone, so nobody else will tell the mate; a call a Mac
    // placed is that Mac's to take first.
    await ctx.scheduler.runAfter((await macRingOf(ctx, call.livekitRoom)) ? REPORT_RETRY_MS[0] : 0, internal.mates.phone.deliverReport, { callId });
  },
});

/** Close the call's row with how long it ran, what came of it and what was said. */
export const finishCallForAgent = mutation({
  args: {
    secret: v.string(),
    livekitRoom: v.string(),
    seconds: v.number(),
    outcome: v.string(),
    role: v.optional(v.union(v.literal("owner"), v.literal("guest"))),
    summary: v.optional(v.string()),
    transcript: v.optional(
      v.array(v.object({ speaker: v.union(v.literal("caller"), v.literal("mate")), text: v.string(), at: v.number() })),
    ),
    message: v.optional(v.object({ callerName: v.string(), reachAt: v.string(), text: v.string() })),
    usage: v.optional(usageArgs),
  },
  handler: async (ctx, { secret, livekitRoom, seconds, outcome, role, summary, message, transcript, usage }) => {
    requireServerSecret(secret);
    const call = await ctx.db.query("matePhoneCalls").withIndex("by_room", (q) => q.eq("livekitRoom", livekitRoom)).first();
    if (!call) throw new ConvexError("Unknown call");
    // A call a Mac placed has no report for the agent to send: the Mac
    // reads it (phoneFromMac.ts), and the backstop below is for when none does.
    const fromMac = (await macRingOf(ctx, livekitRoom)) !== null;
    // A second finish (the agent retrying) gets the same report back.
    if (call.endedAt) return { callId: call._id, mateId: call.mateId, report: fromMac ? null : callReport(call) };
    await ctx.db.patch(call._id, {
      endedAt: Date.now(),
      seconds: Math.max(0, Math.round(seconds)),
      outcome,
      role: role ?? call.role,
      summary,
      message,
      transcript,
      ownerSeenAt: (await ctx.db.get(call.mateId))?.ownerSeenAt,
      reportState: "pending",
      reportAttempts: 0,
    });
    const finished = (await ctx.db.get(call._id))!;
    await recordCallCost(ctx, finished, usage ?? {});
    // The agent tells the mate itself, at once; this is the backstop for
    // when that never lands (Flue down, the agent killed mid-report).
    await ctx.scheduler.runAfter(REPORT_RETRY_MS[0], internal.mates.phone.deliverReport, { callId: call._id });
    return { callId: call._id, mateId: call.mateId, report: fromMac ? null : callReport(finished) };
  },
});

// ---- Telling the mate a call happened ---------------------------------------
//
// A finished call reaches the mate as a phone.call signal. The phone agent
// sends it on hang-up and marks the call reported; if that never happens,
// deliverReport sends the same report from here, keyed by the room so Flue
// takes it once however many times it arrives, retrying for about a day.

/** The signal a finished call becomes. */
export const PHONE_CALL_SIGNAL = "phone.call";

/** When deliverReport tries, counted from the call's close: the first is the backstop's grace for the agent's own send. */
export const REPORT_RETRY_MS = [10 * 60_000, 30 * 60_000, ...Array.from({ length: 24 }, () => 60 * 60_000)];

/** Seen with the mate this recently when a call ends, the owner will read the chat: no need to ring them. */
export const OWNER_AWAY_AFTER_MS = 15 * 60_000;

/** The phone.call signal for a closed call: its key, and the body the mate reads. */
export function callReport(call: Doc<"matePhoneCalls">) {
  const outcome = call.outcome ?? "answered";
  const closedAt = call.endedAt ?? call.startedAt;
  const body = {
    direction: call.direction,
    otherParty: call.otherParty,
    role: call.role,
    seconds: call.seconds ?? 0,
    outcome,
    summary: call.summary ?? "",
    ...(call.message ? { message: call.message } : {}),
    // Whether the owner was with the mate as the call ended: the mate
    // decides from this whether the chat reaches them or it should ring.
    owner: {
      lastSeen: call.ownerSeenAt ? new Date(call.ownerSeenAt).toISOString() : null,
      away: !call.ownerSeenAt || closedAt - call.ownerSeenAt > OWNER_AWAY_AFTER_MS,
    },
    transcript: (call.transcript ?? []).map(({ speaker, text }) => ({ speaker, text })),
  };
  return {
    idempotencyKey: `phone:${call.livekitRoom}`,
    type: PHONE_CALL_SIGNAL,
    attributes: { direction: call.direction, role: call.role, outcome },
    body: JSON.stringify(body),
  };
}

/** The agent's send went through: the backstop has nothing left to do. */
export const markReportedForAgent = mutation({
  args: { secret: v.string(), livekitRoom: v.string() },
  handler: async (ctx, { secret, livekitRoom }) => {
    requireServerSecret(secret);
    const call = await ctx.db.query("matePhoneCalls").withIndex("by_room", (q) => q.eq("livekitRoom", livekitRoom)).first();
    if (call?.reportState === "pending") await ctx.db.patch(call._id, { reportState: "sent", reportedAt: Date.now(), reportError: undefined });
  },
});

export const reportContext = internalQuery({
  args: { callId: v.id("matePhoneCalls") },
  handler: async (ctx, { callId }) => {
    const call = await ctx.db.get(callId);
    if (!call || call.reportState !== "pending") return null;
    const mate = await ctx.db.get(call.mateId);
    if (!mate) return null;
    return { mateId: call.mateId, report: callReport(call), seed: await seedFor(ctx, mate), fromMac: (await macRingOf(ctx, call.livekitRoom)) !== null };
  },
});

export const reportDelivered = internalMutation({
  args: { callId: v.id("matePhoneCalls") },
  handler: async (ctx, { callId }) => {
    const call = await ctx.db.get(callId);
    if (call?.reportState === "pending") await ctx.db.patch(callId, { reportState: "sent", reportedAt: Date.now(), reportError: undefined });
  },
});

export const reportFailed = internalMutation({
  args: { callId: v.id("matePhoneCalls"), error: v.string() },
  handler: async (ctx, { callId, error }) => {
    const call = await ctx.db.get(callId);
    if (call?.reportState !== "pending") return;
    const attempts = (call.reportAttempts ?? 0) + 1;
    const next = REPORT_RETRY_MS[attempts];
    await ctx.db.patch(callId, { reportAttempts: attempts, reportError: error.slice(0, 300), ...(next === undefined ? { reportState: "failed" as const } : {}) });
    if (next !== undefined) await ctx.scheduler.runAfter(next, internal.mates.phone.deliverReport, { callId });
  },
});

// Not in convex/_generated until the next push, so named here.
const giveToCloudRef = makeFunctionReference<"mutation", { callId: Id<"matePhoneCalls"> }, boolean>("mates/phoneFromMac:giveToCloud");

/** Send a call's report to the mate from Convex, when the agent's own send did not land. */
export const deliverReport = internalAction({
  args: { callId: v.id("matePhoneCalls") },
  handler: async (ctx, { callId }) => {
    const pending = await ctx.runQuery(internal.mates.phone.reportContext, { callId });
    if (!pending) return;
    // From here the Mac that placed it may not take it; it may have just now.
    if (pending.fromMac && !(await ctx.runMutation(giveToCloudRef, { callId }))) return;
    const target = flueTarget();
    if (!target) {
      await ctx.runMutation(internal.mates.phone.reportFailed, { callId, error: "FLUE_MATE_URL / FLUE_EVAL_URL is not configured" });
      return;
    }
    try {
      const { idempotencyKey, ...signal } = pending.report;
      const response = await fetch(`${target.url}/agents/mate/${pending.mateId}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(target.token ? { Authorization: `Bearer ${target.token}` } : {}) },
        body: JSON.stringify({ idempotencyKey, kind: "signal", ...signal, initialData: pending.seed }),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status} ${(await response.text().catch(() => "")).slice(0, 120)}`);
      await ctx.runMutation(internal.mates.phone.reportDelivered, { callId });
    } catch (error) {
      await ctx.runMutation(internal.mates.phone.reportFailed, { callId, error: error instanceof Error ? error.message : String(error) });
    }
  },
});

/** A mate went with its owner's account (core/users/deletion.ts): the calls it had, words included, a batch at a time. */
export const dropCalls = internalMutation({
  args: { mateId: v.id("mates") },
  handler: async (ctx, { mateId }): Promise<null> => {
    const calls = await ctx.db.query("matePhoneCalls").withIndex("by_mate_started", (q) => q.eq("mateId", mateId)).take(20);
    for (const { _id } of calls) await ctx.db.delete(_id);
    if (calls.length === 20) await ctx.scheduler.runAfter(0, internal.mates.phone.dropCalls, { mateId });
    return null;
  },
});

/** The mate's own view of its line (recent_calls): newest first, transcripts only when asked. */
export const callsForAgent = query({
  args: { secret: v.string(), mateId: v.id("mates"), limit: v.optional(v.number()), transcripts: v.optional(v.boolean()) },
  handler: async (ctx, { secret, mateId, limit, transcripts }) => {
    requireServerSecret(secret);
    return await recentCallsOf(ctx, mateId, limit, transcripts);
  },
});

export async function recentCallsOf(ctx: QueryCtx, mateId: Id<"mates">, limit = 10, transcripts = false) {
  const rows = await ctx.db
    .query("matePhoneCalls")
    .withIndex("by_mate_started", (q) => q.eq("mateId", mateId))
    .order("desc")
    .take(Math.min(Math.max(limit, 1), 20));
  return rows.map((call) => ({
    direction: call.direction,
    otherParty: call.otherParty,
    role: call.role,
    startedAt: new Date(call.startedAt).toISOString(),
    seconds: call.seconds ?? null,
    outcome: call.outcome ?? (call.endedAt ? "answered" : "in progress"),
    summary: call.summary ?? "",
    ...(call.message ? { message: call.message } : {}),
    ...(transcripts ? { transcript: (call.transcript ?? []).map(({ speaker, text }) => ({ speaker, text })) } : {}),
  }));
}
