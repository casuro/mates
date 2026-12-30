// The voice on a mate's phone line. A LiveKit
// agent, dispatched by name into one room per call: by the inbound dispatch
// rule when someone rings a mate's number, or by Flue's phone_call tool
// when a mate rings out. Convex says whose line it is and who is calling;
// the mate itself is reached over Flue's HTTP API (./mate-link.ts).
//
// Runs as its own service, apart from the Flue server, so audio never waits
// on a mate's turn: `node dist/agent.mjs start` (Dockerfile).
import {
  AgentSessionEventTypes,
  type JobContext,
  type JobProcess,
  ServerOptions,
  cli,
  defineAgent,
  inference,
  llm,
  log,
  logMetrics,
  voice,
} from "@livekit/agents";
import * as openai from "@livekit/agents-plugin-openai";
import * as silero from "@livekit/agents-plugin-silero";
import { ParticipantKind, RoomEvent, type RemoteParticipant } from "@livekit/rtc-node";
import { SipClient } from "livekit-server-sdk";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { checkPin, finishCall, markReported, resolveLine, startCall, verifyOwner, type CallUsage, type ResolvedLine, type TranscriptLine } from "./convex";
import { MateLine, deliverCallReport, type AskOutcome } from "./mate-link";
import { noiseCancellation } from "./noise-cancellation";
import { guestInstructions, recentNotes, outboundInstructions, ownerInstructions, verifyingInstructions } from "./prompt";
import { redactDigits } from "./redact";
import { CallerTurn, saysGoodbye } from "./turns";
import { PHONE_AGENT_NAME, type CallerMessage, type OutboundJob } from "./protocol";
import { BROWSER_AGENT_NAME } from "./browser-test";
import { VerificationKeypad } from "./verification-keypad";
import { PRODUCT_NAME } from "./instance";

/** A call ends on its own after this long, whatever is being said. */
const MAX_CALL_MS = 15 * 60 * 1000;
/** How long an outbound call rings before it is given up. */
const RING_TIMEOUT_S = 40;
const OUTBOUND_IDENTITY = "callee";
/**
 * A worker for calls from a browser instead of a phone, on a developer's
 * machine (scripts/browser-call.ts): it registers under a name of its own,
 * so it takes no real calls, and only it believes a room that says who is
 * calling. Never set on a deployed worker.
 */
const BROWSER_TEST = process.env.PHONE_BROWSER_TEST === "1";

// Speech stack, all through LiveKit Inference (one bill, no provider keys);
// overridable per deployment. Prices in metering follow these ids.
const STT_MODEL = process.env.PHONE_STT ?? "deepgram/nova-3";
// A speech-to-speech model by default: one model hears and talks, so there
// is no transcribe-think-synthesise chain and the voice carries tone. Set
// PHONE_LLM to a text model (openai/gpt-4.1-mini kept to the tools on every
// call tried; gpt-5-mini hung up on answer when told not to reason) and the
// line runs the Deepgram, model, Fish Audio pipeline instead.
const LLM_MODEL = process.env.PHONE_LLM ?? "openai/gpt-realtime-2.1";
const REALTIME = inference.isRealtimeModel(LLM_MODEL);
/**
 * An OpenAI speech-to-speech model goes to OpenAI on our own key when the
 * host has one: LiveKit Inference meters realtime models against the
 * project's plan, and once the allowance runs out every call is refused
 * with a 429. Without the key it stays on
 * Inference. Either way LiveKit still carries the call's audio.
 */
const OPENAI_DIRECT = REALTIME && LLM_MODEL.startsWith("openai/") && !!process.env.OPENAI_API_KEY;
/** The speech-to-speech model's own voice. */
const REALTIME_VOICE = process.env.PHONE_VOICE ?? (LLM_MODEL.startsWith("xai/") ? "eve" : "marin");
const TTS_MODEL = process.env.PHONE_TTS ?? "fishaudio/s2.1-pro";
/** Fish Audio's stock "Hannah"; Inference offers no custom Fish voices. */
const TTS_VOICE = process.env.PHONE_TTS_VOICE ?? "9a9cf47702da476aa4629e2506d4a857";
/** OpenAI's text-to-speech carries the speech-to-speech voices (marin, cedar), so a fixed line reads in the call's own voice. */
const OPENAI_TTS_MODEL = "gpt-4o-mini-tts";

/**
 * Whether the voice answers what the caller said rather than any sound on
 * the line. Left to answer by itself, the model takes a cough, a click or
 * the tail of its own voice for a turn and replies to nothing, again and
 * again (six replies in 47 seconds to a caller who had not
 * spoken). An OpenAI model transcribes every turn, so the reply waits for
 * the transcript and is asked for only when it holds a word, once the
 * caller has finished (CallerTurn).
 */
const REPLY_TO_WORDS = REALTIME && LLM_MODEL.startsWith("openai/");

interface BrowserCall {
  browser: true;
  dialled: string;
  caller: string;
}

interface CallState {
  line: ResolvedLine;
  /** The mate's own conversation, for the owner's requests on this call. */
  mate: MateLine;
  direction: "inbound" | "outbound";
  otherParty: string;
  role: "owner" | "guest";
  pinOk: boolean;
  outcome: string;
  summary: string;
  message?: CallerMessage;
  transcript: TranscriptLine[];
  /** The mate's voice has reached the line at least once. */
  spoke: boolean;
  /** The mate has spoken since the caller's last words. */
  answered?: boolean;
  /** The owner has been asked whether there is anything else, not having clearly said goodbye. */
  askedToEnd?: boolean;
  /** end_call has been called: the goodbye is playing out. */
  ending?: boolean;
}

function parseOutbound(metadata: string): OutboundJob | null {
  if (!metadata) return null;
  try {
    const job = JSON.parse(metadata) as Partial<OutboundJob>;
    return job.direction === "outbound" && job.from && job.to && job.reason && job.briefing ? (job as OutboundJob) : null;
  } catch {
    return null;
  }
}

/** Who a browser test call stands in for: the mate's number and the caller's. */
function parseBrowserCall(metadata: string): BrowserCall | null {
  if (!BROWSER_TEST || !metadata) return null;
  try {
    const call = JSON.parse(metadata) as Partial<BrowserCall>;
    return call.browser === true && call.dialled && call.caller ? (call as BrowserCall) : null;
  } catch {
    return null;
  }
}

/** What the caller has said since the mate last spoke, or last said before it. */
function lastWords(transcript: TranscriptLine[]): string {
  const end = transcript.findLastIndex((line) => line.speaker === "caller") + 1;
  let start = end;
  while (start > 0 && transcript[start - 1].speaker === "caller") start--;
  return transcript.slice(start, end).map((line) => line.text).join(" ");
}

function endCallTool(state: CallState) {
  return llm.tool({
    name: "end_call",
    description: "Hang up, after saying goodbye. Only once the caller has clearly said they are done; when unsure, ask whether there is anything else.",
    parameters: z.object({}),
    execute: async (_args, { ctx }) => {
      // A line nobody has spoken on is not finished: greet first. "Spoken"
      // is the agent having reached the speaking state, not a transcript
      // line: the model calls this tool in the same response as its
      // goodbye, while that goodbye is still playing, and the transcript
      // only gets the line once playout ends.
      if (!state.spoke) {
        throw new llm.ToolError("You have not said anything yet. Greet the caller and talk; hang up only after saying goodbye.");
      }
      // Hanging up on the owner over a misheard line costs more than one
      // question. Asked once per request, so a call can always end; a call the mate
      // placed, or one stuck at the PIN, is the mate's to end.
      const atPin = state.line.hasPin && !state.pinOk;
      if (state.role === "owner" && state.direction === "inbound" && !atPin && !state.askedToEnd && !saysGoodbye(lastWords(state.transcript))) {
        state.askedToEnd = true;
        throw new llm.ToolError("It is not clear they are leaving, so the call is still on. Do not say goodbye. Ask in a few words whether there is anything else.");
      }
      if (state.outcome === "answered" || !state.outcome) state.outcome = state.summary ? "message" : "answered";
      // Drain lets the goodbye finish. No result: a result would have the
      // model speak once more after it.
      state.ending = true;
      // The model sometimes hangs up on the caller's goodbye with no word of
      // its own; its own goodbye, when it says one, is already playing here.
      if (!state.answered) ctx.session.say("Goodbye.", { allowInterruptions: false });
      ctx.session.shutdown({ drain: true, reason: "end_call" });
    },
  });
}

function takeMessageTool(state: CallState) {
  return llm.tool({
    name: "take_message",
    description: "Record the caller's message for the owner, once confirmed with the caller.",
    parameters: z.object({
      callerName: z.string().describe("Who called, as they gave it, or 'unknown'."),
      reachAt: z.string().describe("How to reach them back, or 'not given'."),
      message: z.string().describe("What they want, in one or two sentences."),
    }),
    execute: async ({ callerName, reachAt, message }) => {
      state.summary = `${callerName} (${reachAt}): ${message}`;
      state.message = { callerName, reachAt, text: message };
      state.outcome = "message";
      return "Message taken.";
    },
  });
}

function checkPinTool(state: CallState) {
  return llm.tool({
    name: "check_pin",
    description: "Check the owner's four-digit PIN.",
    parameters: z.object({ pin: z.string().describe("The four digits, as heard.") }),
    execute: async ({ pin }) => {
      if (state.pinOk) return "The PIN was already accepted on this call. Do not ask for it again.";
      const result = await checkPin(state.line.numberId, pin);
      if (result.ok) {
        state.pinOk = true;
        // What was said in chat is the owner's, so it waits for the PIN.
        return `PIN accepted. Do not ask for it again on this call.${recentNotes(await state.mate.recent())}`;
      }
      if (result.reason === "locked") throw new llm.ToolError("The PIN is locked for a while after too many tries. End the call politely.");
      throw new llm.ToolError("Wrong PIN.");
    },
  });
}

/**
 * The mate writes for its chat; the line hears it once. Said next to the
 * answer because the same rule in the instructions alone was not kept: a
 * day's calendar was read out for sixteen seconds.
 */
function forTheEar(answer: string): string {
  return `${answer}\n\n(Say this in one or two short sentences, 30 words at most. If it is a list, say how many there are and only the next one or two, then ask if they want the rest. Read it all only if they asked for every one.)`;
}

function askMateTool(state: CallState, typing: voice.BackgroundAudioPlayer) {
  return llm.tool({
    name: "ask_mate",
    description:
      "Hand the owner's request to the mate at its computer and get its answer. Use for anything to do, look up or remember. While something is in hand, call it again with anything the owner adds, changes or wants stopped: it reaches the work under way.",
    // Cancellable, so a goodbye or hang-up ends the session at once instead
    // of draining a task that may run for minutes. What ends is the waiting:
    // the mate goes on, and its answer is in the chat.
    flags: llm.ToolFlag.CANCELLABLE,
    // A second request is not a duplicate: it joins the mate's running reply
    // and steers it (MateLine).
    onDuplicate: "allow",
    parameters: z.object({ request: z.string().describe("What the owner wants, in full, as close to their own words as you can.") }),
    execute: async ({ request }, { ctx, abortSignal }) => {
      if (state.role !== "owner") throw new llm.ToolError("Only the owner can ask that. Take a message instead.");
      if (state.line.hasPin && !state.pinOk) throw new llm.ToolError("Ask for the PIN and check it with check_pin first.");
      // They stayed for more, so the next unclear goodbye is asked about again.
      state.askedToEnd = false;
      // The first update hands the turn back to the session, so the owner
      // can keep talking while the mate works. Silent: there is nothing to
      // say yet, and a progress line given to the model as a result came
      // back as "I've checked that" before anything had.
      await ctx.update("I'm on it.", { silent: true, template: "{message}" });
      // Keys clack under the line while the mate works, and stop with its
      // answer. They are all the caller hears of quick work. Work that takes
      // a while gets a line now and again (MateLine.progress), through the
      // session's TTS, when nobody is speaking. There is no limit on how
      // long: the answer is said on the call whenever it comes.
      const key = `phone-ask:${state.line.numberId}:${ctx.functionCall.callId}`;
      const keys = typing.play({ source: voice.BuiltinAudioClip.KEYBOARD_TYPING, volume: 0.12 }, true);
      let outcome: AskOutcome;
      try {
        outcome = await ctx.filler(
          () => {
            const line = state.mate.progress(key);
            return line === null ? null : ctx.session.say(line);
          },
          { delay: 2_000, interval: 6_000, signal: abortSignal },
          () => state.mate.ask({ caller: "owner", pin: state.line.hasPin ? "checked" : "none", text: request }, key, abortSignal),
        );
      } finally {
        keys.stop();
      }
      if (outcome.kind === "answered") return forTheEar(outcome.text);
      // Nothing to say: the reply that answers this was already brought back
      // by the request it joined, or the call is over. No result, no speech.
      if (outcome.kind === "covered" || outcome.kind === "working") return undefined;
      throw new llm.ToolError(`That did not go through: ${outcome.message}. Say so and offer to try again.`);
    },
  });
}

function checkProgressTool(state: CallState) {
  return llm.tool({
    name: "check_progress",
    description: "See how the work in hand is going, at once. Use when the owner asks how it is going.",
    parameters: z.object({}),
    execute: async () => {
      if (state.role !== "owner" || (state.line.hasPin && !state.pinOk)) throw new llm.ToolError("Only for the owner, once their PIN is checked.");
      return state.mate.status();
    },
  });
}

// One agent per call, never swapped: a handoff mid-call leaves a realtime
// model silent. What changes during the call (PIN accepted, code matched)
// lives in `state`, which the tools check, so nothing needs re-prompting.
function agentFor(state: CallState, job: OutboundJob | null, typing: voice.BackgroundAudioPlayer, recent: string): voice.Agent {
  const { line } = state;
  const common = [endCallTool(state)];
  const ownerTools = [askMateTool(state, typing), checkProgressTool(state), ...(line.hasPin ? [checkPinTool(state)] : [])];
  // Ringing the owner on their verified phone: what they ask for on it is
  // theirs to ask, through ask_mate behind the PIN, as on a call from them.
  if (job) {
    const toOwner = state.role === "owner";
    return voice.Agent.create({ instructions: outboundInstructions(line, job.reason, job.briefing, toOwner) + recentNotes(recent), tools: toOwner ? [...common, ...ownerTools] : common });
  }
  if (line.verifying && state.role !== "owner") {
    return voice.Agent.create({
      instructions: `${verifyingInstructions(line)}\n\nOnce keypad verification succeeds, the caller is the owner for the rest of the call:\n\n${ownerInstructions(line, false)}`,
      tools: [...common, takeMessageTool(state), ...ownerTools],
    });
  }
  if (state.role === "owner") return voice.Agent.create({ instructions: ownerInstructions(line, false) + recentNotes(recent), tools: [...common, ...ownerTools] });
  return voice.Agent.create({ instructions: guestInstructions(line), tools: [...common, takeMessageTool(state)] });
}

/** The session's usage, one entry per model, folded into what Convex prices. */
function callUsage(session: voice.AgentSession): CallUsage {
  const usage: CallUsage = {};
  for (const entry of session.usage.modelUsage) {
    // The model is named by our own id, the one Convex's rates know: a
    // speech-to-speech model reports no name through Inference and a bare
    // one straight from OpenAI, and either would be
    // priced at the cheap text default. The same for OpenAI's TTS.
    const model = entry.type === "llm_usage" ? LLM_MODEL : entry.type === "tts_usage" && OPENAI_DIRECT ? `openai/${OPENAI_TTS_MODEL}` : (entry.model ?? "");
    if (entry.type === "stt_usage") {
      usage.stt = { model, seconds: (usage.stt?.seconds ?? 0) + (entry.audioDurationMs ?? 0) / 1000 };
    } else if (entry.type === "tts_usage") {
      usage.tts = { model, seconds: (usage.tts?.seconds ?? 0) + (entry.audioDurationMs ?? 0) / 1000, provider: OPENAI_DIRECT ? "openai" : "livekit-inference" };
    } else if (entry.type === "llm_usage") {
      usage.llm = {
        model,
        inputTokens: (usage.llm?.inputTokens ?? 0) + (entry.inputTokens ?? 0),
        outputTokens: (usage.llm?.outputTokens ?? 0) + (entry.outputTokens ?? 0),
        provider: OPENAI_DIRECT ? "openai" : "livekit-inference",
      };
    }
  }
  return usage;
}

function sipClient(): SipClient {
  return new SipClient(process.env.LIVEKIT_URL!, process.env.LIVEKIT_API_KEY, process.env.LIVEKIT_API_SECRET);
}

/** The outbound trunk to the carrier that owns the mate's number, which a carrier only lets call out as itself. */
function outboundTrunkFor(carrier: ResolvedLine["carrier"]): string {
  const key = carrier === "plivo" ? "LIVEKIT_OUTBOUND_TRUNK_ID_PLIVO" : "LIVEKIT_OUTBOUND_TRUNK_ID";
  const id = process.env[key];
  if (!id) throw new Error(`${key} is not set`);
  return id;
}

async function sayAndHangUp(ctx: JobContext, text: string): Promise<void> {
  const session = new voice.AgentSession({ tts: new inference.TTS({ model: TTS_MODEL, voice: TTS_VOICE }) });
  await session.start({ agent: voice.Agent.create({ instructions: "", llm: null, stt: null }), room: ctx.room, inputOptions: { deleteRoomOnClose: true } });
  await session.say(text, { allowInterruptions: false }).waitForPlayout();
  session.shutdown({ reason: "refused" });
}

export default defineAgent({
  prewarm: async (proc: JobProcess) => {
    proc.userData.vad = await silero.VAD.load();
  },
  entry: async (ctx: JobContext) => {
    const logger = log().child({ room: ctx.room.name });
    await ctx.connect();
    const job = parseOutbound(ctx.job.metadata);
    const browser = parseBrowserCall(ctx.job.metadata);

    // Who is on the line. Inbound: the SIP participant the trunk made, with
    // the dialled and calling numbers on it. Outbound: the metadata says.
    let dialled: string;
    let otherParty: string;
    let participant: RemoteParticipant | undefined;
    if (job) {
      dialled = job.from;
      otherParty = job.to;
    } else {
      participant = await ctx.waitForParticipant();
      if (!browser && participant.kind !== ParticipantKind.SIP) {
        logger.warn({ identity: participant.identity }, "not a SIP participant; leaving");
        ctx.shutdown("not a call");
        return;
      }
      dialled = browser?.dialled ?? participant.attributes["sip.trunkPhoneNumber"] ?? "";
      otherParty = browser?.caller ?? participant.attributes["sip.phoneNumber"] ?? "anonymous";
    }

    // For a call out, the "caller" to judge is the person being rung: the
    // owner on their verified phone is still the owner.
    const line = await resolveLine(dialled, otherParty);
    if (!line) {
      logger.warn({ dialled }, "no mate answers this number");
      if (!job) await sayAndHangUp(ctx, "This number is not in service.");
      ctx.shutdown("unknown line");
      return;
    }
    if (line.refusal) {
      logger.info({ mateId: line.mateId }, "refused: " + line.refusal);
      if (!job) await sayAndHangUp(ctx, line.refusal);
      ctx.shutdown("refused");
      return;
    }

    const state: CallState = {
      line,
      mate: new MateLine(line.mateId),
      direction: job ? "outbound" : "inbound",
      otherParty,
      role: line.role,
      pinOk: false,
      outcome: "",
      summary: "",
      transcript: [],
      spoke: false,
    };
    const startedAt = Date.now();
    await startCall({ numberId: line.numberId, direction: state.direction, otherParty, role: state.role, livekitRoom: ctx.room.name! });

    const vad = ctx.proc.userData.vad as voice.AgentSessionOptions["vad"];
    // Turns and interruptions are the speech-to-speech model's own: LiveKit's
    // guidance for realtime models is to keep the model's detection and tune
    // it there. Server VAD with a raised threshold is their setting for
    // phone audio (semantic VAD has no threshold): the caller has to be
    // louder than line noise and than the residue of the mate's own voice
    // coming back off the handset, which cut the mate off mid-sentence. The
    // worker's VAD was tried in its place and was worse: with
    // no transcript in the loop, every burst it heard became a finished
    // user turn and a fresh reply. The model still transcribes the caller's
    // words for the transcript and the mate; OpenAI's models take a
    // transcriber by name, the others transcribe on their own.
    const audio = {
      turnDetection: { type: "server_vad" as const, threshold: 0.7, prefix_padding_ms: 300, silence_duration_ms: 500, create_response: !REPLY_TO_WORDS, interrupt_response: true },
      ...(LLM_MODEL.startsWith("openai/") ? { inputAudioTranscription: { model: "gpt-4o-mini-transcribe", language: "en" } } : {}),
      // A phone line is cleaned by LiveKit's filter below; a laptop's
      // microphone, across the room from its speakers, by OpenAI's.
      ...(browser && LLM_MODEL.startsWith("openai/") ? { inputAudioNoiseReduction: { type: "far_field" as const } } : {}),
    };
    const session = inference.isRealtimeModel(LLM_MODEL)
      ? new voice.AgentSession({
          llm: OPENAI_DIRECT
            ? new openai.realtime.RealtimeModel({
                model: LLM_MODEL.slice("openai/".length),
                voice: REALTIME_VOICE,
                apiKey: process.env.OPENAI_API_KEY,
                ...audio,
              })
            : new inference.RealtimeModel({ model: LLM_MODEL, voice: REALTIME_VOICE, ...audio }),
          // A fixed line (a filler while the mate works, the goodbye at the
          // cap) goes through a TTS: a speech-to-speech model told to repeat
          // a line paraphrases it (gpt-realtime-2.1 turned "I'm
          // checking that for you" into "I can't see your calendar details
          // from here right now"). On our own OpenAI key the TTS speaks in
          // the session's voice; on Inference, in the line's fallback voice.
          tts: OPENAI_DIRECT
            ? new openai.TTS({ model: OPENAI_TTS_MODEL, voice: REALTIME_VOICE as openai.TTSVoices, apiKey: process.env.OPENAI_API_KEY })
            : new inference.TTS({ model: TTS_MODEL, voice: TTS_VOICE }),
        })
      : new voice.AgentSession({
          vad,
          stt: new inference.STT({ model: STT_MODEL, language: "en" }),
          llm: new inference.LLM({ model: LLM_MODEL }),
          tts: new inference.TTS({ model: TTS_MODEL, voice: TTS_VOICE, modelOptions: { latency: "low" } }),
          preemptiveGeneration: true,
          ttsTextTransforms: ["filter_markdown", "filter_emoji"],
        });

    // Per-turn timings (time to first token, first audio, end of turn) in
    // the log, so a slow line can be blamed on the right model.
    session.on(AgentSessionEventTypes.MetricsCollected, (ev) => {
      if (ev.metrics.type !== "stt_metrics") logMetrics(ev.metrics);
    });

    session.on(AgentSessionEventTypes.AgentStateChanged, (ev) => {
      if (ev.newState === "speaking") state.spoke = state.answered = true;
      if (ev.oldState === "speaking" || ev.newState === "speaking") {
        logger.info({ atMs: ev.createdAt - startedAt, from: ev.oldState, to: ev.newState }, "mate speech state");
      }
    });

    session.on(AgentSessionEventTypes.UserStateChanged, (ev) => {
      if (ev.oldState === "speaking" || ev.newState === "speaking") {
        logger.info({ atMs: ev.createdAt - startedAt, from: ev.oldState, to: ev.newState }, "caller speech state");
      }
    });

    if (REPLY_TO_WORDS) {
      const turn = new CallerTurn(() => {
        // The goodbye closes the session while the caller may still be
        // finishing theirs; there is nobody left to answer then.
        if (!state.ending) session.generateReply();
      });
      session.on(AgentSessionEventTypes.UserStateChanged, (ev) => turn.speaking(ev.newState === "speaking"));
      session.on(AgentSessionEventTypes.UserInputTranscribed, (ev) => {
        if (ev.isFinal) turn.heard(ev.transcript);
      });
      session.on(AgentSessionEventTypes.Close, () => turn.end());
    }

    session.on(AgentSessionEventTypes.ConversationItemAdded, (ev) => {
      const item = ev.item;
      if (item.type !== "message" || (item.role !== "user" && item.role !== "assistant")) return;
      const text = item.textContent?.trim();
      if (!text) return;
      const caller = item.role === "user";
      if (caller) state.answered = false;
      state.transcript.push({ speaker: caller ? "caller" : "mate", text: caller ? redactDigits(text) : text, at: Date.now() - startedAt });
    });

    let reported = false;
    const report = async () => {
      if (reported) return;
      reported = true;
      const seconds = (Date.now() - startedAt) / 1000;
      // A call nobody spoke on, however it was answered, was missed.
      const spoke = state.transcript.some((line) => line.speaker === "caller");
      const outcome = state.outcome && state.outcome !== "answered" ? state.outcome : spoke ? "answered" : "missed";
      const transcript = state.transcript;
      try {
        const closed = await finishCall({
          livekitRoom: ctx.room.name!,
          seconds,
          outcome,
          role: state.role,
          summary: state.summary || undefined,
          message: state.message,
          transcript,
          usage: callUsage(session),
        });
        // Convex holds the call now; a report that does not land here is
        // sent from there (deliverReport).
        const delivered = await deliverCallReport(closed.mateId, closed.report, (error) => logger.warn({ error }, "call report not taken yet"));
        if (delivered) await markReported(ctx.room.name!);
        else if (closed.report) logger.error("call report left to Convex's backstop");
      } catch (error) {
        logger.error({ error }, "could not record the call");
      }
      logger.info({ usage: session.usage, seconds, outcome }, "call ended");
    };
    ctx.addShutdownCallback(report);

    // One player for the call, started with the session; ask_mate plays
    // the keys on it while the mate works.
    const typing = new voice.BackgroundAudioPlayer();
    // The owner picks up where the chat is; behind a PIN, once it is given.
    const recent = state.role === "owner" && !line.hasPin ? await state.mate.recent() : "";
    const agent = agentFor(state, job, typing, recent);
    await session.start({
      agent,
      room: ctx.room,
      inputOptions: {
        deleteRoomOnClose: true,
        // LiveKit's voice cancellation for SIP participants, applied here
        // on the agent and not on the trunk, as their telephony guidance
        // says (one method, the agent's, for a call an agent handles). It
        // keeps the caller's voice and drops what is not it, which helps
        // with, but is not built for, the mate's own voice coming back off
        // the handset.
        // A browser cleans its own microphone.
        ...(browser ? {} : noiseCancellation()),
        ...(job ? { participantIdentity: OUTBOUND_IDENTITY } : {}),
      },
    });
    await typing.start({ room: ctx.room, agentSession: session }).catch((error) => logger.warn({ error }, "could not start typing audio"));
    ctx.addShutdownCallback(() => typing.close().catch(() => undefined));

    if (!job && line.verifying && state.role !== "owner") {
      const keypad = new VerificationKeypad();
      // Every key reaches the keypad, including ones pressed while a code
      // is being checked (star and a fresh code right after a wrong one):
      // completed codes are checked one after another, in order. Listening
      // stops on a match and on any answer other than a wrong code, since
      // after those every further code would get the same answer.
      let checks: Promise<void> = Promise.resolve();
      let keys = 0;
      const stop = () => ctx.room.off(RoomEvent.DtmfReceived, onDtmf);
      const check = async (code: string) => {
        if (state.role === "owner") return;
        const result = await verifyOwner(line.numberId, otherParty, code);
        logger.info({ numberId: line.numberId, result: result.ok ? "verified" : result.reason }, "phone keypad verification");
        if (result.ok) {
          state.role = "owner";
          state.outcome = "verified";
        }
        if (result.ok || result.reason !== "wrong_code") stop();
        await session.interrupt({ force: true }).await.catch(() => undefined);
        if (result.ok) {
          session.generateReply({ instructions: "The caller's keypad code matched. Their phone is verified. Tell them briefly and ask what they need. Do not ask for the code again." });
        } else {
          const message = result.reason === "withheld" ? "Please call back with caller ID on to verify your phone." : result.reason === "too_many_failures" ? `That was the last try for this code. Please request a new one in ${PRODUCT_NAME}, or leave me a message.` : result.reason === "no_verification" ? `That code has expired. Please request a new one in ${PRODUCT_NAME}.` : "That code didn't match. Press star to clear and enter the six digits again.";
          session.generateReply({ instructions: `Tell the caller: ${message}` });
        }
      };
      const onDtmf = (_code: number, digit: string, source: RemoteParticipant) => {
        if (source.identity !== participant?.identity) return;
        keys += 1;
        const code = keypad.add(digit);
        if (code) checks = checks.then(() => check(code)).catch((error) => logger.error({ error, numberId: line.numberId }, "phone keypad verification failed"));
      };
      ctx.room.on(RoomEvent.DtmfReceived, onDtmf);
      ctx.addShutdownCallback(async () => {
        stop();
        // A verifying call on which no key ever arrived: the caller gave up,
        // or the trunk does not relay keypad tones to the room, which the
        // caller cannot tell from a wrong code.
        if (!keys && state.role !== "owner") logger.warn({ numberId: line.numberId }, "no keypad digits reached a verifying call; check the trunk relays DTMF");
      });
    }

    const cap = setTimeout(() => {
      state.outcome ||= "answered";
      session.say("I have to go now. Goodbye.", { allowInterruptions: false }).waitForPlayout().then(() => session.shutdown({ reason: "time cap" }));
    }, MAX_CALL_MS);
    ctx.addShutdownCallback(async () => clearTimeout(cap));

    if (job) {
      try {
        await sipClient().createSipParticipant(outboundTrunkFor(line.carrier), job.to, ctx.room.name!, {
          fromNumber: job.from,
          participantIdentity: OUTBOUND_IDENTITY,
          waitUntilAnswered: true,
          timeout: RING_TIMEOUT_S,
        });
      } catch (error) {
        logger.info({ error }, "call was not answered");
        state.outcome = "missed";
        ctx.shutdown("not answered");
        return;
      }
      session.generateReply({ instructions: "The call was answered. Say who you are and why you are calling." });
    } else {
      session.generateReply({ instructions: "Greet the caller as your instructions say." });
    }
  },
});

cli.runApp(
  new ServerOptions({
    agent: fileURLToPath(import.meta.url),
    agentName: BROWSER_TEST ? BROWSER_AGENT_NAME : PHONE_AGENT_NAME,
    // A developer's machine is busy with other things: keep one call ready,
    // and do not give up on starting one after the default ten seconds.
    ...(BROWSER_TEST ? { numIdleProcesses: 1, initializeProcessTimeout: 60_000 } : {}),
  }),
);
