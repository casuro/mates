import { channelName, SHARING_LEVEL_LABEL } from "../../../../web/src/lib/mate-chat/channels";

// What an approval says and how it is answered, by the web's rules
// (apps/web/src/lib/mate-approvals.ts, components/mates/mate-approvals.tsx),
// which this app's bundle cannot reach. tests/mobile-approvals.test.mjs
// holds the two together.

/** "always" is for a task to an outside agent: this one is sent, and later ones without asking. */
export type Answer = "approved" | "always" | "denied";

export function decisionOf(answer: Answer): { decision: "approved" | "denied"; always?: true } {
  return answer === "always" ? { decision: "approved", always: true } : { decision: answer };
}

export function approvalsHere<T extends { mateId: string }>(requests: readonly T[] | undefined, mateId: string): T[] {
  return (requests ?? []).filter((request) => request.mateId === mateId);
}

/** What a request's words are made of (convex/mates/approvals.ts pendingForOwner). */
export interface Asked {
  mateName: string;
  requesterName: string;
  outsideAgent: string | null;
  scope: string;
  level: string;
  expiresAt: number;
}

const mateOf = (request: Asked) => request.mateName || "Your mate";

export function titleOf(request: Asked, scope: string): string {
  return request.outsideAgent
    ? `Send this task to ${request.outsideAgent}?`
    : `${request.requesterName} asks ${request.mateName || "your mate"} to share your ${scope}`;
}

/** How much would be shared, in the owner's words (mate-sharing.tsx levelMeaning). */
export function levelOf(scopeId: string, scope: string, level: string): string {
  const calendar = scopeId === "google-calendar";
  if (level === "full") {
    if (calendar) return "Everything: names, times, people and places";
    if (scopeId === "gmail") return "Everything: what it can read in your email";
    return `Everything: any of its ${scope} tools, and what they return`;
  }
  if (level === "summary" && calendar) return "Titles: event names and times";
  if (level === "summary" && scopeId === "gmail") return "Headlines: subjects, senders and dates, never the text";
  return SHARING_LEVEL_LABEL[level as keyof typeof SHARING_LEVEL_LABEL] ?? level;
}

export function whereOf(request: { channelType: string | null; channelName: string | null }): string {
  if (request.channelType === "direct") return "a direct channel";
  return request.channelType ? channelName({ type: request.channelType, name: request.channelName }) : "a channel";
}

/** A request on two lines of a list, as the web's sidebar has it. */
export function rowOf(request: Asked, scope: string): { title: string; what: string } {
  if (request.outsideAgent) return { title: `${mateOf(request)} asks to send a task`, what: `To ${request.outsideAgent}` };
  const level = SHARING_LEVEL_LABEL[request.level as keyof typeof SHARING_LEVEL_LABEL] ?? request.level;
  return { title: `${request.requesterName} asks ${request.mateName || "your mate"}`, what: `To share ${scope} (${level.toLowerCase()})` };
}

export function timeLeft(at: number, now: number): string {
  const minutes = Math.max(0, Math.round((at - now) / 60_000));
  return minutes < 60 ? `${minutes} min left` : `${Math.round(minutes / 60)} h left`;
}

/** What an answer given here did. */
export function doneWords(request: Asked, answer: Answer): string {
  if (answer === "denied") return "Declined";
  return request.outsideAgent ? `Sent to ${request.outsideAgent}` : `${mateOf(request)} can share it for a day`;
}

/** Why a request went that was not answered here. */
export function goneWords(request: Asked, now: number): string {
  return request.expiresAt <= now ? "The request ran out of time" : "The request was already answered";
}

/**
 * The mate whose chat answers a tapped notification, or null when it opens
 * a channel. An approval asked for in a channel names the channel to open
 * and its mate only as the sender (convex/mates/approvals.ts openRequest).
 */
export function mateToOpen(data: { mateId?: unknown; channelId?: unknown; sender?: unknown }): string | null {
  if (typeof data.mateId === "string" && data.mateId) return data.mateId;
  return typeof data.channelId === "string" && typeof data.sender === "string" && data.sender ? data.sender : null;
}
