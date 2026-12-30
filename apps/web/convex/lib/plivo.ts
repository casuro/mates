// The few Plivo calls a mate's phone number needs: find one, rent it onto
// its home, move it to another, give it back. A number's home is its
// `app_id`, and decides where calls in go: our Zentrunk inbound trunk, which
// sends them to LiveKit (PLIVO_INBOUND_TRUNK_ID, set up by
// apps/agents/phone/scripts/setup-mate-phone.ts), or the application that
// asks our OpenAI phone server about each one (PLIVO_OPENAI_APP_ID). Plivo
// names a number by its digits, so the number is also its id.

import { OrderUnclear, type CallRoute } from "./matePhone";
import type { AvailableNumber } from "./phoneCarrier";

class PlivoError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

function credentials(): { authId: string; authToken: string } {
  const authId = process.env.PLIVO_AUTH_ID;
  const authToken = process.env.PLIVO_AUTH_TOKEN;
  if (!authId || !authToken) throw new Error("PLIVO_AUTH_ID and PLIVO_AUTH_TOKEN must be set");
  return { authId, authToken };
}

export function inboundTrunkId(): string {
  const id = process.env.PLIVO_INBOUND_TRUNK_ID;
  if (!id) throw new Error("PLIVO_INBOUND_TRUNK_ID is not set");
  return id;
}

/** The application whose calls our OpenAI phone server answers. */
export function openaiAppId(): string {
  const id = process.env.PLIVO_OPENAI_APP_ID;
  if (!id) throw new Error("PLIVO_OPENAI_APP_ID is not set");
  return id;
}

async function plivo<T>(method: string, path: string, body?: unknown): Promise<T> {
  const { authId, authToken } = credentials();
  const res = await fetch(`https://api.plivo.com/v1/Account/${authId}${path}`, {
    method,
    headers: {
      Authorization: `Basic ${btoa(`${authId}:${authToken}`)}`,
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json: Record<string, unknown> = {};
  try {
    json = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    // Some errors come back as plain text; the status and text say enough.
  }
  if (!res.ok) {
    const detail = typeof json.error === "string" ? json.error : text || res.statusText;
    throw new PlivoError(res.status, `Plivo ${method} ${path.split("?")[0]}: ${res.status} ${detail}`);
  }
  return json as T;
}

/** Plivo's digits for an E.164 US number: no plus. */
const digitsOf = (e164: string) => e164.replace(/^\+/, "");

const titleCase = (s: string) => s.toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());

interface RawAvailable {
  number: string;
  city?: string | null;
  rate_center?: string | null;
  voice_enabled?: boolean;
  restriction?: string | null;
}

/**
 * US local voice numbers in an area code. Plivo has no nearby fallback, so
 * an area code without numbers comes back empty; numbers that need an
 * address or identity on file before they work are left out.
 */
export async function searchNumbers(areaCode: string, limit = 10): Promise<AvailableNumber[]> {
  const params = new URLSearchParams({
    country_iso: "US",
    type: "local",
    pattern: areaCode,
    services: "voice",
    limit: String(Math.min(limit, 20)),
  });
  const page = await plivo<{ objects?: RawAvailable[] }>("GET", `/PhoneNumber/?${params}`);
  return (page.objects ?? [])
    .filter((row) => row.voice_enabled !== false && !row.restriction && row.number.startsWith(`1${areaCode}`))
    .map((row) => ({
      phoneNumber: `+${row.number}`,
      locality: row.city ? titleCase(row.city) : row.rate_center ? titleCase(row.rate_center) : null,
      region: null,
      nearby: false,
    }));
}

/**
 * Rent one number straight onto its home. A US local number is fulfilled at
 * once; one that is not is given back rather than left waiting. Returns the
 * number's id at Plivo, its digits. Throws OrderUnclear when Plivo may have
 * rented it to us: only a refusal (4xx), or having given it back, says not.
 */
export async function buyNumber(phoneNumber: string, home: string = inboundTrunkId()): Promise<string> {
  const digits = digitsOf(phoneNumber);
  const order = await plivo<{ status?: string; numbers?: { number: string; status: string }[] }>(
    "POST",
    `/PhoneNumber/${digits}/`,
    { app_id: home },
  ).catch((err) => {
    if (err instanceof PlivoError && err.status < 500 && err.status !== 408) throw err;
    throw new OrderUnclear(err instanceof Error ? err.message : String(err));
  });
  if (order.status !== "fulfilled") {
    await releaseNumber(digits).catch((err) => {
      throw new OrderUnclear(`Plivo did not fulfil the order for ${phoneNumber}, and it could not be given back: ${err instanceof Error ? err.message : String(err)}`);
    });
    throw new Error(`Plivo could not complete the order for ${phoneNumber} (${order.status ?? "no status"})`);
  }
  return digits;
}

interface RawNumber {
  /** "/v1/Account/<auth id>/Application/<id>/", or the trunk's. */
  application?: string | null;
  active?: boolean;
}

/** A number of ours, by the number itself. */
export async function findNumber(phoneNumber: string): Promise<{ id: string; ready: boolean } | null> {
  const digits = digitsOf(phoneNumber);
  try {
    const row = await plivo<RawNumber>("GET", `/Number/${digits}/`);
    return { id: digits, ready: row.active !== false };
  } catch (err) {
    if (err instanceof PlivoError && err.status === 404) return null;
    throw err;
  }
}

/** Where a number's calls in go: the id at the end of the address Plivo gives. */
export async function readHome(plivoNumberId: string): Promise<{ home: string | null; rewritten: boolean }> {
  const row = await plivo<RawNumber>("GET", `/Number/${plivoNumberId}/`);
  return { home: row.application?.split("/").filter(Boolean).at(-1) ?? null, rewritten: false };
}

export async function setHome(plivoNumberId: string, home: string): Promise<void> {
  await plivo("POST", `/Number/${plivoNumberId}/`, { app_id: home });
}

/** Why calls sent to this home would reach nobody, or null when it is on. */
export async function homeFault(route: CallRoute): Promise<string | null> {
  try {
    if (route === "livekit") {
      type Trunk = { trunk_status?: string };
      const answer = await plivo<Trunk & { object?: Trunk }>("GET", `/Zentrunk/Trunk/${inboundTrunkId()}/`);
      return (answer.object ?? answer).trunk_status === "enabled" ? null : "Plivo does not say the LiveKit trunk is enabled";
    }
    const app = await plivo<{ enabled?: boolean; answer_url?: string | null }>("GET", `/Application/${openaiAppId()}/`);
    if (app.enabled === false) return "Plivo says the OpenAI application is switched off";
    return app.answer_url?.startsWith("https://") ? null : "the OpenAI application at Plivo has no https address to ask about calls";
  } catch (err) {
    if (err instanceof PlivoError && err.status === 404) return `Plivo has no ${route === "openai" ? "application" : "trunk"} with the id this deployment is set to`;
    throw err;
  }
}

/** Give the number back. Already gone counts as done. */
export async function releaseNumber(plivoNumberId: string): Promise<void> {
  try {
    await plivo("DELETE", `/Number/${plivoNumberId}/`);
  } catch (err) {
    if (err instanceof PlivoError && err.status === 404) return;
    throw err;
  }
}
