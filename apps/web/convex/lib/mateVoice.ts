// A voice call with a mate in the web app: what a session may be, and what
// Casuro's server hears of it. The call is OpenAI's GPT-Live over WebRTC between the owner's browser
// and OpenAI; Casuro opens it with its own key and listens on its server-side ("sideband") connection
// for the seconds OpenAI counts, so what is billed never depends on what the page says.

import { voiceOf } from "../../src/lib/mate-chat/voices";

export const VOICE_MODEL = "gpt-live-1.2";
/** GPT-Live's price for a minute of a session (developers.openai.com/api/docs/pricing, 2026-12-22). */
export const VOICE_USD_PER_MINUTE = 0.05;
/** Opening a session costs this many seconds, however soon it ends. */
export const VOICE_MIN_SECONDS = 15;
/** The page ends a call at 30 minutes; Casuro ends one that is still going a minute later. */
export const VOICE_MAX_MS = 31 * 60_000;
/** How often a call's seconds are booked, and its organization's credits looked at again. */
export const VOICE_SEGMENT_MS = 5 * 60_000;
/** How long a session asked to close gets to say its final seconds. */
export const VOICE_CLOSING_MS = 10_000;

/** Said instead of starting a call, by every app. */
export const VOICE_NEEDS_KEY = "Voice calls need an OpenAI key on your server.";
export const VOICE_KEY_REFUSED = "OpenAI refused the key on your server.";

export const VOICE_SESSIONS = "https://api.openai.com/v1/live/sessions";
export const voiceSidebandUrl = (id: string) => `wss://api.openai.com/v1/live/sessions/${encodeURIComponent(id)}/attach`;

const MAX_SDP = 60_000;
const MAX_TEXT = 12_000;

export interface VoiceCallBody {
  /** The browser's WebRTC offer. */
  sdp: string;
  voice: string;
  instructions: string;
  /** What the voice is told of the mate and the chat before it greets the person. */
  opening: string;
}

export function checkVoiceBody(body: unknown): { ok: true; call: VoiceCallBody } | { ok: false; error: string } {
  const b = (typeof body === "object" && body !== null ? body : {}) as Record<string, unknown>;
  const text = (value: unknown, max: number) => (typeof value === "string" && value.trim() && value.length <= max ? value : null);
  const sdp = text(b.sdp, MAX_SDP);
  const instructions = text(b.instructions, MAX_TEXT);
  const opening = text(b.opening, MAX_TEXT);
  if (!sdp || !instructions || !opening) return { ok: false, error: "This call could not be opened. Reload the page, then try again." };
  return { ok: true, call: { sdp, voice: voiceOf(b.voice), instructions, opening } };
}

/** The session as OpenAI takes it. The model and the delegation are Casuro's, never the caller's. */
export const voiceSession = (call: VoiceCallBody) => ({
  model: VOICE_MODEL,
  instructions: call.instructions,
  delegation: { type: "client" },
  audio: { output: { voice: call.voice } },
  input: [{ type: "message", role: "developer", content: [{ type: "input_text", text: call.opening }] }],
});

/** The little of a WebSocket used here: `ws`'s in Convex, a fake in the tests. */
export interface VoiceSocket {
  on(event: "open" | "close" | "error", listener: () => void): void;
  on(event: "message", listener: (data: unknown) => void): void;
  send(text: string): void;
  close(): void;
}

/** How a stretch of listening ended: the session closed, its time was up, the connection was lost, or it was asked to close and never said it had. */
export type Heard = { end: "closed" | "time" | "lost" | "unclosed"; seconds: number; opened: boolean };

/**
 * Listens to a session until it closes, or for `ms`. `seconds` is OpenAI's running total for the whole
 * session, never below what was known before. When the time is up, `goOn` says whether the call may go
 * on; if not, the session is asked to close and its final seconds are waited for.
 */
export function listenToVoice(opts: {
  socket: VoiceSocket;
  seconds: number;
  ms: number;
  goOn: () => Promise<boolean>;
  closingMs?: number;
}): Promise<Heard> {
  const { socket, goOn, ms, closingMs = VOICE_CLOSING_MS } = opts;
  return new Promise((resolve) => {
    let seconds = opts.seconds;
    let opened = false;
    let done = false;
    let closing: ReturnType<typeof setTimeout> | undefined;
    const finish = (end: Heard["end"]) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      clearTimeout(closing);
      socket.close();
      resolve({ end, seconds, opened });
    };
    const timer = setTimeout(() => {
      void goOn()
        .catch(() => false)
        .then((more) => {
          if (done) return;
          if (more) return finish("time");
          try {
            socket.send(JSON.stringify({ type: "session.close" }));
          } catch {
            return finish("unclosed");
          }
          closing = setTimeout(() => finish("unclosed"), closingMs);
        });
    }, ms);
    socket.on("open", () => {
      opened = true;
    });
    socket.on("message", (data) => {
      let event: { type?: unknown; usage?: { seconds?: unknown } } | null;
      try {
        event = JSON.parse(String(data));
      } catch {
        return;
      }
      const told = event?.usage?.seconds;
      if ((event?.type === "session.usage.updated" || event?.type === "session.closed") && typeof told === "number" && Number.isFinite(told)) seconds = Math.max(seconds, told);
      if (event?.type === "session.closed") finish("closed");
    });
    const dropped = () => finish(closing ? "unclosed" : "lost");
    socket.on("close", dropped);
    socket.on("error", dropped);
  });
}
