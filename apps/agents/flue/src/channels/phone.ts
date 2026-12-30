import { defineTool } from "@flue/runtime";
import { RoomAgentDispatch, RoomServiceClient } from "livekit-server-sdk";
import { anyApi } from "convex/server";
import { randomBytes, randomUUID } from "node:crypto";
import * as v from "valibot";
import { convexClient, glueSecret } from "../glue";
import { PHONE_AGENT_NAME, PHONE_ROOM_PREFIX, type DirectCall, type DirectCallAnswer, type OutboundJob, type PhoneCallReport } from "../phone-protocol";

// The mate's way to ring someone from its own number.
// Trusted code binds the caller ID and checks with Convex that the line is
// live and the owner can pay; the model chooses only whom to call and what
// to say. The call itself is the phone agent's (apps/agents/phone),
// dispatched into a fresh room; when it ends, a `phone.call` signal brings
// the transcript back here, so this tool never waits on the line.
//
// The room is created with the phone agent as its only agent. A room made
// any other way (a bare dispatch auto-creates one) also gets every agent
// the project dispatches automatically: two voices on one call.
//
// A number whose carrier connection goes to OpenAI (`route`) has no LiveKit
// in its calls: the phone's OpenAI route is asked for the call instead.

type Prepared =
  | { ok: true; from: string; to: string; isOwner: boolean; route?: "livekit" | "openai" }
  | { ok: false; reason: string };

/** How long an outbound room waits for the agent before LiveKit drops it, in seconds. */
const EMPTY_ROOM_TIMEOUT_S = 120;

function rooms(): RoomServiceClient {
  const url = process.env.LIVEKIT_URL;
  if (!url) throw new Error("LIVEKIT_URL is not configured");
  return new RoomServiceClient(url.replace(/^wss:/, "https:"), process.env.LIVEKIT_API_KEY, process.env.LIVEKIT_API_SECRET);
}

const RINGING = "Ringing now. The call runs on its own; its transcript arrives as a phone.call signal when it ends.";
const NOT_SENT = "The phone service could not be reached, so the call may not have been placed. Do not call again unless a phone.call signal says it failed or the owner asks.";

/**
 * Ask the phone's OpenAI route for a call. Asking again with the same key
 * is safe: a key rings once, whatever was lost on the way.
 */
export async function askForDirectCall(call: DirectCall, pause = 2_000): Promise<DirectCallAnswer> {
  const url = process.env.PHONE_OPENAI_SIP_URL?.replace(/\/+$/, "");
  if (!url) return { placed: false, reason: "Calls out are not set up on this number yet." };
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt) await new Promise((resolve) => setTimeout(resolve, pause));
    try {
      const response = await fetch(`${url}/calls`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${glueSecret()}` },
        body: JSON.stringify(call),
        signal: AbortSignal.timeout(15_000),
      });
      if (response.ok) return (await response.json()) as DirectCallAnswer;
      if (response.status < 500) return { placed: false, reason: `The phone service refused the call (${response.status}).` };
    } catch {
      // Not reached, or its answer was lost: the key makes asking again safe.
    }
  }
  return { placed: false, reason: NOT_SENT };
}

export interface CallAsk {
  to: string;
  reason: string;
  briefing: string;
  initiative: "owner" | "mine";
}
export type CallPlaced = { placed: true; to: string; from: string; room?: string; note: string } | { placed: false; reason: string };
type Step = <T extends string | boolean | Record<string, string | boolean>>(name: string, work: () => Promise<T>) => Promise<T>;

/**
 * Place a call from the mate's number: the phone_call tool's work, and that
 * of a call asked for by the mate on its owner's Mac (`/jobs/mate-phone-call`,
 * convex/mates/phoneFromMac.ts), which names the call itself (`ring`) so
 * that Convex knows its room.
 */
export async function placeCall(mateId: string, { to, reason, briefing, initiative }: CallAsk, step: Step, ring?: string): Promise<CallPlaced> {
  const prepared = (await step("prepare", async () =>
    (await convexClient().mutation(anyApi.mates.phone.prepareOutboundForAgent, { secret: glueSecret(), mateId, to, initiative })) as Prepared,
  )) as Prepared;
  if (!prepared.ok) return { placed: false, reason: prepared.reason };

  const job: OutboundJob = { direction: "outbound", from: prepared.from, to: prepared.to, reason, briefing };
  if (prepared.route === "openai") {
    // The key is a step of its own: replayed after a crash, the ask
    // below is for the same call and not a second one.
    const key = ring ?? (await step("key", async () => randomUUID() as string));
    const answer = (await step("ask", async () => ({ ...(await askForDirectCall({ ...job, key })) }))) as DirectCallAnswer;
    return answer.placed ? { placed: true, to: prepared.to, from: prepared.from, note: RINGING } : answer;
  }

  const room = await step("dispatch", async () => {
    const name = `${PHONE_ROOM_PREFIX}out-${ring ?? randomBytes(6).toString("hex")}`;
    await rooms().createRoom({
      name,
      emptyTimeout: EMPTY_ROOM_TIMEOUT_S,
      agents: [new RoomAgentDispatch({ agentName: PHONE_AGENT_NAME, metadata: JSON.stringify(job) })],
    });
    return name;
  });
  return { placed: true, to: prepared.to, from: prepared.from, room, note: RINGING };
}

export function phoneCall(mateId: string) {
  return defineTool({
    name: "phone_call",
    description:
      "Place a phone call from your own number. Give who to call, why, and what you want from the call; the call happens on its own and its transcript arrives afterwards as a phone.call signal.",
    durable: true,
    input: v.object({
      to: v.pipe(v.string(), v.minLength(10), v.description("The number to call, +1 and ten digits.")),
      reason: v.pipe(v.string(), v.minLength(1), v.description("Why you are calling, in one sentence, as you will say it.")),
      briefing: v.pipe(v.string(), v.minLength(1), v.description("What to say and find out, complete enough to run the call without you.")),
      initiative: v.pipe(
        v.picklist(["owner", "mine"]),
        v.description('"owner" when the owner asked for this call; "mine" when you decided to ring them yourself (only the owner, on their verified phone).'),
      ),
    }),
    async run({ data, step }) {
      const answer: Record<string, string | boolean> = { ...(await placeCall(mateId, data, (name, work) => step.do(name, work))) };
      return { output: answer };
    },
  });
}

/**
 * The line's recent calls, read from Convex: who, when, how long, what came
 * of it and any message left. The phone.call signal is the news; this is
 * the record, for "who called today" or a call the mate wants to look at
 * again.
 */
export function recentCalls(mateId: string) {
  return defineTool({
    name: "recent_calls",
    description:
      "List the recent calls on your phone line, newest first: direction, the other number, who they were (owner or guest), when, how long, the outcome, and any message left. Set transcripts to read what was said.",
    input: v.object({
      limit: v.optional(v.pipe(v.number(), v.minValue(1), v.maxValue(20), v.description("How many calls, newest first. Default 10."))),
      transcripts: v.optional(v.pipe(v.boolean(), v.description("Include each call's transcript. Default false."))),
    }),
    async run({ data: { limit, transcripts } }) {
      const calls = (await convexClient().query(anyApi.mates.phone.callsForAgent, {
        secret: glueSecret(),
        mateId,
        ...(limit ? { limit } : {}),
        ...(transcripts ? { transcripts } : {}),
      })) as unknown[];
      return { output: calls.length === 0 ? "No calls yet." : JSON.stringify(calls) };
    },
  });
}

/**
 * What the model router is shown for a phone.call report, in place of its
 * JSON: the work the report asks for, so the mate's own routing can tell a
 * message to work (read the calendar, answer the caller, decide whether to
 * ring the owner) from a missed call that needs a line at most.
 */
export function callReportTask(body: string): string {
  let report: Partial<PhoneCallReport> & { owner?: { away?: boolean } };
  try {
    report = JSON.parse(body) as typeof report;
  } catch {
    return "A phone call ended. Note it for the owner.";
  }
  const spoke = (report.transcript ?? []).some((line) => line.speaker === "caller");
  if (!spoke || report.outcome === "missed" || report.outcome === "refused" || report.outcome === "dropped" || report.outcome === "voicemail") {
    return "A phone call ended with nothing said or no message left. Reply to the owner in one line at most.";
  }
  const who = report.role === "owner" ? "the owner" : (report.message?.callerName ?? "a caller");
  const asked = report.message?.text ?? report.summary ?? "";
  const away = report.owner?.away ? " The owner is away, so decide whether to ring them on their phone with a briefing." : "";
  return (
    `A phone call with ${who} just ended${asked ? `; they want: ${asked}` : ""}. ` +
    "Work it as an errand: look up what answers them in the owner's calendar, email or notes, write the owner one message with that answer and how to reach the caller, and offer the next step." +
    away
  );
}
