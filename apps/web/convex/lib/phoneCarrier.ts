// Which carrier a mate's number comes from. New numbers are bought from
// PHONE_CARRIER (Telnyx unless set); a number keeps the carrier it was
// bought from, so giving it back and pricing its calls go there whatever
// new numbers use now. What carries the
// calls is a second, separate choice, PHONE_CALL_ROUTE: LiveKit, or OpenAI's
// own SIP.

import { OrderUnclear, type CallRoute } from "./matePhone";
import * as plivo from "./plivo";
import * as telnyx from "./telnyx";

export type PhoneCarrier = "telnyx" | "plivo";

export interface AvailableNumber {
  phoneNumber: string;
  locality: string | null;
  region: string | null;
  /** Not in the area code asked for: the carrier's best effort, nearby. */
  nearby: boolean;
}

/** The carrier new numbers are bought from. */
export function currentCarrier(): PhoneCarrier {
  const carrier = process.env.PHONE_CARRIER ?? "telnyx";
  if (carrier !== "telnyx" && carrier !== "plivo") throw new Error(`PHONE_CARRIER must be telnyx or plivo, not ${carrier}`);
  return carrier;
}

/**
 * What carries the calls of numbers bought from now on: PHONE_CALL_ROUTE,
 * LiveKit unless it says "openai". A number keeps the route it was bought
 * on until it is moved (mates/phoneActions.ts moveNumber).
 */
export function currentRoute(): CallRoute {
  const route = process.env.PHONE_CALL_ROUTE ?? "livekit";
  if (route !== "livekit" && route !== "openai") throw new Error(`PHONE_CALL_ROUTE must be livekit or openai, not ${route}`);
  return route;
}

/** Where a carrier keeps the numbers of a route: the id a number is bought onto or moved to. */
export function homeOf(carrier: PhoneCarrier, route: CallRoute): string {
  if (carrier === "plivo") return route === "openai" ? plivo.openaiAppId() : plivo.inboundTrunkId();
  return route === "openai" ? telnyx.openaiAppId() : telnyx.sipConnectionId();
}

/** Whether the current carrier has what buying a number needs. */
export function carrierConfigured(): boolean {
  try {
    const carrier = currentCarrier();
    homeOf(carrier, currentRoute());
    return carrier === "plivo" ? Boolean(process.env.PLIVO_AUTH_ID && process.env.PLIVO_AUTH_TOKEN) : Boolean(process.env.TELNYX_API_KEY);
  } catch {
    return false;
  }
}

/** Fails early, before anything is reserved or charged, when the carrier is not set up. */
export function assertCarrierConfigured(): void {
  homeOf(currentCarrier(), currentRoute());
}

export async function searchNumbers(areaCode: string, limit?: number): Promise<AvailableNumber[]> {
  return currentCarrier() === "plivo" ? await plivo.searchNumbers(areaCode, limit) : await telnyx.searchNumbers(areaCode, limit);
}

/**
 * Buy a number onto the home of its route; returns its id at the carrier.
 * On OpenAI's route the number is read back, and put right if it landed
 * elsewhere. Throws OrderUnclear when we may own a number that is not known
 * to work, any other error when nothing was bought.
 */
export async function buyNumber(phoneNumber: string, reference: string, carrier: PhoneCarrier, route: CallRoute): Promise<string> {
  const home = homeOf(carrier, route);
  const id = carrier === "plivo" ? await plivo.buyNumber(phoneNumber, home) : await telnyx.buyNumber(phoneNumber, reference, home);
  if (route === "openai") {
    try {
      await putOnRoute(carrier, id, route);
    } catch (err) {
      throw new OrderUnclear(err instanceof Error ? err.message : String(err));
    }
  }
  return id;
}

/** A number we hold, by the number itself and what it was bought for; `ready` once the carrier has switched it on, "unmarked" when nothing says what it was bought for. */
export async function findNumber(carrier: PhoneCarrier, phoneNumber: string, reference: string): Promise<{ id: string; ready: boolean } | "unmarked" | null> {
  return carrier === "plivo" ? await plivo.findNumber(phoneNumber) : await telnyx.findNumber(phoneNumber, reference);
}

export interface Placement {
  /** Whose home the number is on; "other" is neither of this deployment's. */
  on: CallRoute | "other";
  home: string | null;
  /** The number dialled is replaced before anyone is told of the call. */
  rewritten: boolean;
}

/** Where the carrier says a number's calls in go. */
export async function placementOf(carrier: PhoneCarrier, carrierNumberId: string): Promise<Placement> {
  const { home, rewritten } = carrier === "plivo" ? await plivo.readHome(carrierNumberId) : await telnyx.readHome(carrierNumberId);
  const is = (route: CallRoute) => {
    try {
      return home !== null && home === homeOf(carrier, route);
    } catch {
      return false; // This deployment has no home for that route.
    }
  };
  return { on: is("openai") ? "openai" : is("livekit") ? "livekit" : "other", home, rewritten };
}

/** Reads after a change before it counts as not made: a carrier may take a moment to show it. */
const READ_BACKS = 5;

/** Put a number on a route's home unless it is there, and read back that it is. Throws when the carrier does not show it. */
export async function putOnRoute(carrier: PhoneCarrier, carrierNumberId: string, route: CallRoute): Promise<void> {
  const there = (placement: Placement) => placement.on === route && !placement.rewritten;
  if (there(await placementOf(carrier, carrierNumberId))) return;
  const home = homeOf(carrier, route);
  if (carrier === "plivo") await plivo.setHome(carrierNumberId, home);
  else await telnyx.setHome(carrierNumberId, home);
  let now: Placement | undefined;
  for (let i = 0; i < READ_BACKS; i++) {
    if (i) await new Promise((r) => setTimeout(r, 1500));
    now = await placementOf(carrier, carrierNumberId);
    if (there(now)) return;
  }
  throw new Error(`${carrier} was asked to move the number to ${home} and says it is on ${now?.home ?? "nothing"}${now?.rewritten ? ", with the number dialled rewritten" : ""}`);
}

/** Why a route's home would answer nobody, or null when it is on. */
export async function homeFault(carrier: PhoneCarrier, route: CallRoute): Promise<string | null> {
  return carrier === "plivo" ? await plivo.homeFault(route) : await telnyx.homeFault(route);
}

/** Give a number back to the carrier it came from. */
export async function releaseNumber(carrier: PhoneCarrier, carrierNumberId: string): Promise<void> {
  if (carrier === "plivo") await plivo.releaseNumber(carrierNumberId);
  else await telnyx.releaseNumber(carrierNumberId);
}
