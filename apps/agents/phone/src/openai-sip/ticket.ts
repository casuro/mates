// Which number was dialled, carried through the carrier to OpenAI and back to
// us in a SIP header nobody else can write.
import { createHmac, timingSafeEqual } from "node:crypto";

/** Longer than a call takes to get from the carrier to OpenAI's webhook, and little more. */
const GOOD_FOR_S = 60;
/** Plivo writes X-PH- before the names it is given. */
export const TICKET_HEADER = "X-Casuro-Call";
export const PLIVO_TICKET_KEY = "CasuroCall";
const NAMES = new Set([TICKET_HEADER.toLowerCase(), `x-ph-${PLIVO_TICKET_KEY.toLowerCase()}`]);

/** +1 and ten digits, however a carrier wrote it. */
export const usNumber = (digits: string) => (digits.length === 10 ? `+1${digits}` : `+${digits}`);

/** Who is calling, as a carrier's request names them. */
export function callerIn(from: string): string {
  const digits = /^(?:sips?:)?\+?(\d{10,15})(?:@.*)?$/i.exec(from.trim())?.[1];
  return digits ? usNumber(digits) : "anonymous";
}

/** The caller is under the seal too, so a ticket cannot be used with another caller ID. */
const seal = (secret: string, number: string, expires: string, caller: string) => createHmac("sha256", secret).update(`casuro-call|${number}|${expires}|${caller}`).digest("hex").slice(0, 30);

/** Letters and digits only, 47 of them: a carrier may pass nothing else, or nothing longer, in a header. */
export function writeTicket(secret: string, number: string, caller: string, now = Date.now()): string {
  const digits = /^\+1(\d{10})$/.exec(number)?.[1];
  if (!digits) throw new Error("a ticket is for a US number");
  const expires = Math.floor(now / 1000 + GOOD_FOR_S).toString(36).padStart(7, "0");
  return `${digits}${expires}${seal(secret, number, expires, caller)}`;
}

/** The number dialled, or null when the ticket is not ours, is old, or came with another caller. */
export function readTicket(secret: string, ticket: string, caller: string, now = Date.now()): string | null {
  const [, digits, expires, given] = /^(\d{10})([0-9a-z]{7})([0-9a-f]{30})$/.exec(ticket.trim()) ?? [];
  if (!digits || !expires || !given) return null;
  const left = Number.parseInt(expires, 36) - now / 1000;
  const number = `+1${digits}`;
  if (left < 0 || left > GOOD_FOR_S + 5 || !timingSafeEqual(Buffer.from(given), Buffer.from(seal(secret, number, expires, caller)))) return null;
  return number;
}

export const isTicketHeader = (name: string) => NAMES.has(name.toLowerCase());
