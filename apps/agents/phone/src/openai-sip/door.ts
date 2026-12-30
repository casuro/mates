// Where a carrier asks what to do with a call to one of our numbers. The
// carrier says which number was dialled, in a request it signs; the call is
// sent on to OpenAI, encrypted, with that number in a ticket of ours.
import { createHmac, createPublicKey, timingSafeEqual, verify } from "node:crypto";
import type { IncomingHttpHeaders } from "node:http";
import { PLIVO_TICKET_KEY, TICKET_HEADER, callerIn, usNumber, writeTicket } from "./ticket";

const TELNYX_API = "https://api.telnyx.com/v2";
/** How old a signed request may be. */
const TOLERANCE_S = 5 * 60;
/** How long OpenAI has to take the call. */
const RING_S = 30;
/** A little over the route's own 15 minutes, for a call our server lost hold of. */
const LONGEST_S = 16 * 60;

export interface Doors {
  projectId: string;
  /** What tickets are sealed with. */
  secret: string;
  telnyx?: { apiKey: string; publicKey: string };
  plivo?: { authToken: string };
}

const first = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value) ?? "";
type Log = (message: string, fields?: Record<string, unknown>) => void;

// --- Plivo: it asks for XML, and one answer is the whole job. ---

/** Plivo's V3 signature: the address, the fields in order of name, and the nonce, under the account's token. */
export function signedByPlivo(authToken: string, address: string, fields: URLSearchParams, headers: IncomingHttpHeaders): boolean {
  const nonce = first(headers["x-plivo-signature-v3-nonce"]);
  if (!nonce) return false;
  const names = [...new Set(fields.keys())].sort();
  const said = names.flatMap((name) => fields.getAll(name).sort().map((value) => `${name}${value}`)).join("");
  // An address with no query of its own still gets the question mark.
  const expected = createHmac("sha256", authToken).update(`${address}${names.length ? "?" : ""}${said}.${nonce}`).digest();
  return first(headers["x-plivo-signature-v3"])
    .split(",")
    .some((signature) => {
      const given = Buffer.from(signature.trim(), "base64");
      return given.length === expected.length && timingSafeEqual(given, expected);
    });
}

const HANG_UP = "<Response><Hangup/></Response>";

/** What Plivo is to do with the call it asks about. */
export function plivoAnswer(doors: Doors, fields: URLSearchParams, log: Log): string {
  const to = /^\+?(1?\d{10})$/.exec(fields.get("To") ?? "")?.[1];
  if (fields.get("Direction") !== "inbound" || !to) {
    log("a carrier's call was not sent on", { carrier: "plivo", why: "it names no number of ours" });
    return HANG_UP;
  }
  const number = usNumber(to);
  const ticket = writeTicket(doors.secret, number, callerIn(fields.get("From") ?? ""));
  log("a carrier's call was sent on", { carrier: "plivo", line: number.slice(-4) });
  return `<Response><Dial timeout="${RING_S}" timeLimit="${LONGEST_S}"><User sipHeaders="${PLIVO_TICKET_KEY}=${ticket}">sip:${doors.projectId}@sip.api.openai.com:5061;transport=tls</User></Dial><Hangup/></Response>`;
}

// --- Telnyx: it tells us what happens, and we say what to do next. ---

/** The start of an Ed25519 public key as DER; Telnyx gives the 32 bytes after it. */
const ED25519_DER = Buffer.from("302a300506032b6570032100", "hex");

/** Whether Telnyx signed this delivery: Ed25519 over timestamp|body. */
export function signedByTelnyx(publicKey: string, body: string, headers: IncomingHttpHeaders, now = Date.now()): boolean {
  const timestamp = first(headers["telnyx-timestamp"]);
  if (!/^\d+$/.test(timestamp) || Math.abs(now / 1000 - Number(timestamp)) > TOLERANCE_S) return false;
  try {
    const key = createPublicKey({ key: Buffer.concat([ED25519_DER, Buffer.from(publicKey, "base64")]), format: "der", type: "spki" });
    return verify(null, Buffer.from(`${timestamp}|${body}`), key, Buffer.from(first(headers["telnyx-signature-ed25519"]), "base64"));
  } catch {
    return false;
  }
}

export type TelnyxApi = (path: string, body: Record<string, unknown>) => Promise<{ ok: boolean; status: number; id: string | null }>;

export const telnyxApi = (apiKey: string): TelnyxApi => async (path, body) => {
  try {
    const response = await fetch(`${TELNYX_API}${path}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    });
    const told = (await response.json().catch(() => null)) as { data?: { call_control_id?: string } } | null;
    return { ok: response.ok, status: response.status, id: told?.data?.call_control_id ?? null };
  } catch {
    return { ok: false, status: 0, id: null };
  }
};

interface TelnyxEvent {
  id?: string;
  event_type?: string;
  payload?: { call_control_id?: string; connection_id?: string; direction?: string; from?: string; to?: string; client_state?: string; hangup_cause?: string };
}

const EVENTS_REMEMBERED = 1_000;

/**
 * Telnyx's calls, each a caller's leg and ours to OpenAI. The caller hears
 * ringing until OpenAI has taken the call: only then is their leg answered,
 * and the two are joined. Not Telnyx's transfer, which does the same in one
 * step for $0.10 a call (telnyx.com/pricing/call-control, 2026-12-23).
 */
export function telnyxDoor(doors: Doors, api: TelnyxApi, log: Log): (body: string) => Promise<void> {
  /** By the caller's leg. */
  const calls = new Map<string, { onward: string | null; answered: boolean }>();
  const seen = new Set<string>();
  const act = (leg: string, action: string, body: Record<string, unknown> = {}) => api(`/calls/${encodeURIComponent(leg)}/actions/${action}`, body);

  /** Let the caller go: a busy or declined tone if they are still ringing. */
  const letGo = async (leg: string, cause = "CALL_REJECTED") => {
    const call = calls.get(leg);
    if (!call) return;
    calls.delete(leg);
    if (call.answered) await act(leg, "hangup");
    else await act(leg, "reject", { cause });
  };

  return async (body) => {
    const event = (JSON.parse(body) as { data?: TelnyxEvent }).data;
    const leg = event?.payload?.call_control_id;
    if (!event?.id || !leg || seen.has(event.id)) return;
    seen.add(event.id);
    if (seen.size > EVENTS_REMEMBERED) seen.delete(seen.values().next().value!);
    const payload = event.payload!;
    /** Set on our leg to OpenAI: the caller's leg it is for. */
    const caller = payload.client_state ? Buffer.from(payload.client_state, "base64").toString("utf8") : null;

    if (event.event_type === "call.initiated" && payload.direction === "incoming" && !caller) {
      const to = /^\+?(1?\d{10})$/.exec(payload.to ?? "")?.[1];
      if (!to) {
        log("a carrier's call was not sent on", { carrier: "telnyx", why: "it names no number of ours" });
        await act(leg, "reject", { cause: "NOT_FOUND" });
        return;
      }
      const number = usNumber(to);
      const call = { onward: null as string | null, answered: false };
      calls.set(leg, call);
      const dialled = await api("/calls", {
        connection_id: payload.connection_id,
        to: `sip:${doors.projectId}@sip.api.openai.com:5061`,
        from: payload.from,
        link_to: leg,
        bridge_intent: true,
        sip_transport_protocol: "TLS",
        media_encryption: "SRTP",
        custom_headers: [{ name: TICKET_HEADER, value: writeTicket(doors.secret, number, callerIn(payload.from ?? "")) }],
        client_state: Buffer.from(leg).toString("base64"),
        timeout_secs: RING_S,
        time_limit_secs: LONGEST_S,
        command_id: event.id,
      });
      log(dialled.ok ? "a carrier's call was sent on" : "a carrier's call was not sent on", { carrier: "telnyx", line: number.slice(-4), http: dialled.status });
      if (!dialled.id) return letGo(leg, "TEMPORARILY_UNAVAILABLE");
      call.onward = dialled.id;
      // The caller gave up while it was being placed.
      if (!calls.has(leg)) await act(dialled.id, "hangup");
      return;
    }

    if (caller) {
      const call = calls.get(caller);
      if (event.event_type === "call.answered") {
        // OpenAI has the call. Without its caller there is nobody to join it to.
        if (!call) return void (await act(leg, "hangup"));
        call.onward = leg;
        if (!(await act(caller, "answer")).ok) {
          await act(leg, "hangup");
          await letGo(caller);
        }
      } else if (event.event_type === "call.hangup") {
        await letGo(caller, payload.hangup_cause === "user_busy" ? "USER_BUSY" : "CALL_REJECTED");
      }
      return;
    }

    const call = calls.get(leg);
    if (!call) return;
    if (event.event_type === "call.answered") {
      call.answered = true;
      if (call.onward && (await act(leg, "bridge", { call_control_id: call.onward })).ok) return;
      log("a carrier's call could not be joined", { carrier: "telnyx" });
      if (call.onward) await act(call.onward, "hangup");
      await letGo(leg);
    } else if (event.event_type === "call.hangup") {
      calls.delete(leg);
      if (call.onward) await act(call.onward, "hangup");
    }
  };
}
