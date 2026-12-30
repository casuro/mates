// What the phone agent (apps/agents/phone) and Flue agree on: the job metadata
// an outbound call is dispatched with, and the signals the mate receives.
// The two packages deploy apart and cannot import each other, so the file
// is kept twice, byte for byte: apps/agents/phone/src/protocol.ts and
// apps/agents/flue/src/phone-protocol.ts. tests/phone-protocol.test.mjs fails if
// they differ; change both together. No imports, so either side can hold it.

/** The name the LiveKit dispatch rule and explicit dispatches use. */
export const PHONE_AGENT_NAME = "mate-phone";

/** Rooms the inbound dispatch rule makes start with this; outbound rooms too. */
export const PHONE_ROOM_PREFIX = "phone-";

/** Explicit dispatch metadata for a call the mate places (JSON). */
export interface OutboundJob {
  direction: "outbound";
  /** The mate's own number, E.164: what the callee sees and what resolves the line. */
  from: string;
  /** Who to call, E.164. */
  to: string;
  /** Why the mate is calling, in the mate's words, read to nobody but the agent. */
  reason: string;
  /** What the mate wants said or found out. */
  briefing: string;
}

/**
 * What Flue posts to the phone's OpenAI route (`/calls`, behind the server
 * secret) for a number that calls out with no LiveKit in it.
 * `key` is the call itself: sent again
 * under the same key it is the same call, and never rings twice.
 */
export interface DirectCall extends OutboundJob {
  key: string;
}

/** Its answer. A call that is placed reports back as phone.call, even one that never connects. */
export type DirectCallAnswer = { placed: true } | { placed: false; reason: string };

/**
 * The owner's words on a call reach the mate as an ordinary user turn, the
 * way Telegram's do: a signal renders as an envelope about an event, which
 * a model reads as news that someone said something rather than as its
 * owner talking, and then asks them to confirm in the chat. The turn
 * starts with this marker so the mate knows it is read aloud.
 */
export const PHONE_TURN_MARK = "[Phone";
export const phoneTurnMark = (pin: PhoneRequest["pin"]): string => (pin === "checked" ? "[Phone, PIN checked]" : "[Phone]");
/** What a turn's mark says of the PIN; null when it did not come from a call. */
export const phoneTurnPin = (body: string): PhoneRequest["pin"] | null =>
  body.startsWith(phoneTurnMark("checked")) ? "checked" : body.startsWith(PHONE_TURN_MARK) ? "none" : null;

/** The signal type a finished call arrives as (built in convex/mates/phone.ts callReport). */
export const PHONE_CALL_SIGNAL = "phone.call";

/** What the voice agent hands the mate: the owner on the line. */
export interface PhoneRequest {
  caller: "owner";
  /** "checked" once the owner said their PIN on this call; "none" when no PIN is set. */
  pin: "checked" | "none";
  text: string;
}

/** `phone.call` body: a finished call, for the mate's memory. */
export interface PhoneCallReport {
  direction: "inbound" | "outbound";
  otherParty: string;
  role: "owner" | "guest";
  seconds: number;
  outcome: string;
  summary: string;
  /** The message a caller left, when they left one. */
  message?: CallerMessage;
  transcript: { speaker: "caller" | "mate"; text: string }[];
}

/** What take_message records: who, how to reach them, what they want. */
export interface CallerMessage {
  callerName: string;
  reachAt: string;
  text: string;
}

/** A closed call's phone.call signal, exactly as Convex built it. */
export interface CallReportSignal {
  idempotencyKey: string;
  type: string;
  attributes: Record<string, string>;
  body: string;
}

