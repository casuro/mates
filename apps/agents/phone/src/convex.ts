// The phone agent's calls into Convex (convex/mates/phone.ts), behind the
// server secret like every other glue call. Convex decides who is on the
// line and remembers each call; the agent only reports what it hears.
import { anyApi } from "convex/server";
import { convexClient, glueSecret } from "./glue";
import type { CallerMessage, CallReportSignal } from "./protocol";

export interface ResolvedLine {
  numberId: string;
  mateId: string;
  organizationId: string;
  ownerId: string;
  phoneNumber: string;
  carrier: "telnyx" | "plivo";
  /** What carries this number's calls: LiveKit (agent.ts), or OpenAI's own SIP (openai-sip/). */
  route: "livekit" | "openai";
  mateName: string;
  instructions: string;
  /** Somebody else wrote those, and shared the mate by link. Absent is the owner's own. */
  fromLink?: boolean;
  /** How the mate sounds, one of GPT-Live's voices. */
  voice: string;
  timezone: string | null;
  ownerName: string;
  role: "owner" | "guest";
  ownerVerified: boolean;
  hasPin: boolean;
  verifying: boolean;
  refusal: string | null;
}

export type VerifyResult = { ok: true } | { ok: false; reason: "no_verification" | "withheld" | "wrong_code" | "too_many_failures" };
export type PinResult = { ok: true } | { ok: false; reason: "no_pin" | "locked" | "wrong_pin" };

export interface TranscriptLine {
  speaker: "caller" | "mate";
  text: string;
  at: number;
}

export async function resolveLine(dialled: string, caller: string): Promise<ResolvedLine | null> {
  return (await convexClient().query(anyApi.mates.phone.resolveForAgent, {
    secret: glueSecret(),
    dialled,
    caller,
  })) as ResolvedLine | null;
}

export async function verifyOwner(numberId: string, caller: string, code: string): Promise<VerifyResult> {
  return (await convexClient().mutation(anyApi.mates.phone.verifyOwnerForAgent, {
    secret: glueSecret(),
    numberId,
    caller,
    code,
  })) as VerifyResult;
}

export async function checkPin(numberId: string, pin: string): Promise<PinResult> {
  return (await convexClient().mutation(anyApi.mates.phone.checkPinForAgent, {
    secret: glueSecret(),
    numberId,
    pin,
  })) as PinResult;
}

export async function startCall(input: {
  numberId: string;
  direction: "inbound" | "outbound";
  otherParty: string;
  role: "owner" | "guest";
  livekitRoom: string;
}): Promise<string> {
  return (await convexClient().mutation(anyApi.mates.phone.startCallForAgent, {
    secret: glueSecret(),
    ...input,
  })) as string;
}

export type Claim = { claimed: true } | { claimed: false; why: "same_call" | "already_calling" };

/** The one permission to dial `to` through OpenAI, and the call's record; a second claim of the same call gets a no. */
export async function claimOutbound(input: { numberId: string; to: string; role: "owner" | "guest"; livekitRoom: string }): Promise<Claim> {
  return (await convexClient().mutation(anyApi.mates.phone.claimOutboundForAgent, { secret: glueSecret(), ...input })) as Claim;
}

/** What the session measured, priced in Convex from the rate card. */
export interface CallUsage {
  stt?: { model: string; seconds: number };
  tts?: { model: string; seconds: number; provider?: "openai" | "livekit-inference" };
  llm?: { model: string; inputTokens: number; outputTokens: number; provider?: "openai" | "livekit-inference" };
  /** GPT-Live's own count of the session's seconds, on a call with no LiveKit in it (openai-sip/). */
  live?: { model: string; seconds: number };
}

export async function finishCall(input: {
  livekitRoom: string;
  seconds: number;
  outcome: string;
  role: "owner" | "guest";
  summary?: string;
  message?: CallerMessage;
  transcript: TranscriptLine[];
  usage: CallUsage;
}): Promise<{ mateId: string; report: CallReportSignal | null }> {
  return await convexClient().mutation(anyApi.mates.phone.finishCallForAgent, { secret: glueSecret(), ...input });
}

/** The mate has the call: Convex's backstop stands down. */
export async function markReported(livekitRoom: string): Promise<void> {
  await convexClient().mutation(anyApi.mates.phone.markReportedForAgent, { secret: glueSecret(), livekitRoom });
}

/** The seed a mate's conversation is created with, for a first send from the phone. */
export async function mateSeed(mateId: string): Promise<unknown> {
  return await convexClient().query(anyApi.mates.index.getForAgent, { mateId, secret: glueSecret() });
}
