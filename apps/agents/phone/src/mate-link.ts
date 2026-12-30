// How the phone reaches the mate: over Flue's own HTTP conversation API,
// the way Casuro's web proxy and the routine tick do, so the voice service
// runs apart from the Flue server and never shares its runtime.
import { createFlueClient, FlueExecutionError, type FlueClient } from "@flue/sdk";
import { mateSeed } from "./convex";
import { phoneTurnMark, type CallReportSignal, type PhoneRequest } from "./protocol";

function flueUrl(): string {
  const url = process.env.FLUE_SELF_URL?.replace(/\/+$/, "");
  if (!url) throw new Error("FLUE_SELF_URL is not configured");
  return url;
}

function conversation(mateId: string): FlueClient {
  const token = process.env.FLUE_ACCESS_TOKEN;
  return createFlueClient({
    url: `${flueUrl()}/agents/mate/${encodeURIComponent(mateId)}`,
    headers: token ? { authorization: `Bearer ${token}` } : {},
  });
}

export type AskOutcome = { kind: "answered"; text: string } | { kind: "covered" } | { kind: "working" } | { kind: "failed"; message: string };

/** Plugins a mate signs in to (apps/agents/flue/src/mcp-core-tools.ts), as the owner would name them. */
const PLUGIN_ACTIVITY: Record<string, string> = {
  gmail: "checking your email",
  google_calendar: "checking your calendar",
  notion: "checking Notion",
  canva: "checking Canva",
};

/**
 * What the mate is doing, in the words the voice says, from the name of a
 * tool it just called: its own tools, Flue's file tools
 * while its computer is on, and a plugin's, mounted as mcp__<plugin>__<tool>.
 * Null for a tool not worth a mention (the clock, routines, a handoff).
 */
export function toolActivity(name: string): string | null {
  if (name === "web_search") return "searching the web";
  if (name === "web_fetch") return "reading a web page";
  if (name === "web_task" || name.startsWith("browser_")) return "checking a website";
  if (["computer_on", "look", "click", "type", "press", "scroll", "screenshot", "wait"].includes(name)) return "working on my computer";
  if (["bash", "read", "grep", "glob"].includes(name)) return "checking the files";
  if (["write", "edit"].includes(name)) return "making the requested changes";
  if (name.startsWith("slack_")) return "checking Slack";
  const plugin = /^mcp__(.+?)__/.exec(name)?.[1];
  if (plugin) return PLUGIN_ACTIVITY[plugin.replace(/-/g, "_")] ?? `checking ${plugin.replace(/[_-]+/g, " ")}`;
  return null;
}

/** Said when the work is long and nothing new has come in, in order; the last one repeats. */
const WAITING_LINES = ["I'm still on it.", "Still working on it; I'll tell you as soon as I have it."];
/**
 * How long the mate works in silence after a request. The voice has just
 * said it will look; "I'm checking your email now" a few seconds later tells
 * the caller nothing. Only work that takes a
 * while is worth a line.
 */
const QUIET_AFTER_ASK_MS = 20_000;
/** And after a line about the work, or the owner asking how it goes. */
const QUIET_AFTER_LINE_MS = 30_000;
/** The mate's own words between two steps are said as written up to this length; longer ones wait for the answer. */
const SPOKEN_PROGRESS_MAX = 240;

/** What a call needs from the Flue client, so a test can stand in for it. */
export type MateClient = Pick<FlueClient, "send" | "read" | "history">;
type StreamEvent = Parameters<NonNullable<NonNullable<Parameters<FlueClient["read"]>[1]>["onEvent"]>>[0];

/**
 * One call's line to the mate. A mate has one conversation and works on one
 * reply at a time, so a request made while it works joins that reply and
 * steers it, and both are answered by the same words. This keeps what the
 * requests of a call share: what the mate has written and not yet been
 * heard, what it is doing, and which replies the caller already has.
 *
 * Nothing here gives up on slow work: a request is waited on until the mate
 * answers or the call ends, and work outlives the call either way.
 */
export class MateLine {
  private readonly waiting: string[] = [];
  private readonly answered = new Set<string>();
  /** The mate's words before its latest step, not said yet. */
  private unsaid: string[] = [];
  /** Its words since that step: the answer, once it settles. */
  private tail = "";
  private activity: string | null = null;
  private announced: string | null = null;
  /** What the work in hand has shown so far, for the owner who asks. */
  private notes: string[] = [];
  private startedAt = 0;
  private waitingLines = 0;
  private quietUntil = 0;
  private position = { batch: -1, index: -1 };

  constructor(
    private readonly mateId: string,
    private readonly client: MateClient = conversation(mateId),
    private readonly now: () => number = Date.now,
  ) {}

  /**
   * Put the owner's words to the mate and wait for its answer. "covered"
   * means another request of this call already brought back the reply that
   * answers this one too, so there is nothing left to say.
   */
  async ask(request: PhoneRequest, idempotencyKey: string, signal?: AbortSignal): Promise<AskOutcome> {
    if (!this.waiting.length) this.reset();
    this.waiting.push(idempotencyKey);
    this.quietUntil = this.now() + QUIET_AFTER_ASK_MS;
    try {
      const admission = await this.client.send({
        message: { kind: "user", body: `${phoneTurnMark(request.pin)} ${request.text}` },
        initialData: await mateSeed(this.mateId),
        idempotencyKey,
      });
      let answeredBy = admission.submissionId;
      const reply = await this.client.read(admission, {
        signal,
        onEvent: (event) => {
          if (event.type === "submission-settled" && event.submissionId === admission.submissionId) answeredBy = event.answeredBySubmissionId ?? answeredBy;
          this.follow(event);
        },
      });
      if (this.answered.has(answeredBy)) return { kind: "covered" };
      this.answered.add(answeredBy);
      const text = [...this.unsaid, this.tail.trim()].filter(Boolean).join("\n\n") || reply.text.trim();
      this.unsaid = [];
      this.tail = "";
      return { kind: "answered", text: text || "Done." };
    } catch (error) {
      if (signal?.aborted) return { kind: "working" };
      if (error instanceof FlueExecutionError) return { kind: "failed", message: error.message };
      throw error;
    } finally {
      this.waiting.splice(this.waiting.indexOf(idempotencyKey), 1);
    }
  }

  /**
   * The next line to say about work that is taking a while, or null to stay
   * quiet: the mate's own words first, then what it is doing, then a waiting
   * line. Only the oldest request speaks, so two requests in hand do not
   * both narrate the same work.
   */
  progress(idempotencyKey: string): string | null {
    if (this.waiting[0] !== idempotencyKey || this.now() < this.quietUntil) return null;
    const words = this.unsaid.join(" ");
    if (words && words.length <= SPOKEN_PROGRESS_MAX) {
      this.unsaid = [];
      this.announced = this.activity;
      return this.said(words);
    }
    if (this.activity && this.activity !== this.announced) {
      this.announced = this.activity;
      return this.said(`I'm still ${this.activity}.`);
    }
    return this.said(WAITING_LINES[Math.min(this.waitingLines++, WAITING_LINES.length - 1)]);
  }

  /** How the work in hand is going, in the mate's words, without asking it. */
  status(): string {
    if (!this.waiting.length) return "Nothing is in hand right now.";
    this.quietUntil = this.now() + QUIET_AFTER_LINE_MS;
    const seconds = Math.round((this.now() - this.startedAt) / 1000);
    const doing = this.activity ? ` Right now: ${this.activity}.` : "";
    const notes = this.notes.length ? ` So far, in your own words: ${this.notes.join(" ")}` : " Nothing to report yet.";
    return `In hand for ${seconds} seconds, no answer yet.${doing}${notes}`;
  }

  /**
   * The conversation as it stands, for the voice to start from: the last
   * things said in chat, and whether the mate is in the middle of something.
   * Empty when it cannot be read quickly; a call never waits on it for long.
   */
  async recent(): Promise<string> {
    try {
      const { messages, settlements } = await this.client.history({ limit: RECENT_WINDOW, signal: AbortSignal.timeout(RECENT_TIMEOUT_MS) });
      const lines = messages
        .filter((message) => message.display === "visible" && (message.role === "user" || message.role === "assistant"))
        .map((message) => ({ who: message.role === "user" ? "Owner" : "You", text: message.parts.map((part) => (part.type === "text" ? part.text : "")).join(" ").replace(/\s+/g, " ").trim() }))
        .filter((line) => line.text)
        .slice(-RECENT_LINES)
        .map((line) => `${line.who}: ${line.text.length > RECENT_CHARS ? `${line.text.slice(0, RECENT_CHARS)}...` : line.text}`);
      const settled = new Set(settlements.map((settlement) => settlement.submissionId));
      const last = messages.findLast((message) => message.submissionId);
      const busy = last?.submissionId !== undefined && !settled.has(last.submissionId);
      if (!lines.length) return "";
      return `${lines.join("\n")}${busy ? "\n(You are still working on the last request.)" : ""}`;
    } catch {
      return "";
    }
  }

  private said(line: string): string {
    this.quietUntil = this.now() + QUIET_AFTER_LINE_MS;
    return line;
  }

  private reset(): void {
    this.unsaid = [];
    this.tail = "";
    this.activity = null;
    this.announced = null;
    this.waitingLines = 0;
    this.notes = [];
    this.startedAt = this.now();
  }

  /**
   * Every request reads the same stream, so an event is taken once, by its
   * position. Whose reply it belongs to does not matter: after a request is
   * admitted, whatever the mate writes is the reply that request joins.
   */
  private follow(event: StreamEvent): void {
    if ("position" in event && event.position) {
      const { batch, index } = event.position;
      if (batch < this.position.batch || (batch === this.position.batch && index <= this.position.index)) return;
      this.position = { batch, index };
    }
    if (event.type === "message-delta" && event.kind === "text") this.tail += event.delta;
    if (event.type === "tool-input") {
      const words = this.tail.trim();
      if (words) {
        this.unsaid.push(words);
        this.notes = [...this.notes, words].slice(-NOTES);
      }
      this.tail = "";
      this.activity = toolActivity(event.toolName) ?? this.activity;
    }
  }
}

/** How many of the mate's last remarks answer "how is it going?". */
const NOTES = 4;

/** How much of the chat the voice starts from, and how long a call may wait for it. */
const RECENT_WINDOW = 16;
const RECENT_LINES = 8;
const RECENT_CHARS = 400;
const RECENT_TIMEOUT_MS = 1_500;

/** Waits between tries of a call report; Convex's deliverReport takes over after. */
const REPORT_BACKOFF_MS = [0, 5_000, 20_000, 60_000];

/**
 * Tell the mate a call happened, with the report Convex built when it
 * closed the call. Keyed by the room, so a resend (here, or Convex's
 * backstop) reaches the mate once. True once Flue took it. There is none
 * for a call placed from the owner's Mac, which reads it in Convex.
 */
export async function deliverCallReport(mateId: string, report: CallReportSignal | null, onError: (error: unknown) => void): Promise<boolean> {
  if (!report) return false;
  const { idempotencyKey, ...signal } = report;
  for (const wait of REPORT_BACKOFF_MS) {
    if (wait) await new Promise((resolve) => setTimeout(resolve, wait));
    try {
      await conversation(mateId).send({ message: { kind: "signal", ...signal }, initialData: await mateSeed(mateId), idempotencyKey });
      return true;
    } catch (error) {
      onError(error);
    }
  }
  return false;
}
