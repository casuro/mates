"use node";

import { ConvexError, v } from "convex/values";
import { makeFunctionReference } from "convex/server";
import WebSocket from "ws";
import { action, internalAction, type ActionCtx } from "../_generated/server";
import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { costSite } from "../lib/ai/costSites";
import { toMicros } from "../lib/ai/costLedger";
import {
  VOICE_MAX_MS,
  VOICE_MIN_SECONDS,
  VOICE_MODEL,
  VOICE_KEY_REFUSED,
  VOICE_NEEDS_KEY,
  VOICE_SEGMENT_MS,
  VOICE_SESSIONS,
  VOICE_USD_PER_MINUTE,
  checkVoiceBody,
  listenToVoice,
  voiceSession,
  voiceSidebandUrl,
  type VoiceCallBody,
  type VoiceSocket,
} from "../lib/mateVoice";
import { DEFAULT_VOICE, voiceOf } from "../../src/lib/mate-chat/voices";

// A voice call with a mate from its chat, or with an app's builder from the app's.
// `open` checks the caller owns the mate (mates/index.ts voiceCaller), `openForApp` that they manage the
// app (microApps/apps.ts voiceCaller), `openForMac` that they are in the organization (voiceMemberCaller), and all that the organization can pay; the call then opens the session with Casuro's key
// and answers the browser's offer; `watch` then listens beside the call for the seconds OpenAI counts
// and books them. The agent's own work during a call is its ordinary turns, metered as ever.
//
// The ledger: one row for each stretch of VOICE_SEGMENT_MS, opened before the stretch (so the credits
// are looked at again as the call goes on, and a call out of credits is closed) and settled after it
// with the seconds it added. Short stretches also stay under an action's ten minutes and the ledger's
// fifteen (costLedger.ts LEDGER_STALE_MS).

export const MATE_VOICE_SITE = "mates.voice";
export const APP_VOICE_SITE = "apps.voice";
/** Times in a row the server's connection may fail before the call is ended. */
const LOST_MAX = 3;
const LOST_WAIT_MS = 2_000;
const OPEN_TIMEOUT_MS = 20_000;

const watchArgs = {
  sessionId: v.string(),
  organizationId: v.id("organizations"),
  userId: v.id("users"),
  startedAt: v.number(),
  /** Which stretch this is; its ledger row is already open. */
  segment: v.number(),
  /** The session's seconds so far, and how many of them are booked. */
  seconds: v.number(),
  booked: v.number(),
  /** Failed connections in a row. */
  lost: v.number(),
  callKey: v.string(),
  /** What its seconds are booked under; a call from before Apps had one is a mate's. */
  siteKey: v.optional(v.string()),
};
type Watch = {
  sessionId: string;
  organizationId: Id<"organizations">;
  userId: Id<"users">;
  startedAt: number;
  segment: number;
  seconds: number;
  booked: number;
  lost: number;
  callKey: string;
  siteKey?: string;
};

// Not in convex/_generated until the next push (every checkout shares the dev deployment), so named here.
const watchRef = makeFunctionReference<"action", Watch>("mates/voice:watch");
type Caller = { userId: Id<"users">; organizationId: Id<"organizations">; blocked?: string; voice?: string } | null;
const mateCallerRef = makeFunctionReference<"query", { mateId: Id<"mates"> }, Caller>("mates/index:voiceCaller");
const memberCallerRef = makeFunctionReference<"query", { organizationId: Id<"organizations"> }, Caller>("mates/index:voiceMemberCaller");
const appCallerRef = makeFunctionReference<"query", { appId: Id<"microApps"> }, Caller>("microApps/apps:voiceCaller");
const blockedRef = makeFunctionReference<"query", { organizationId: Id<"organizations">; userId: Id<"users"> }, string | null>("mates/index:voiceBlocked");

const rowKey = (callKey: string, segment: number) => `mate-voice:${callKey}:${segment}`;

/** Opens a stretch's row. */
async function startRow(ctx: Pick<ActionCtx, "runMutation">, who: Pick<Watch, "organizationId" | "userId" | "callKey" | "siteKey">, segment: number): Promise<void> {
  const siteKey = who.siteKey ?? MATE_VOICE_SITE;
  await ctx.runMutation(internal.lib.ai.costLedger.start, {
    idempotencyKey: rowKey(who.callKey, segment),
    occurredAt: Date.now(),
    ownerType: "organization",
    organizationId: who.organizationId,
    userId: who.userId,
    siteKey,
    costCategory: costSite(siteKey).costCategory,
    recordedBy: "core",
    provider: "openai",
    model: VOICE_MODEL,
    unit: "seconds",
    subjectType: "voiceCall",
    subjectId: who.callKey,
    correlationId: who.callKey,
  });
}

async function settleRow(ctx: Pick<ActionCtx, "runMutation">, callKey: string, segment: number, seconds: number, sessionId: string): Promise<void> {
  await ctx.runMutation(internal.lib.ai.costLedger.settle, {
    idempotencyKey: rowKey(callKey, segment),
    settledAt: Date.now(),
    status: "completed",
    quantity: seconds,
    costMicros: toMicros((seconds / 60) * VOICE_USD_PER_MINUTE),
    costStatus: "estimated",
    providerRequestId: sessionId,
  });
}

/** Opens the call `caller` may make, paid by their organization, and leaves `watch` listening to it. */
async function openCall(
  ctx: Pick<ActionCtx, "runMutation" | "scheduler">,
  caller: Caller,
  body: Omit<VoiceCallBody, "voice"> & { voice?: string },
  siteKey: string,
): Promise<{ sdp: string }> {
  if (!caller) throw new ConvexError("You cannot make a call here");
  const apiKey = process.env.OPENAI_API_KEY?.trim();
  if (!apiKey) throw new ConvexError(VOICE_NEEDS_KEY);
  if (caller.blocked) throw new ConvexError(`${caller.blocked}. Credits are managed under Settings > Billing.`);
  const checked = checkVoiceBody(body);
  if (!checked.ok) throw new ConvexError(checked.error);
  const { call } = checked;
  const who = { userId: caller.userId, organizationId: caller.organizationId, siteKey };
  const callKey = crypto.randomUUID();
  await startRow(ctx, { ...who, callKey }, 0);
  let sessionId = "";
  let sdp = "";
  let failure = "";
  let keyRefused = false;
  try {
    const response = await fetch(VOICE_SESSIONS, {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({ session: voiceSession(call), transport: { type: "webrtc", sdp: call.sdp } }),
      signal: AbortSignal.timeout(OPEN_TIMEOUT_MS),
    });
    const body = await response.json().catch(() => null);
    sessionId = typeof body?.session?.id === "string" ? body.session.id : "";
    sdp = typeof body?.transport?.sdp === "string" ? body.transport.sdp : "";
    keyRefused = response.status === 401 || response.status === 403;
    if (!response.ok || !sessionId || !sdp) failure = `${response.status} ${String(body?.error?.message ?? "no session").slice(0, 300)}`;
  } catch (error) {
    failure = error instanceof Error ? error.message : String(error);
  }
  if (failure) {
    // eslint-disable-next-line no-console -- the provider's own reason, for the server log; the person gets one sentence
    console.error(`[voice] a call did not open: ${failure}`);
    await ctx.runMutation(internal.lib.ai.costLedger.settle, {
      idempotencyKey: rowKey(callKey, 0),
      settledAt: Date.now(),
      status: "failed",
      costStatus: "unknown",
      error: failure,
    });
    throw new ConvexError(keyRefused ? VOICE_KEY_REFUSED : "The voice did not answer. Try again in a moment.");
  }
  await ctx.scheduler.runAfter(0, watchRef, { ...who, callKey, sessionId, startedAt: Date.now(), segment: 0, seconds: 0, booked: 0, lost: 0 });
  return { sdp };
}

const callArgs = { sdp: v.string(), voice: v.optional(v.string()), instructions: v.string(), opening: v.string() };

/** The owner's call with their mate, paid by the mate's organization. In the mate's own voice, unless the caller names another than the default. */
export const open = action({
  args: { mateId: v.id("mates"), ...callArgs },
  handler: async (ctx, { mateId, ...call }): Promise<{ sdp: string }> => {
    const caller = await ctx.runQuery(mateCallerRef, { mateId });
    const asked = voiceOf(call.voice);
    return await openCall(ctx, caller, { ...call, voice: asked === DEFAULT_VOICE ? caller?.voice : asked }, MATE_VOICE_SITE);
  },
});

/** A member's call with a mate on their own Mac, from the Mac app, paid by the organization open there. */
export const openForMac = action({
  args: { organizationId: v.id("organizations"), ...callArgs },
  handler: async (ctx, { organizationId, ...call }): Promise<{ sdp: string }> =>
    await openCall(ctx, await ctx.runQuery(memberCallerRef, { organizationId }), call, MATE_VOICE_SITE),
});

/** A call with an app's builder, for whoever manages the app, paid by the app's organization. */
export const openForApp = action({
  args: { appId: v.id("microApps"), ...callArgs },
  handler: async (ctx, { appId, ...call }): Promise<{ sdp: string }> =>
    await openCall(ctx, await ctx.runQuery(appCallerRef, { appId }), call, APP_VOICE_SITE),
});

export const watch = internalAction({
  args: watchArgs,
  handler: async (ctx, call): Promise<void> => {
    const apiKey = process.env.OPENAI_API_KEY?.trim();
    if (!apiKey) throw new Error("OPENAI_API_KEY is not configured");
    const headers = { Authorization: `Bearer ${apiKey}` };
    await follow(ctx, call, new WebSocket(voiceSidebandUrl(call.sessionId), { headers }) as unknown as VoiceSocket, headers);
  },
});

/** One stretch of a call, heard on `socket` and booked; exported for the tests, which bring their own. */
export async function follow(ctx: Pick<ActionCtx, "runQuery" | "runMutation" | "scheduler">, call: Watch, socket: VoiceSocket, headers: Record<string, string>, segmentMs = VOICE_SEGMENT_MS): Promise<void> {
  const left = Math.max(0, call.startedAt + VOICE_MAX_MS - Date.now());
  const heard = await listenToVoice({
    socket,
    seconds: call.seconds,
    ms: Math.min(segmentMs, left),
    goOn: async () => {
      if (left <= segmentMs) return false;
      if (await ctx.runQuery(blockedRef, { organizationId: call.organizationId, userId: call.userId })) return false;
      await startRow(ctx, call, call.segment + 1);
      return true;
    },
  });
  const lost = heard.end !== "lost" ? 0 : heard.opened ? 1 : call.lost + 1;
  if (heard.end === "lost" && lost < LOST_MAX) {
    // The same stretch again: the row stays open, and OpenAI's total carries what was missed.
    await ctx.scheduler.runAfter(LOST_WAIT_MS, watchRef, { ...call, seconds: heard.seconds, lost });
    return;
  }
  if (heard.end === "lost" || heard.end === "unclosed") {
    // Nobody is counting: the call has ended already, or it is ended here.
    await fetch(`${VOICE_SESSIONS}/${encodeURIComponent(call.sessionId)}/hangup`, { method: "POST", headers }).catch(() => null);
  }
  const seconds = Math.max(heard.seconds, VOICE_MIN_SECONDS);
  await settleRow(ctx, call.callKey, call.segment, Math.max(0, seconds - call.booked), call.sessionId);
  if (heard.end === "time") {
    await ctx.scheduler.runAfter(0, watchRef, { ...call, segment: call.segment + 1, seconds, booked: seconds, lost: 0 });
  }
}
