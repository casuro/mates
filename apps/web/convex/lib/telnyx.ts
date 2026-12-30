// The few Telnyx calls a mate's phone number needs: find one, buy it onto
// its home, move it to another, release it. A number's home is what its
// `connection_id` names, and decides where calls in go: the SIP connection
// that sends them to LiveKit (TELNYX_SIP_CONNECTION_ID, set up by
// apps/agents/phone/scripts/setup-mate-phone.ts), or the Voice API application
// that asks our OpenAI phone server about each one (TELNYX_OPENAI_APP_ID).

import { OrderUnclear } from "./matePhone";
import type { CallRoute } from "./matePhone";
import type { AvailableNumber } from "./phoneCarrier";

const API = "https://api.telnyx.com/v2";

/** Telnyx's "nothing matched these filters" code: an empty search, not a fault. */
const NO_RESULTS = "10031";

export class TelnyxError extends Error {
  constructor(readonly status: number, readonly codes: string[], message: string) {
    super(message);
  }
}

function apiKey(): string {
  const key = process.env.TELNYX_API_KEY;
  if (!key) throw new Error("TELNYX_API_KEY is not set");
  return key;
}

export function sipConnectionId(): string {
  const id = process.env.TELNYX_SIP_CONNECTION_ID;
  if (!id) throw new Error("TELNYX_SIP_CONNECTION_ID is not set");
  return id;
}

/** The Voice API application whose calls our OpenAI phone server answers. */
export function openaiAppId(): string {
  const id = process.env.TELNYX_OPENAI_APP_ID;
  if (!id) throw new Error("TELNYX_OPENAI_APP_ID is not set");
  return id;
}

export async function telnyx<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: { Authorization: `Bearer ${apiKey()}`, "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  const json = text ? (JSON.parse(text) as { data?: unknown; errors?: { code?: string; detail?: string; title?: string }[] }) : {};
  if (!res.ok) {
    const errors = json.errors ?? [];
    const detail = errors.map((e) => e.detail ?? e.title).filter(Boolean).join("; ") || res.statusText;
    throw new TelnyxError(res.status, errors.map((e) => e.code ?? ""), `Telnyx ${method} ${path.split("?")[0]}: ${res.status} ${detail}`);
  }
  return json.data as T;
}

interface RawAvailable {
  phone_number: string;
  best_effort?: boolean;
  region_information?: { region_type: string; region_name: string }[];
}

/** US local voice numbers in an area code, nearby ones when it has none. */
export async function searchNumbers(areaCode: string, limit = 10): Promise<AvailableNumber[]> {
  const params = new URLSearchParams({
    "filter[country_code]": "US",
    "filter[phone_number_type]": "local",
    "filter[national_destination_code]": areaCode,
    "filter[features][]": "voice",
    "filter[best_effort]": "true",
    "filter[limit]": String(limit),
  });
  try {
    const rows = await telnyx<RawAvailable[]>("GET", `/available_phone_numbers?${params}`);
    return rows.map((row) => {
      const region = (type: string) => row.region_information?.find((r) => r.region_type === type)?.region_name ?? null;
      return {
        phoneNumber: row.phone_number,
        locality: region("location") ?? region("rate_center"),
        region: region("state"),
        nearby: row.best_effort === true,
      };
    });
  } catch (err) {
    if (err instanceof TelnyxError && err.codes.includes(NO_RESULTS)) return [];
    throw err;
  }
}

interface RawOrder {
  id: string;
  status: "pending" | "success" | "failure";
}

/**
 * Buy one number straight onto its home and wait for Telnyx to finish the
 * order, which is usually a few seconds. Returns the number's own id, the
 * one later calls (release) need. Throws OrderUnclear when Telnyx may have
 * sold it: only a refusal (4xx) or a failed order says it did not.
 */
export async function buyNumber(phoneNumber: string, reference: string, home: string = sipConnectionId()): Promise<string> {
  try {
    let order = await telnyx<RawOrder>("POST", "/number_orders", {
      phone_numbers: [{ phone_number: phoneNumber }],
      connection_id: home,
      customer_reference: reference,
    }).catch((err) => {
      if (err instanceof TelnyxError && err.status < 500 && err.status !== 408) throw new OrderRefused(err.message);
      throw err;
    });
    for (let i = 0; order.status === "pending" && i < 20; i++) {
      await new Promise((r) => setTimeout(r, 1500));
      order = await telnyx<RawOrder>("GET", `/number_orders/${order.id}`);
    }
    if (order.status === "failure") throw new OrderRefused(`Telnyx could not complete the order for ${phoneNumber} (failure)`);
    if (order.status !== "success") throw new Error(`Telnyx has not finished the order for ${phoneNumber} (${order.status})`);
    // The finished order is the proof that it is ours. Telnyx does not say
    // whether a number takes over its order's reference, so none is asked for.
    const found = (await numbersHeld(phoneNumber))[0];
    if (!found) throw new Error(`Telnyx finished the order but ${phoneNumber} is not on the account`);
    return found.id;
  } catch (err) {
    if (err instanceof OrderRefused) throw err;
    throw new OrderUnclear(err instanceof Error ? err.message : String(err));
  }
}

/** Telnyx said no: nothing was bought. */
class OrderRefused extends Error {}

/**
 * A number of ours, by the number itself, bought with this reference: the
 * account holds the numbers of every deployment, and one that another
 * bought is not ours to keep or give back. One with no reference at all may
 * be ours with the reference still to come: "unmarked".
 */
export async function findNumber(phoneNumber: string, reference: string): Promise<{ id: string; ready: boolean } | "unmarked" | null> {
  const held = await numbersHeld(phoneNumber);
  const row = held.find((r) => r.customer_reference === reference);
  if (row) return { id: row.id, ready: row.status === "active" };
  return held.some((r) => !r.customer_reference) ? "unmarked" : null;
}

/** What the account holds under exactly this number, whoever bought it. */
async function numbersHeld(phoneNumber: string): Promise<{ id: string; phone_number: string; status: string; customer_reference?: string | null }[]> {
  const rows = await telnyx<{ id: string; phone_number: string; status: string; customer_reference?: string | null }[]>(
    "GET",
    `/phone_numbers?${new URLSearchParams({ "filter[phone_number]": phoneNumber })}`,
  );
  return rows.filter((row) => row.phone_number === phoneNumber);
}

/**
 * Where a number's calls in go. `rewritten`: Telnyx replaces the number
 * dialled with something else before it asks us or LiveKit, which then
 * cannot tell whose line rang (the number's Translated Number).
 */
export async function readHome(telnyxNumberId: string): Promise<{ home: string | null; rewritten: boolean }> {
  const voice = await telnyx<{ connection_id?: string | null; translated_number?: string | null }>("GET", `/phone_numbers/${telnyxNumberId}/voice`);
  return { home: voice.connection_id ? String(voice.connection_id) : null, rewritten: Boolean(voice.translated_number) };
}

export async function setHome(telnyxNumberId: string, home: string): Promise<void> {
  await telnyx("PATCH", `/phone_numbers/${telnyxNumberId}`, { connection_id: home });
  if ((await readHome(telnyxNumberId)).rewritten) await telnyx("PATCH", `/phone_numbers/${telnyxNumberId}/voice`, { translated_number: "" });
}

/** Why calls sent to this home would reach nobody, or null when it is on. */
export async function homeFault(route: CallRoute): Promise<string | null> {
  try {
    if (route === "livekit") {
      const connection = await telnyx<{ active?: boolean }>("GET", `/connections/${sipConnectionId()}`);
      return connection.active ? null : "Telnyx says the LiveKit connection is switched off";
    }
    const app = await telnyx<{ active?: boolean; webhook_event_url?: string | null }>("GET", `/call_control_applications/${openaiAppId()}`);
    if (!app.active) return "Telnyx says the OpenAI application is switched off";
    return app.webhook_event_url?.startsWith("https://") ? null : "the OpenAI application at Telnyx has no https address to ask about calls";
  } catch (err) {
    if (err instanceof TelnyxError && err.status === 404) return `Telnyx has no ${route === "openai" ? "Voice API application" : "connection"} with the id this deployment is set to`;
    throw err;
  }
}

/** Give the number back. Already gone counts as done. */
export async function releaseNumber(telnyxNumberId: string): Promise<void> {
  try {
    await telnyx("DELETE", `/phone_numbers/${telnyxNumberId}`);
  } catch (err) {
    if (err instanceof TelnyxError && err.status === 404) return;
    throw err;
  }
}
