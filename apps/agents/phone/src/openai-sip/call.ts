// One phone call on OpenAI's GPT-Live with no LiveKit in it: the audio runs
// between the carrier and OpenAI over SIP, and this follows the session on
// its server-side ("sideband") connection. Calls in are taken here; calls
// out are placed by ./outbound.ts. A test route;
// every other call runs in ../agent.ts.
import type { CallUsage, Claim, PinResult, ResolvedLine, TranscriptLine, VerifyResult } from "../convex";
import type { AskOutcome } from "../mate-link";
import type { CallerMessage, CallReportSignal, OutboundJob, PhoneRequest } from "../protocol";
import { redactDigits } from "../redact";
import { hasWords, saysGoodbye } from "../turns";
import { VerificationKeypad } from "../verification-keypad";
import { ANSWERED, liveInstructions, opening, privateNotes } from "./prompt";
import type { IncomingCall } from "./webhook";
import { PRODUCT_NAME } from "../instance";

export const LIVE_MODEL = "gpt-live-1.2";
/** Where Convex keeps the call, in the place of a LiveKit room (convex/mates/phone.ts OPENAI_SIP_ROOM_PREFIX). */
export const ROOM_PREFIX = "openai-sip:";

/** The little of a WebSocket used here. */
export interface Sideband {
  on(event: "open" | "close" | "error", listener: () => void): void;
  on(event: "message", listener: (data: unknown) => void): void;
  send(text: string): void;
  close(): void;
}

/** Everything a call reaches outside itself, so a test can stand in for it. */
export interface CallWorld {
  resolveLine(dialled: string, caller: string): Promise<ResolvedLine | null>;
  checkPin(numberId: string, pin: string): Promise<PinResult>;
  /** The code the owner keys to prove their phone; a match makes `caller` the owner's number. */
  verifyOwner(numberId: string, caller: string, code: string): Promise<VerifyResult>;
  startCall(input: { numberId: string; direction: "inbound"; otherParty: string; role: "owner" | "guest"; livekitRoom: string }): Promise<unknown>;
  /** Write a call out down before it is placed; only the claim that wrote it may dial. */
  claimCall(input: { numberId: string; to: string; role: "owner" | "guest"; livekitRoom: string }): Promise<Claim>;
  finishCall(input: { livekitRoom: string; seconds: number; outcome: string; role: "owner" | "guest"; summary?: string; message?: CallerMessage; transcript: TranscriptLine[]; usage: CallUsage }): Promise<{ mateId: string; report: CallReportSignal | null }>;
  deliverReport(mateId: string, report: CallReportSignal | null): Promise<boolean>;
  markReported(livekitRoom: string): Promise<void>;
  mateLine(mateId: string): {
    ask(request: PhoneRequest, key: string, signal: AbortSignal): Promise<AskOutcome>;
    progress(key: string): string | null;
    recent(): Promise<string>;
  };
  /** POST /v1/live/sessions/{id}/{action}; the HTTP status and OpenAI's error code. */
  control(sessionId: string, action: "accept" | "reject" | "hangup", body?: unknown): Promise<{ status: number; code: string }>;
  /**
   * POST /v1/live/sessions: dial `to` through the carrier, showing `from`.
   * Every request rings a phone, so this is called once per claimed call
   * and never again. `status` 0 is no answer from OpenAI at all.
   */
  dial(carrier: ResolvedLine["carrier"], session: Record<string, unknown>, from: string, to: string): Promise<{ status: number; code: string; sessionId: string | null }>;
  attach(sessionId: string): Sideband;
  log(message: string, fields?: Record<string, unknown>): void;
}

/** In milliseconds; the tests shorten them. */
export const TIMES = {
  tick: 500,
  /** How long Convex has to say whose line was rung, while the caller hears ringing. */
  resolve: 10_000,
  /** The longest call, as on the LiveKit route. */
  longest: 15 * 60_000,
  /** A caller who never gets past the PIN is not paid for longer than this. */
  forPin: 90_000,
  /** Nobody has spoken and no work is in hand. */
  quiet: 3 * 60_000,
  /** Silence after the goodbyes before the line is closed, so the last word is heard. */
  afterGoodbye: 3_500,
  /** The same on a call out, once the mate alone has said goodbye: a voicemail never says it back. */
  afterOwnGoodbye: 6_000,
  /** How long a call out rings before it is given up, as on the LiveKit route. */
  ring: 40_000,
  /** The longest a closing line may take to be said. */
  closingLine: 12_000,
  /** How long a caller's words may trail the signal that they need the mate. */
  wordsLate: 2_000,
  wordsSettle: 350,
  /** How often it is looked whether those words are in. */
  wordsCheck: 50,
  /** How long the session gets to say its final seconds after the hang-up. */
  closing: 10_000,
  reattach: 500,
};
/** Connections to one session, the first included, before the call is ended. */
const ATTACH_MAX = 5;
const HANGUP_TRIES = 3;
/** Calls in at one time on one line from strangers, and as many again as the owner: nobody can hold every line of the server by ringing one number. */
export const CALLS_PER_LINE = 2;
/** A context append takes 500 tokens. */
const APPEND_CHARS = 1_500;
/** The most of a caller's words kept as their message; the transcript has them all. */
const MESSAGE_CHARS = 1_000;

/** What the caller is told when their code did not verify the phone, as on the LiveKit route. */
const CODE_REFUSED: Record<Extract<VerifyResult, { ok: false }>["reason"], string> = {
  withheld: "Please call back with caller ID on to verify your phone.",
  too_many_failures: `That was the last try for this code. Please request a new one in ${PRODUCT_NAME}, or leave me a message.`,
  no_verification: `That code has expired. Please request a new one in ${PRODUCT_NAME}.`,
  wrong_code: "That code didn't match. Press star to clear and enter the six digits again.",
};

const MATE_GOODBYE = /\b(good ?bye|bye|good ?night)\b/i;
/** The goodbye that ends what was said, not one said in passing ("I'll tell her goodbye from you, and..."). */
const LEAVES = /\b(good ?bye|bye|good ?night)\b\W*(\w+\W*){0,2}$/i;
/** A phone that asks who is calling before it rings through: a person may still pick up. */
const SCREENING = /\b(reason for calling|why you('re| are) calling|who('s| is) calling)\b/i;
/** A recording, by what it says. Only a label and a quicker hang-up hang on it. */
const VOICEMAIL = /\b(voice ?mail|mailbox|(after|at) the (tone|beep)|record your message|leave (me |us )?a(n)? ?(brief |short |detailed )?message)\b/i;
const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max)}…` : text);
/** A reply as it can be said: its first sentences, without the marks of Markdown. */
const spokenPart = (reply: string) => clip(reply.replace(/```[\s\S]*?```/g, " ").replace(/[*_`#]/g, "").replace(/\s+/g, " ").trim().split(/(?<=[.!?])\s/).slice(0, 3).join(" "), 600);

/** Whether to take a call, and the SIP status that turns it away if not. */
export function decide(number: string, call: IncomingCall, line: ResolvedLine | null): { accept: true } | { accept: false; status: number; why: string } {
  if (!line || line.phoneNumber !== number) return { accept: false, status: 404, why: "no mate answers this number" };
  if (line.refusal) return { accept: false, status: 480, why: "the mate cannot take calls" };
  // Anybody else may leave a message, or prove with a code that this phone is the owner's.
  if (line.role !== "owner") return { accept: true };
  // With no PIN the owner is known by their number, as on LiveKit, which
  // takes calls from the carrier only. A ticket says as much here: the
  // carrier told us this number and this caller. Without one the call may be
  // from anybody who knows our project ID, with any caller ID they like.
  if (!line.hasPin && !call.proved) return { accept: false, status: 603, why: "the line has no PIN, and nothing proves who is calling" };
  return { accept: true };
}

/**
 * Which number was rung, or null when nothing says so: then the call is
 * turned away, never given to a mate that may not be the one rung. A ticket
 * from our own door settles it, for any number. Without one, only the numbers
 * listed for the test are answered: by the number in To or, where the
 * carrier wrote our project ID over it, by the carrier, while it has a single
 * number in the list.
 */
export function rungNumber(call: Pick<IncomingCall, "dialled" | "carrier" | "proved">, listed: { number: string; carrier: ResolvedLine["carrier"] | null }[]): { number: string; by: "ticket" | "to" | "carrier" } | null {
  if (call.proved !== undefined) return call.proved === null ? null : { number: call.proved, by: "ticket" };
  if (call.dialled) return listed.some((n) => n.number === call.dialled) ? { number: call.dialled, by: "to" } : null;
  const carried = listed.filter((n) => call.carrier && n.carrier === call.carrier);
  return carried.length === 1 ? { number: carried[0]!.number, by: "carrier" } : null;
}

interface LiveEvent {
  type?: string;
  event_id?: string;
  delta?: string;
  start_ms?: number;
  end_ms?: number;
  event?: string;
  delegation?: { id?: string };
  usage?: { seconds?: number };
  reason?: string;
  error?: { code?: string; message?: string };
}

interface Said {
  who: "caller" | "mate";
  text: string;
  end: number;
  /** When its last words arrived. */
  at: number;
  startedMs: number;
  /** Handed to the mate, or, on a call in, said before the PIN: never handed over again. */
  sealed?: boolean;
}

/** The work's result, or an error once it has taken so long. */
async function within<T>(ms: number, work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error(`no answer in ${ms} ms`)), ms)));
  return await Promise.race([work, late]).finally(() => clearTimeout(timer));
}

/**
 * Decide on one incoming call and, when taken, see it through to its report.
 * Resolves when it is over. `onLines` counts the calls in progress by line
 * and role, for every call that shares it.
 */
export async function handleCall(world: CallWorld, numbers: string[], call: IncomingCall, stop: AbortSignal, times = TIMES, onLines = new Map<string, number>()): Promise<"rejected" | "lost" | "ended"> {
  const turnAway = async (status: number, why: string, error?: unknown) => {
    const told = await world.control(call.sessionId, "reject", { status_code: status });
    world.log("call turned away", { why, sip: status, http: told.status, code: told.code, ...(error ? { error: String(error) } : {}) });
    return "rejected" as const;
  };
  const asked = call.proved === undefined ? numbers : call.proved === null ? [] : [call.proved];
  let lines: { number: string; line: ResolvedLine | null }[];
  try {
    lines = await within(times.resolve, Promise.all(asked.map(async (number) => ({ number, line: await world.resolveLine(number, call.caller) }))));
  } catch (error) {
    // Left alone, the call would ring on with nobody to take it.
    return await turnAway(480, "Convex could not say whose line it is", error);
  }
  const rung = rungNumber(call, lines.map(({ number, line }) => ({ number, carrier: line?.carrier ?? null })));
  world.log("a call came in", { by: rung?.by ?? "nothing", carrier: call.carrier, to: call.to, headers: call.headers });
  const line = lines.find((l) => l.number === rung?.number)?.line ?? null;
  const decision = rung ? decide(rung.number, call, line) : { accept: false as const, status: 404, why: call.proved === null ? "its ticket is not ours, or is spent" : "nothing says which number was rung" };
  if (!decision.accept) return await turnAway(decision.status, decision.why);
  if (!line) return await turnAway(404, "");
  const place = `${line.numberId}:${line.role}`;
  const others = onLines.get(place) ?? 0;
  if (others >= CALLS_PER_LINE) return await turnAway(486, line.role === "owner" ? "the owner is on this line already" : "strangers fill this line");
  onLines.set(place, others + 1);
  try {
    return await takeCall(world, line, call, stop, times);
  } finally {
    const left = onLines.get(place)! - 1;
    if (left) onLines.set(place, left);
    else onLines.delete(place);
  }
}

async function takeCall(world: CallWorld, line: ResolvedLine, call: IncomingCall, stop: AbortSignal, times: typeof TIMES): Promise<"lost" | "ended"> {
  const accepted = await world.control(call.sessionId, "accept", {
    session: {
      type: "live",
      model: LIVE_MODEL,
      instructions: liveInstructions(line),
      audio: { output: { voice: line.voice } },
      delegation: { type: "client" },
      input: [{ type: "message", role: "developer", content: [{ type: "input_text", text: opening(line) }] }],
    },
  });
  if (accepted.status !== 200) {
    // decision_already_made: another delivery of the same call took it, and
    // it is that one's to run. Anything else unclear (a timeout) may have
    // been accepted all the same, and nobody would be there to end it.
    world.log("call not accepted", { http: accepted.status, code: accepted.code });
    if (accepted.status === 0 || accepted.status >= 500) await world.control(call.sessionId, "hangup");
    return "lost";
  }
  world.log("call accepted", { sessionId: call.sessionId, line: line.phoneNumber.slice(-4), as: line.role === "owner" ? "owner" : line.verifying ? "verifying" : "guest" });
  return await new LiveCall(world, line, { sessionId: call.sessionId, room: `${ROOM_PREFIX}${call.sessionId}`, otherParty: call.caller }, times).run(stop);
}

/** The session a call runs on, and for a call out, what it is for. */
export interface CallLeg {
  sessionId: string;
  /** Where Convex keeps the call. */
  room: string;
  otherParty: string;
  /** Present on a call out, which is already recorded and has not been answered yet. */
  job?: OutboundJob;
}

/** Why a call out never connected, from what OpenAI passed on of the carrier's answer. */
export function notConnected(message: string, rang: boolean): { outcome: string; summary: string } {
  if (/\b(486|600)\b|\bbusy\b/i.test(message)) return { outcome: "busy", summary: "The line was busy." };
  if (rang || /\b(408|480|487|603)\b|no.?answer|declin/i.test(message)) return { outcome: "missed", summary: "Nobody answered." };
  return { outcome: "failed", summary: "The call could not be connected." };
}

export class LiveCall {
  private readonly mate: ReturnType<CallWorld["mateLine"]>;
  private readonly over = new AbortController();
  private readonly startedAt = Date.now();
  /** When somebody picked up: at once on a call in, and 0 until then on a call out. */
  private answeredAt: number;
  private rang = false;
  private unconnected: { outcome: string; summary: string } | null = null;
  private voicemail = false;
  private readonly seen = new Set<string>();
  private readonly said: Said[] = [];
  private readonly keypad = new VerificationKeypad(4);
  private readonly codes = new VerificationKeypad();
  /** A code may still make this caller the owner. */
  private codeOpen: boolean;
  /** The code matched on this call. */
  private verified = false;
  /** What a caller who is not the owner left. */
  private message: CallerMessage | null = null;
  private readonly asking = new Map<string, string>();
  private checks: Promise<void> = Promise.resolve();
  private socket: Sideband | null = null;
  private open = false;
  /** What the voice is to be told once the connection is up: an answer that comes during a reconnect is not lost. */
  private readonly outbox: string[] = [];
  private attached = 0;
  private pinOk = false;
  private locked = false;
  private keyed = false;
  private seconds = 0;
  private counted = false;
  private heardAt = Date.now();
  /** The call is being ended once its last line is out, since then. */
  private leavingAt = 0;
  private hangingUp = false;
  private events = 0;
  private done!: () => void;

  constructor(
    private readonly world: CallWorld,
    private readonly line: ResolvedLine,
    private readonly call: CallLeg,
    private readonly times: typeof TIMES,
  ) {
    this.mate = world.mateLine(line.mateId);
    this.answeredAt = call.job ? 0 : this.startedAt;
    // The owner's verified phone, rung by us or let in by decide(): with no
    // PIN set there is nothing more to ask, as on the LiveKit route.
    this.pinOk = line.role === "owner" && !line.hasPin;
    this.codeOpen = !call.job && line.role !== "owner" && line.verifying;
  }

  /** Somebody other than the owner is on the line: nothing they say is asked of the mate. */
  private get stranger(): boolean {
    return this.line.role !== "owner" && !this.verified;
  }

  async run(stop: AbortSignal): Promise<"ended"> {
    const ended = new Promise<void>((resolve) => (this.done = resolve));
    const onStop = () => void this.hangUp("the server is stopping");
    this.attach();
    const ticker = setInterval(() => this.tick(), this.times.tick);
    stop.addEventListener("abort", onStop);
    if (stop.aborted) onStop();
    // With no PIN to wait for, the owner's notes and chat go over at once.
    if (!this.call.job && this.pinOk) void this.mate.recent().then((recent) => privateNotes(this.line, recent).forEach((note) => this.append("thinking", note)));
    let recorded = true;
    try {
      // A guest until the PIN, on a line that has one: what an unproven caller says is not the
      // owner's word. A call out was recorded before it was placed.
      if (!this.call.job) await this.world.startCall({ numberId: this.line.numberId, direction: "inbound", otherParty: this.call.otherParty, role: this.pinOk ? "owner" : "guest", livekitRoom: this.call.room });
    } catch (error) {
      recorded = false;
      this.world.log("the call could not be recorded, so it is ended", { error: String(error) });
      void this.hangUp("not recorded");
    }
    await ended;
    clearInterval(ticker);
    stop.removeEventListener("abort", onStop);
    this.over.abort();
    this.socket?.close();
    if (recorded) await this.report();
    return "ended";
  }

  // --- The connection ---

  private attach(): void {
    this.attached += 1;
    const socket = this.world.attach(this.call.sessionId);
    this.socket = socket;
    this.open = false;
    socket.on("open", () => {
      if (this.socket !== socket) return;
      this.open = true;
      for (const text of this.outbox.splice(0)) this.send(text);
    });
    let gone = false;
    const dropped = () => {
      if (gone) return;
      gone = true;
      if (this.socket !== socket || this.over.signal.aborted) return;
      this.socket = null;
      this.open = false;
      // A caller's hang-up can look like this too; the next try then fails.
      // OpenAI replays the last three seconds to a new connection.
      if (this.hangingUp) return;
      if (this.attached >= ATTACH_MAX) return void this.hangUp("the connection to the session was lost");
      setTimeout(() => !this.hangingUp && !this.over.signal.aborted && this.attach(), this.times.reattach * this.attached);
    };
    socket.on("message", (data) => {
      let event: LiveEvent | null;
      try {
        event = JSON.parse(String(data));
      } catch {
        return;
      }
      if (event) this.hear(event);
    });
    socket.on("close", dropped);
    socket.on("error", dropped);
  }

  private append(kind: "instructions" | "thinking" | "commentary", content: string, delegation: string | null = null): void {
    this.send(JSON.stringify({ type: `session.${kind}.append`, event_id: `casuro_${++this.events}`, delegation_id: delegation, content: clip(content, APPEND_CHARS) }));
  }

  private send(text: string): void {
    if (!this.socket || !this.open) return void this.outbox.push(text);
    try {
      this.socket.send(text);
    } catch (error) {
      this.world.log("the voice was not told", { error: String(error) });
    }
  }

  private hear(event: LiveEvent): void {
    if (event.event_id) {
      if (this.seen.has(event.event_id)) return;
      this.seen.add(event.event_id);
    }
    const told = event.usage?.seconds;
    if (typeof told === "number" && Number.isFinite(told)) {
      this.seconds = Math.max(this.seconds, told);
      this.counted = true;
    }
    if (event.type === "session.input_transcript.delta") this.heard("caller", event);
    else if (event.type === "session.output_transcript.delta") this.heard("mate", event);
    else if (event.type === "transport.dtmf.received" && event.event) this.key(event.event);
    else if (event.type === "session.delegation.created" && event.delegation?.id) void this.handOver(event.delegation.id);
    else if (event.type === "transport.ringing") this.rang = true;
    else if (event.type === "transport.answered") void this.answered();
    else if (event.type === "transport.failed") {
      this.world.log("the call did not connect", { code: event.error?.code, message: event.error?.message, rang: this.rang });
      this.unconnected ??= notConnected(`${event.error?.code ?? ""} ${event.error?.message ?? ""}`, this.rang);
      void this.hangUp("not connected");
    } else if (event.type === "session.closed") {
      this.world.log("session closed", { reason: event.reason, seconds: this.seconds });
      this.done();
    } else if (event.type === "error") this.world.log("OpenAI reported an error", { code: event.error?.code, message: event.error?.message });
  }

  /** Somebody, or a recording, picked up a call out. */
  private async answered(): Promise<void> {
    if (this.answeredAt || this.hangingUp) return;
    this.answeredAt = this.heardAt = Date.now();
    this.world.log("call answered", { ringing: Math.round((this.answeredAt - this.startedAt) / 1000) });
    // An announcement played while it rang is not something they said.
    this.said.length = 0;
    this.append("instructions", ANSWERED);
    if (!this.pinOk) return;
    for (const note of privateNotes(this.line, await this.mate.recent())) this.append("thinking", note);
  }

  private heard(who: Said["who"], event: LiveEvent): void {
    this.heardAt = Date.now();
    const from = event.start_ms ?? 0;
    const end = event.end_ms ?? from;
    let last = this.said.findLast((line) => line.who === who);
    const gap = last ? from - last.end : Infinity;
    // The other one spoke in between, or a real pause: a new line.
    if (!last || last.sealed || gap > 2_500 || (this.said.at(-1) !== last && gap > 700)) {
      last = { who, text: "", end, at: 0, startedMs: from };
      this.said.push(last);
    }
    last.text += event.delta ?? "";
    last.end = end;
    last.at = this.heardAt;
    // A recording talks first: later on, the same words are a person's.
    if (this.call.job && who === "caller" && this.said.filter((line) => line.who === "caller").length <= 2 && VOICEMAIL.test(last.text) && !SCREENING.test(last.text)) this.voicemail = true;
  }

  // --- The PIN, and the code that proves a phone ---

  private key(digit: string): void {
    this.keyed = true;
    this.heardAt = Date.now();
    if (!this.answeredAt) return;
    if (this.codeOpen) {
      // Also while one is being checked: star and a fresh code can follow a wrong one at once.
      const code = this.codes.add(digit);
      if (code) this.checks = this.checks.then(() => this.verify(code)).catch((error) => this.world.log("the code could not be checked", { error: String(error) }));
      return;
    }
    if (this.pinOk || this.locked || this.stranger) return;
    const pin = this.keypad.add(digit);
    if (pin) this.checks = this.checks.then(() => this.check(pin)).catch((error) => this.world.log("the PIN could not be checked", { error: String(error) }));
  }

  private async verify(code: string): Promise<void> {
    if (!this.codeOpen) return;
    const result = await this.world.verifyOwner(this.line.numberId, this.call.otherParty, code);
    this.world.log("phone verification", { result: result.ok ? "verified" : result.reason });
    // After anything but a wrong code, every further one would get the same answer.
    if (result.ok || result.reason !== "wrong_code") this.codeOpen = false;
    if (!result.ok) return this.append("instructions", `Tell the caller: ${CODE_REFUSED[result.reason]}`);
    this.verified = true;
    // What was said before the code is not the owner's request.
    for (const line of this.said) line.sealed = true;
    if (this.line.hasPin) return this.append("instructions", "The code matched: the phone is verified, and the caller is the owner. Tell them so briefly. Before anything can be done or shared, ask them to enter their four-digit PIN on the keypad. Do not ask for the code again.");
    this.pinOk = true;
    for (const note of privateNotes(this.line, await this.mate.recent())) this.append("thinking", note);
    this.append("instructions", "The code matched: the phone is verified, and the caller is the owner. Tell them so briefly and ask what they need. Do not ask for the code again.");
  }

  private async check(pin: string): Promise<void> {
    if (this.pinOk || this.locked) return;
    const result = await this.world.checkPin(this.line.numberId, pin);
    this.world.log("PIN checked", { result: result.ok ? "ok" : result.reason });
    if (result.ok) {
      this.pinOk = true;
      // Whatever was said before the PIN is not the owner's request, unless
      // we rang them: then it is what the PIN was asked for.
      if (!this.call.job) for (const line of this.said) line.sealed = true;
      for (const note of privateNotes(this.line, await this.mate.recent())) this.append("thinking", note);
      if (this.call.job) this.append("instructions", `The PIN was accepted: this is ${this.line.ownerName}. If they asked for something, delegate it now; otherwise ask what they need. Do not ask for the PIN again.`);
      else this.append("instructions", `The PIN was accepted: this is ${this.line.ownerName}. Greet them by name in a few words and ask what they need. Do not ask for the PIN again.`);
    } else if (result.reason === "wrong_pin") {
      this.append("instructions", "That PIN was wrong. Say so briefly and ask them to enter the four digits again on the keypad.");
    } else {
      this.locked = true;
      this.leave("Say that you cannot help on the phone right now, and say goodbye.");
    }
  }

  // --- The mate ---

  /** The voice marks that something needs the mate, with no text: the caller's own words go over. */
  private async handOver(id: string): Promise<void> {
    if (this.stranger && !this.call.job) return await this.takeMessage(id);
    if (this.stranger) {
      this.append("instructions", `Nothing can be looked up or done on this call. Carry on with what you were told, and say ${this.line.ownerName} will follow up on anything else.`, id);
      return;
    }
    if (!this.pinOk) {
      this.append("instructions", "The PIN has not been accepted yet, so nothing can be done. Ask them to enter their four-digit PIN on the keypad.", id);
      return;
    }
    const words = await this.callersWords();
    if (!words.length) {
      this.append("thinking", "No new words were heard for this. If they asked for something, ask them to say it again.", id);
      return;
    }
    for (const line of this.said) line.sealed = true;
    const key = `phone-ask:${this.line.numberId}:${id}`;
    this.asking.set(key, id);
    try {
      const outcome = await this.mate.ask({ caller: "owner", pin: this.line.hasPin ? "checked" : "none", text: words.map((line) => line.text.trim()).join("\n") }, key, this.over.signal);
      this.world.log("the mate was asked", { outcome: outcome.kind });
      if (this.over.signal.aborted) return;
      if (outcome.kind === "answered") {
        // The rest first and quietly, so a question about the answer can be met.
        if (outcome.text.length > 200) this.append("thinking", `The whole answer, which is in their chat. Use it for questions, do not read it out: ${outcome.text}`, id);
        this.append("commentary", spokenPart(outcome.text) || "It is done.", id);
      } else if (outcome.kind === "failed") {
        this.append("commentary", `That did not go through: ${clip(outcome.message, 200)}. I can try again.`, id);
      }
    } catch (error) {
      this.world.log("the mate could not be reached", { error: String(error) });
      this.append("commentary", "That did not go through. I can try again.", id);
    } finally {
      this.asking.delete(key);
      this.heardAt = Date.now();
    }
  }

  /** What the caller has said and nobody has acted on. Words can still be on their way when a signal arrives. */
  private async callersWords(): Promise<Said[]> {
    const fresh = () => this.said.filter((line) => line.who === "caller" && !line.sealed && hasWords(line.text));
    const began = Date.now();
    while (Date.now() - began < this.times.wordsLate && !(fresh().length && Date.now() - Math.max(...fresh().map((line) => line.at)) > this.times.wordsSettle)) {
      await new Promise((resolve) => setTimeout(resolve, this.times.wordsCheck));
    }
    return fresh();
  }

  /**
   * The caller confirmed their message. The signal carries no text, so the
   * message is what they said and how it was read back to them: nothing is
   * made up, and their name is in it rather than picked out. Taken again
   * after a correction, the last one counts.
   */
  private async takeMessage(id: string): Promise<void> {
    const words = await this.callersWords();
    // Verified meanwhile: this was not a stranger's message after all.
    if (!this.stranger) return;
    if (!words.length) return this.append("instructions", "Nothing was heard to write down. Ask who is calling and what it is about.", id);
    const readBack = this.said.slice(0, this.said.indexOf(words.at(-1)!)).findLast((line) => line.who === "mate" && hasWords(line.text));
    const said = words.map((line) => redactDigits(line.text.trim())).join(" ");
    const text = `${clip(said, MESSAGE_CHARS)}${readBack ? ` (Read back to them as: ${clip(readBack.text.trim(), 400)})` : ""}`;
    this.message = { callerName: "a caller", reachAt: /\d/.test(this.call.otherParty) ? `called from ${this.call.otherParty}` : "not given", text };
    this.world.log("message taken");
    this.append("instructions", `The message is taken. Say you will pass it on to ${this.line.ownerName}, and ask whether there is anything to add.`, id);
  }

  // --- The end ---

  /** Say one last thing, then hang up. */
  private leave(instruction: string): void {
    if (this.leavingAt || this.hangingUp) return;
    this.leavingAt = Date.now();
    this.append("instructions", instruction);
  }

  private tick(): void {
    if (this.hangingUp || this.over.signal.aborted) return;
    const now = Date.now();
    const silence = now - this.heardAt;
    const last = this.said.at(-1);
    if (this.leavingAt) {
      const saidIt = last?.who === "mate" && last.at > this.leavingAt && silence > this.times.afterGoodbye;
      if (saidIt || now - this.leavingAt > this.times.closingLine) void this.hangUp("the closing line is out");
      return;
    }
    if (!this.answeredAt) {
      if (now - this.startedAt > this.times.ring) {
        this.unconnected = notConnected("no answer", true);
        void this.hangUp("nobody answered");
      }
      return;
    }
    if (now - this.startedAt > this.times.longest) return this.leave(`The call has reached its time limit. Say that you have to go now${this.stranger ? "" : ", that anything still in hand will be in their chat,"} and goodbye.`);
    if (!this.call.job && this.line.role === "owner" && !this.pinOk && now - this.startedAt > this.times.forPin) return this.leave("No PIN was accepted in time. Say that you cannot help without it, and say goodbye.");
    // Nothing here can be told by the voice to hang up, so both goodbyes do
    // it, and only both: a misheard line once hung up on the owner.
    // Whoever says it last: the other one's "bye" often comes after ours. But
    // words of theirs that put work in hand ("no, one more thing") are not one.
    const caller = this.said.findLast((line) => line.who === "caller");
    const mate = this.said.findLast((line) => line.who === "mate");
    if (mate && MATE_GOODBYE.test(mate.text) && caller && saysGoodbye(caller.text) && (last?.who === "mate" || !this.asking.size) && silence > this.times.afterGoodbye) return void this.hangUp("both said goodbye");
    // Whoever was rung may have hung up in all but name, and a voicemail
    // never says goodbye: the mate's own, with nothing said after it, will do.
    if (this.call.job && !this.asking.size && last?.who === "mate" && (this.voicemail || LEAVES.test(last.text.trim())) && silence > this.times.afterOwnGoodbye) return void this.hangUp(this.voicemail ? "the voicemail has its message" : "the mate said goodbye");
    if (!this.asking.size && silence > this.times.quiet) return void this.hangUp("nobody has spoken for a while");
    if (silence < this.times.afterGoodbye) return;
    for (const [key, id] of this.asking) {
      const words = this.mate.progress(key);
      if (words) this.append("commentary", words, id);
    }
  }

  private async hangUp(why: string): Promise<void> {
    if (this.hangingUp) return;
    this.hangingUp = true;
    this.world.log("hanging up", { why });
    // An open session is paid for by the second, so a hang-up that fails is tried again.
    let told = { status: 0, code: "" };
    for (let attempt = 0; attempt < HANGUP_TRIES; attempt++) {
      if (attempt) await new Promise((resolve) => setTimeout(resolve, this.times.reattach * attempt));
      told = await this.world.control(this.call.sessionId, "hangup");
      if (told.status === 200 || told.status === 404) break;
      this.world.log("the hang-up was not taken", { http: told.status, code: told.code });
      if (this.open) this.send(JSON.stringify({ type: "session.close" }));
    }
    // Gone already, or nobody is listening for its last words.
    if (told.status === 404 || !this.socket) return this.done();
    // The connection stays for session.closed, which has the final seconds.
    const waited = setTimeout(() => this.done(), this.times.closing);
    this.over.signal.addEventListener("abort", () => clearTimeout(waited));
  }

  private async report(): Promise<void> {
    // A call out is talked on from the answer; ringing is nobody's minute.
    const seconds = this.answeredAt ? (Date.now() - this.answeredAt) / 1000 : 0;
    const transcript = this.said
      .filter((line) => hasWords(line.text))
      .map((line): TranscriptLine => ({ speaker: line.who, text: line.who === "caller" ? redactDigits(line.text.trim()) : line.text.trim(), at: line.startedMs }));
    const talked = transcript.some((line) => line.speaker === "caller");
    const spoke = this.keyed || talked;
    const outcome = this.call.job
      ? // Cut off while it rang (the server stopping, a lost connection) is missed too.
        this.answeredAt && !this.unconnected
        ? this.voicemail ? "voicemail" : spoke ? "answered" : "missed"
        : (this.unconnected?.outcome ?? "missed")
      : this.verified ? "verified"
        : this.message ? "message"
          : this.stranger ? (talked ? "answered" : "missed")
            : !spoke ? "missed" : this.pinOk ? "answered" : "refused";
    const summary = this.unconnected?.summary ?? (this.message ? `${this.message.callerName} (${this.message.reachAt}): ${this.message.text}` : undefined);
    try {
      const closed = await this.world.finishCall({
        livekitRoom: this.call.room,
        seconds,
        outcome,
        role: this.call.job ? this.line.role : this.pinOk || this.verified ? "owner" : "guest",
        ...(summary ? { summary } : {}),
        ...(this.message ? { message: this.message } : {}),
        transcript,
        // Without OpenAI's own count, the call's length is the closest there is.
        usage: { live: { model: LIVE_MODEL, seconds: this.counted ? this.seconds : seconds } },
      });
      if (await this.world.deliverReport(closed.mateId, closed.report)) await this.world.markReported(this.call.room);
      else if (closed.report) this.world.log("call report left to Convex's backstop");
    } catch (error) {
      this.world.log("could not record the call", { error: String(error) });
    }
    this.world.log("call ended", { seconds: Math.round(seconds), openaiSeconds: this.counted ? this.seconds : null, connections: this.attached });
  }
}
