// How a mate's phone number and its calls read, on the web's Phone tab
// (components/mates/mate-phone.tsx) and on the phone's mate card. Pure, and
// shared with the iPhone app (README.md in this folder).

/** What became of a call, in a word or two; an outcome not listed reads as itself. */
export const CALL_OUTCOMES: Record<string, string> = {
  answered: "Answered",
  message: "Message taken",
  verified: "Phone verified",
  missed: "Missed",
  refused: "Refused",
  dropped: "Dropped",
  failed: "Failed",
  busy: "Busy",
  voicemail: "Voicemail",
  unclear: "Unclear",
};

/** How long a call lasted: "45s", "1m 5s"; nothing for none. */
export function callLength(seconds: number | undefined): string {
  if (!seconds) return "";
  if (seconds < 60) return `${seconds}s`;
  return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

/** Who was on the other end: the owner, a withheld number, or the number itself. */
export function callParty(call: { role: string; otherParty: string }): string {
  if (call.role === "owner") return "You";
  return call.otherParty === "anonymous" ? "Withheld" : usNumber(call.otherParty);
}

/** One line under a call: what became of it, how long it was, what it was about. */
export function callLine(call: { outcome?: string; endedAt?: number; seconds?: number; summary?: string }): string {
  if (call.endedAt === undefined) return "On the line";
  return [CALL_OUTCOMES[call.outcome ?? ""] ?? call.outcome ?? "", callLength(call.seconds), call.summary ?? ""]
    .filter(Boolean)
    .join(" · ");
}

/** "+14155550123" as "(415) 555-0123" (convex/lib/matePhone.ts formatUsNumber; tests hold the two to each other). */
export function usNumber(e164: string): string {
  const m = /^\+1(\d{3})(\d{3})(\d{4})$/.exec(e164);
  return m ? `(${m[1]}) ${m[2]}-${m[3]}` : e164;
}
