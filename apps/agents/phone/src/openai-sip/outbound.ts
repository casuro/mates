// A call the mate places through OpenAI, with no LiveKit in it. OpenAI dials
// the number through the carrier's trunk and rings a phone for every request
// it is sent, a repeated one included. So a call is written down in Convex
// first (claimOutboundForAgent), only the claim that wrote it dials, and
// dialling is never tried again: a call that may or may not have gone out is
// reported as that.
import type { ResolvedLine } from "../convex";
import type { DirectCall, DirectCallAnswer } from "../protocol";
import { LIVE_MODEL, LiveCall, ROOM_PREFIX, TIMES, type CallWorld } from "./call";
import { liveOutboundInstructions } from "./prompt";

const US_NUMBER = /^\+1\d{10}$/;

/** What Flue posted, or null when it is not a call. */
export function directCall(body: string): DirectCall | null {
  let call: Partial<DirectCall> | null;
  try {
    call = JSON.parse(body) as Partial<DirectCall> | null;
  } catch {
    return null;
  }
  const text = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";
  if (!call || call.direction !== "outbound" || !text(call.reason) || !text(call.briefing)) return null;
  if (!text(call.key) || !/^[\w-]{16,64}$/.test(call.key)) return null;
  if (!text(call.from) || !US_NUMBER.test(call.from) || !text(call.to) || !US_NUMBER.test(call.to)) return null;
  return call as DirectCall;
}

/** What Plivo would refuse in a trunk's login. It says which rule, never the value. */
export function plivoLoginFaults(username: string, password: string): string[] {
  const faults: string[] = [];
  if (!/^[A-Za-z0-9]{5,20}$/.test(username)) faults.push("PLIVO_OPENAI_SIP_USERNAME must be 5 to 20 letters and digits, nothing else");
  if (!/^[A-Za-z0-9~!@#$%^&*()_+]{5,20}$/.test(password) || !/[^A-Za-z0-9]/.test(password)) faults.push("PLIVO_OPENAI_SIP_PASSWORD must be 5 to 20 letters and digits with at least one of ~!@#$%^&*()_+");
  return faults;
}

/** What stops calls out on a carrier's trunk, as far as its settings show. Empty when nothing does. */
export function trunkFaults(carrier: ResolvedLine["carrier"], trunk: { url: string; username: string; password: string } | undefined): string[] {
  if (!trunk) return [carrier === "plivo" ? "PLIVO_OPENAI_SIP_URL, PLIVO_OPENAI_SIP_USERNAME and PLIVO_OPENAI_SIP_PASSWORD must all be set" : "TELNYX_OPENAI_SIP_USERNAME and TELNYX_OPENAI_SIP_PASSWORD must both be set"];
  if (carrier !== "plivo") return [];
  const address = /^sips:\d+\.zt\.plivo\.com(:5061)?$/.test(trunk.url) ? [] : ["PLIVO_OPENAI_SIP_URL must be sips:<trunk id>.zt.plivo.com:5061"];
  return [...address, ...plivoLoginFaults(trunk.username, trunk.password)];
}

/** The last checks before a call out, and its claim. `run` places it and sees it through; it is absent when there is nothing to place. */
export async function prepareCall(world: CallWorld, call: DirectCall, callsOut: (carrier: ResolvedLine["carrier"]) => boolean, times = TIMES): Promise<{ answer: DirectCallAnswer; run?: (stop: AbortSignal) => Promise<void> }> {
  const line = await world.resolveLine(call.from, call.to);
  if (!line || line.route !== "openai") return { answer: { placed: false, reason: "This number does not call out through OpenAI." } };
  if (!callsOut(line.carrier)) return { answer: { placed: false, reason: "Calls out are not set up on this number yet." } };
  if (line.refusal) return { answer: { placed: false, reason: line.refusal } };
  const room = `${ROOM_PREFIX}out-${call.key}`;
  const claim = await world.claimCall({ numberId: line.numberId, to: call.to, role: line.role, livekitRoom: room });
  if (!claim.claimed) {
    world.log("call out not placed", { why: claim.why });
    // The same call again (Flue asking twice) is on its way, or over.
    if (claim.why === "same_call") return { answer: { placed: true } };
    return { answer: { placed: false, reason: "This number is already being called, or the last call to it may still be ringing. Wait for its phone.call report before calling again." } };
  }
  return { answer: { placed: true }, run: (stop) => placeCall(world, line, call, room, stop, times) };
}

async function placeCall(world: CallWorld, line: ResolvedLine, call: DirectCall, room: string, stop: AbortSignal, times: typeof TIMES): Promise<void> {
  if (stop.aborted) return void (await neverConnected(world, line, room, "failed", "The call was not placed: the phone service was stopping."));
  const made = await world.dial(
    line.carrier,
    {
      model: LIVE_MODEL,
      instructions: liveOutboundInstructions(line, call.reason, call.briefing),
      audio: { output: { voice: line.voice } },
      delegation: { type: "client" },
    },
    call.from,
    call.to,
  );
  if (made.sessionId) {
    world.log("call placed", { sessionId: made.sessionId });
    const job = { direction: call.direction, from: call.from, to: call.to, reason: call.reason, briefing: call.briefing };
    await new LiveCall(world, line, { sessionId: made.sessionId, room, otherParty: call.to, job }, times).run(stop);
    return;
  }
  world.log("OpenAI did not make the call", { http: made.status, code: made.code });
  // A refused request rang nobody. Anything else may have.
  if (made.status >= 400 && made.status < 500 && made.status !== 408) await neverConnected(world, line, room, "failed", "The call could not be placed.");
  else await neverConnected(world, line, room, "unclear", "It is not known whether this call went out: it may have rung. Do not call again unless the owner asks.");
}

/** Close and report a call that has no session to follow. */
async function neverConnected(world: CallWorld, line: ResolvedLine, room: string, outcome: string, summary: string): Promise<void> {
  const closed = await world.finishCall({ livekitRoom: room, seconds: 0, outcome, role: line.role, summary, transcript: [], usage: { live: { model: LIVE_MODEL, seconds: 0 } } });
  if (await world.deliverReport(closed.mateId, closed.report)) await world.markReported(room);
}
