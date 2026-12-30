// A live conversation with an agent from its chat, a mate or an app's builder: what
// the call does, for the web app and the iPhone app alike. GPT-Live only talks and listens; what needs
// doing goes to the agent in the person's own words, into the same conversation the typed messages go
// to, and its reply is read from the transcript. How each app reaches the microphone, the speaker and
// WebRTC is its own (`VoiceWire`): for the web app, apps/web/src/hooks/use-voice-call.ts.

import { voiceOf } from "./voices";

/** What a call is opened with; the page says which mate or app it is for. */
export interface VoiceOffer {
  sdp: string;
  voice: string;
  instructions: string;
  opening: string;
}

type Line = { who: "you" | "voice"; text: string; start: number; end: number; at: number; sealed?: boolean };
export type Voice = {
  state: "off" | "connecting" | "on";
  /** The last things said, oldest first. */
  lines: { who: "you" | "voice"; text: string }[];
  problem: string;
  toggle: () => void;
  /** Tells the voice what was typed to the agent during the call. */
  typed: (text: string) => void;
  muted: boolean;
  mute: () => void;
  /** How loud the call is now in its low, middle and high parts, 0 to 1: read for drawing, not state. */
  levels: () => number[];
};
type VoiceEvent = { type: string; delta?: string; start_ms?: number; end_ms?: number; delegation?: { id: string }; reason?: string; error?: unknown };

/** The device's side of a call: its microphone and speaker, and the connection to the voice. */
export interface VoiceWire {
  /** Opens the microphone, offers a connection and takes the answer. Once closed, it does nothing more. */
  connect: (on: { message: (data: string) => void; lost: () => void; closed: () => void }, answer: (sdp: string) => Promise<string>) => Promise<void>;
  /** Sends one event, or nothing while there is no connection. */
  send: (data: string) => void;
  /** Stops listening and playing, with the connection still up for a goodbye. */
  silence: () => void;
  mute: (on: boolean) => void;
  levels: () => number[];
  close: () => void;
  /** Why the call could not start, for the person. */
  reason: (error: unknown) => string;
}

const SHOWN = 3; // lines of the call a page is given, unless it asks for more
const SETTLE = 1_200; // the agent counts as finished once it has been idle this long
const QUIET_FIRST = 20_000, QUIET_NEXT = 45_000; // a spoken progress line only after this long in silence
const IDLE_END = 180_000, LONGEST = 30 * 60_000; // a forgotten call ends itself
const STOP_WORK = /\b(cancel|stop|abort|kill)\b.{0,20}\b(work(ing)?|task|job|build(ing)?|that|this|it|agent)\b/i;
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);

// What the voice hands over is the owner's own message, but on the iPhone the chat shows only the reply
// to it. So the message carries a mark of its own, as an edit does (transcript.ts): an invisible
// character in front, which the mate and the web chat pass over and every phone can read.
const SPOKEN = "\u2063";

/** Words handed over by a call, marked as spoken. */
export const spokenTurn = (words: string) => SPOKEN + words;

/** Words somebody typed: never marked, even when copied from a message that was. */
export const typedTurn = (text: string) => text.replaceAll(SPOKEN, "");

type Turn = { id: string; role: string; parts: { type: string; text?: string }[] };

/**
 * The messages a call handed over, which the chat leaves out. One that never reached the agent
 * (`failed`) is not among them: its words must be seen.
 */
export function spokenTurns(messages: readonly Turn[], failed: readonly { id: string }[] = []): Set<string> {
  const lost = new Set(failed.map((send) => send.id));
  return new Set(messages.filter((m) => m.role === "user" && !lost.has(m.id) && m.parts.find((p) => p.type === "text")?.text?.startsWith(SPOKEN)).map((m) => m.id));
}

export { appVoice, mateVoice } from "./voice-prompts";

/** A reply as it can be said: its first sentences, without the marks of Markdown. */
const spokenPart = (reply: string) => clip(reply.replace(/```[\s\S]*?```/g, " ").replace(/[*_`#]/g, "").replace(/\s+/g, " ").trim().split(/(?<=[.!?])\s/).slice(0, 3).join(" "), 600);

/** The agent as the call follows it, read from the page on every render. */
export interface VoiceAgent {
  instructions: string;
  /** One of voices.ts; missing is the default. */
  voice?: string;
  open: (offer: VoiceOffer) => Promise<{ sdp: string }>;
  /** What was said in the chat before the call, so the voice knows what "it" is. */
  before: string;
  busy: boolean;
  /** What it is doing now, in the chat's own words. */
  step: string;
  /** Its latest reply. */
  reply: string;
  /** Why its last turn ended without finishing, or "". */
  failure: string;
  send: (words: string) => Promise<unknown>;
  stop: () => Promise<unknown>;
}

/** What a call tells the page it is on. */
export interface VoicePage {
  /** The agent as it is now, not as it was when the call began. */
  agent: () => VoiceAgent;
  started: () => void;
  lines: (lines: Voice["lines"]) => void;
  /** How many of the last lines it has room for. */
  room?: number;
  /** The call is over for the person, and why when they did not end it. */
  ended: (why: string) => void;
}

/** One call, from the first ring to its end. */
export function voiceCall(wire: VoiceWire, page: VoicePage) {
  const talk: Line[] = [];
  let live = false, over = false, startedAt = 0, heardAt = 0, spokeAt = 0, told = false, sent = 0;
  let handed = 0, delegation: string | null = null, noted = "", idleSince = 0, stopping = false;
  let ticker: ReturnType<typeof setInterval> | undefined, closing: ReturnType<typeof setTimeout> | undefined;
  let working = page.agent().busy;

  const emit = (type: string, text: string) => wire.send(JSON.stringify({ type, event_id: `casuro_${++sent}`, delegation_id: delegation, content: clip(text, 1500) }));
  const note = (text: string) => emit("session.thinking.append", text);
  const speak = (text: string) => { spokeAt = Date.now(); emit("session.commentary.append", text); };
  const draw = () => page.lines(talk.filter((l) => l.text.trim()).slice(-(page.room ?? SHOWN)).map((l) => ({ who: l.who, text: l.text.trim() })));

  let said = false;
  const ended = (why: string) => { if (!said) { said = true; page.ended(why); } };
  const hangUp = (why = "") => {
    if (over) return;
    over = true; live = false;
    clearInterval(ticker); clearTimeout(closing);
    wire.close();
    ended(why);
  };
  /** Says goodbye first, so the session is closed on the other side too. */
  const end = (why = "") => {
    if (!live) return hangUp(why);
    live = false;
    clearInterval(ticker);
    wire.silence();
    ended(why);
    wire.send(JSON.stringify({ type: "session.close" }));
    closing = setTimeout(hangUp, 4000);
  };

  const heard = (who: Line["who"], e: VoiceEvent) => {
    heardAt = Date.now();
    const from = e.start_ms ?? 0, to = e.end_ms ?? from;
    let last = [...talk].reverse().find((l) => l.who === who);
    const gap = last ? from - last.end : Infinity;
    // The other one spoke in between, or a real pause: a new line.
    if (!last || last.sealed || gap > 2500 || (talk.at(-1) !== last && gap > 700)) { last = { who, text: "", start: from, end: to, at: 0 }; talk.push(last); }
    last.text += e.delta ?? ""; last.end = to; last.at = Date.now();
    draw();
  };

  /** The voice says "this needs the agent" with no text: the person's own words go over, exactly as heard. */
  const handOver = async (id: string) => {
    delegation = id;
    const began = Date.now(), fresh = () => talk.slice(handed).filter((l) => l.who === "you" && l.text.trim());
    // Words can still be on their way when the signal arrives.
    while (Date.now() - began < 2000 && !(fresh().length && Date.now() - Math.max(...fresh().map((l) => l.at)) > 350)) await new Promise((r) => setTimeout(r, 60));
    if (!fresh().length) { if (delegation === id) note("No new words were heard for this. If they asked for something, ask them to say it again."); return; }
    const part = talk.slice(handed).filter((l) => l.text.trim());
    handed = talk.length;
    part.forEach((l) => { l.sealed = true; });
    const words = part.filter((l) => l.who === "you").map((l) => l.text.trim()).join("\n");
    try {
      if (working && words.length < 80 && STOP_WORK.test(words)) { stopping = true; await page.agent().stop(); return; }
      await page.agent().send(words);
      working = true; idleSince = 0; spokeAt = Date.now(); told = false;
    } catch (error) {
      stopping = false;
      speak(`That did not go through: ${clip((error as Error).message || "it could not start", 200)}`);
    }
  };

  /** What the agent does, for the voice: its steps as quiet notes, its reply said once it has finished. */
  const follow = (t: number) => {
    const { busy, step, reply, failure } = page.agent();
    if (busy) {
      if (!working) { working = true; told = false; spokeAt = t; }
      idleSince = 0;
      if (step && step !== noted) { noted = step; note(`Progress, not to be said now: ${step}`); }
      return;
    }
    if (!working) return;
    // Between a message being sent and its turn starting the agent looks idle for a moment.
    if (!idleSince) { idleSince = t; return; }
    if (t - idleSince < SETTLE) return;
    working = false; idleSince = 0; noted = "";
    if (stopping) speak("The work has stopped.");
    else if (failure) speak(`Something went wrong with the work: ${clip(failure, 200)}`);
    else {
      speak(spokenPart(reply) || "It has finished.");
      if (reply.length > 200) note(`The whole reply, which is on their screen. Use it to answer questions, do not read it out: ${reply}`);
    }
    stopping = false;
  };

  const tick = () => {
    const t = Date.now();
    follow(t);
    if (working && t - spokeAt > (told ? QUIET_NEXT : QUIET_FIRST) && t - heardAt > 4000) { told = true; speak(`Still working. Latest step: ${noted.replace(/…$/, "") || "getting started"}.`); }
    if (t - startedAt > LONGEST) end("The call ended after 30 minutes");
    else if (!working && t - heardAt > IDLE_END) end("The call ended after 3 quiet minutes");
  };

  const onEvent = (e: VoiceEvent) => {
    if (over) return;
    if (e.type === "session.closed") return hangUp(live ? "The call ended" : "");
    if (e.type === "session.started") { live = true; startedAt = heardAt = spokeAt = Date.now(); ticker = setInterval(tick, 500); page.started(); return; }
    if (!live) return;
    if (e.type === "session.input_transcript.delta") heard("you", e);
    else if (e.type === "session.output_transcript.delta") heard("voice", e);
    else if (e.type === "session.delegation.created" && e.delegation) void handOver(e.delegation.id);
    // eslint-disable-next-line no-console -- the provider's own words, which the person has no use for
    else if (e.type === "error") console.error("[voice]", e.error);
  };

  const opening = () => {
    const { before } = page.agent();
    return [
      before ? `What was said in the chat before this call:\n${before}` : "",
      working ? "The backend is working on something they asked for before the call." : "",
      "Greet the person now in English, in five words or fewer, then listen.",
    ].filter(Boolean).join("\n\n");
  };

  const connect = async () => {
    try {
      await wire.connect(
        { message: (data) => onEvent(JSON.parse(data) as VoiceEvent), lost: () => hangUp("The connection was lost"), closed: () => hangUp() },
        async (sdp) => (await page.agent().open({ sdp, voice: voiceOf(page.agent().voice), instructions: page.agent().instructions, opening: opening() })).sdp,
      );
    } catch (error) {
      hangUp(wire.reason(error));
    }
  };

  return {
    connect, end,
    drop: () => hangUp(),
    levels: wire.levels,
    mute: wire.mute,
    typed: (text: string) => note(`The person typed this straight to the backend, so do not delegate it: "${text}"`),
  };
}
