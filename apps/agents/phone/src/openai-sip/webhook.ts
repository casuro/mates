// What OpenAI tells us when the carrier sends a call straight to it: the
// signed live.transport.incoming webhook.
import { createHmac, timingSafeEqual } from "node:crypto";
import { isTicketHeader, readTicket, usNumber } from "./ticket";

/** How old a delivery may be: the window OpenAI's own SDK allows. */
const TOLERANCE_S = 5 * 60;

type Headers = Record<string, string | string[] | undefined>;
const header = (headers: Headers, name: string): string => {
  const value = headers[name];
  return (Array.isArray(value) ? value[0] : value) ?? "";
};

/**
 * Whether OpenAI signed this delivery (standardwebhooks.com): HMAC-SHA256
 * over id.timestamp.body, keyed with the secret after its whsec_ prefix.
 * While a secret is being rotated the header carries several signatures.
 */
export function signedByOpenAI(body: string, headers: Headers, secret: string, now = Date.now()): boolean {
  const id = header(headers, "webhook-id");
  const timestamp = header(headers, "webhook-timestamp");
  if (!id || !/^\d+$/.test(timestamp) || Math.abs(now / 1000 - Number(timestamp)) > TOLERANCE_S) return false;
  const key = Buffer.from(secret.replace(/^whsec_/, ""), "base64");
  if (!key.length) return false;
  const expected = createHmac("sha256", key).update(`${id}.${timestamp}.${body}`).digest();
  return header(headers, "webhook-signature")
    .split(" ")
    .some((entry) => {
      const [version, signature = ""] = entry.split(",");
      const given = Buffer.from(signature, "base64");
      return version === "v1" && given.length === expected.length && timingSafeEqual(given, expected);
    });
}

export interface IncomingCall {
  sessionId: string;
  /** The number dialled, digits only; null when the To header names no number (it may hold our project ID). */
  dialled: string | null;
  /** The number the From header claims. Whoever sent the call wrote it. */
  caller: string;
  /** Which headers came, by name: one of them may still hold the number dialled. */
  headers: string[];
  /** The ticket our own door wrote, as it came. */
  ticket: string | null;
  /** The number that ticket proves was dialled: null when it proves nothing, absent when the call came with none. */
  proved?: string | null;
  /** The To header with its numbers cut to their last four digits, for the log. */
  to: string;
  /** Whose call it is, by the names in its headers; null when they name neither carrier, or both. */
  carrier: "telnyx" | "plivo" | null;
}

/** Telnyx's own addresses (sip.telnyx.com, 2026-12-23), for a call whose headers do not say its name. */
const TELNYX_HOSTS = /(?<![\d.])(192\.76\.120|64\.16\.(2[2-5]\d)|36\.255\.198|50\.114\.(136|14[4-9]|15[01])|103\.115\.24[47]|185\.246\.4[1-3])\.\d{1,3}(?![\d.])/;

/** The phone number in a SIP header such as `"Ada" <sip:+14155550123@host>;tag=x`, as +digits. */
function phoneIn(value: string): string | null {
  const digits = /(?:sips?|tel):\+?(\d{10,15})(?=[@;>\s]|$)/i.exec(value)?.[1];
  return digits ? usNumber(digits) : null;
}

/** The call a delivery is about, or null when it is about something else. */
export function incomingCall(body: string, secret: string): IncomingCall | null {
  let event: { type?: unknown; data?: { type?: unknown; session_id?: unknown; sip_headers?: unknown } } | null;
  try {
    event = JSON.parse(body);
  } catch {
    return null;
  }
  const data = event?.data;
  if (event?.type !== "live.transport.incoming" || data?.type !== "sip" || typeof data.session_id !== "string" || !data.session_id) return null;
  const headers = Array.isArray(data.sip_headers) ? (data.sip_headers as { name?: unknown; value?: unknown }[]) : [];
  const read = (name: string) => headers.map((h) => (typeof h?.name === "string" && h.name.toLowerCase() === name && typeof h.value === "string" ? h.value : "")).find(Boolean) ?? "";
  const named = headers.flatMap((h) => (typeof h?.name === "string" && typeof h.value === "string" ? [{ name: h.name.toLowerCase(), value: h.value }] : []));
  const all = named.map((h) => `${h.name}: ${h.value}`).join("\n");
  const telnyx = /telnyx/i.test(all) || TELNYX_HOSTS.test(all);
  const plivo = /plivo|^x-ph-/im.test(all);
  const caller = phoneIn(read("from")) ?? "anonymous";
  const ticket = named.find((h) => isTicketHeader(h.name))?.value ?? null;
  return {
    sessionId: data.session_id,
    dialled: phoneIn(read("to")),
    caller,
    headers: headers.flatMap((h) => (typeof h?.name === "string" ? [h.name] : [])),
    ticket,
    ...(ticket === null ? {} : { proved: readTicket(secret, ticket, caller) }),
    to: read("to").replace(/\d{7,}(?=\d{4})/g, "..."),
    carrier: telnyx === plivo ? null : telnyx ? "telnyx" : "plivo",
  };
}
