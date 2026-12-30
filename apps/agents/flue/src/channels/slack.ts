import { defineTool, dispatch, observe } from "@flue/runtime";
import type { DeliveredMessage } from "@flue/runtime";
import { anyApi } from "convex/server";
import { Hono } from "hono";
import * as v from "valibot";
import { convexClient, glueSecret } from "../glue";
import { Mate, prepareMateTurn } from "../agents/mate";
import { verifySlackSignature } from "./slack-signature";
import { toSlackMrkdwn } from "./slack-format";
import { PRODUCT_NAME } from "../instance";

// Slack as a way into a person's mates. The owner
// signed in to Slack from Casuro, and that sign-in is how a sender is
// known: it named the team and the user, and a message resolves to the
// mate the owner picked for Slack by that pair
// (convex/mates/pluginConnections.ts resolveForAgent). No link code, as
// Telegram needs: Slack's OAuth already said who the person is.
//
// A message continues the mate's own flue conversation, as a Telegram
// message does. The webhook checks Slack's signature, dispatches and
// returns at once (Slack retries after three seconds of silence, with the
// same event id, which is the idempotency key); the reply is relayed from
// `observe` as the mate finishes each message, to the DM or to the thread
// it was mentioned in. The Slack Web API itself is called in Convex, with
// the bot token the owner's sign-in holds (convex/mates/slack.ts).

interface SlackEvent {
  type?: string;
  user?: string;
  channel?: string;
  channel_type?: string;
  text?: string;
  ts?: string;
  thread_ts?: string;
  bot_id?: string;
  subtype?: string;
}

interface SlackEnvelope {
  type?: string;
  challenge?: string;
  event_id?: string;
  team_id?: string;
  event?: SlackEvent;
}

type Resolved = { mateId: string; mateName: string } | { reason: keyof typeof NOT_SERVED };

/** One line back when the app cannot serve a sender, in Telegram's words. */
const NOT_SERVED = {
  not_connected: `This Slack account is not connected to ${PRODUCT_NAME}. Open ${PRODUCT_NAME}, add the Slack plugin, and sign in.`,
  needs_auth: `Sign in to Slack again from ${PRODUCT_NAME}.`,
  no_mate: `You have no mates yet. Make one in ${PRODUCT_NAME} and it will show up here.`,
  choose_mate: `Choose which mate answers in Slack: in the app, Mates > Plugins > Slack.`,
  cannot_spend: `Your mate cannot take messages: there are no credits to spend. Credits are managed in ${PRODUCT_NAME} under Settings > Billing.`,
};

// While a Slack message is being worked on, the mate's words are relayed
// to where it came from as it writes them. Keyed by instance id, which for
// a mate IS its mates._id; cleared when the run settles.
interface Target { channel: string; threadTs?: string; ts: string }

const relaying = new Map<string, Target>();

/** Whether a Slack-started run is in flight for this mate. */
export function isRelaying(mateId: string): boolean {
  return relaying.has(mateId);
}

const WORKING = "eyes";

/** The app's eyes on the message it is answering, on while the turn runs. */
function react(mateId: string, target: { channel: string; ts: string }, on: boolean): void {
  convexClient()
    .action(anyApi.mates.slack.react, { mateId, secret: glueSecret(), channel: target.channel, ts: target.ts, name: WORKING, on })
    .catch((error: unknown) => console.warn("[slack] could not react", error instanceof Error ? error.message : "unknown error"));
}

async function post(mateId: string, target: Target, text: string): Promise<void> {
  console.log(`[slack] -> ${target.channel}${target.threadTs ? ` thread ${target.threadTs}` : ""} as ${mateId}: ${text.length} characters`);
  await convexClient().action(anyApi.mates.slack.sendMessage, {
    mateId, secret: glueSecret(), channel: target.channel, threadTs: target.threadTs, text: toSlackMrkdwn(text),
  });
}

// ---- The turn as one streamed message ----------------------------------
//
// A Slack turn is one message that grows as the mate works (chat.startStream
// / appendStream / stopStream, docs.slack.dev): above the words, a timeline
// of steps (`task_update` chunks) that Slack keeps as a collapsed record
// when the turn is done, the way Claude's app shows its work; below them,
// the reply (`markdown_text` chunks), which Slack renders itself. What
// becomes a step:
//   - the model's reasoning, as one "Thinking" step whose details are the
//     latest of it;
//   - each tool call, titled by what it does, complete when the tool
//     returns. A tool that throws is how the model hears "that element is
//     gone, look again" or "Google is blocking automated searches"; it reads
//     the reason and carries on, so the step is complete with the reason as
//     its details. Slack has nothing between complete and error, and red is
//     kept for a turn that fails, marked on its open steps when it ends;
//   - what the model says on its way to a tool call ("I'll open it in the
//     browser"), as a step rather than a message. The words are held for
//     a moment to tell: a message that ends in a tool call inside the hold
//     was that; one that runs on is the reply and streams from then on.
// Chunks are gathered between calls, since Slack takes about a hundred
// appends a minute, not one per token, and the calls go one at a time: two
// in flight can land in either order, a step's start after its completion
// or an append after the stop, and Slack paints a step left in progress at
// the stop red. A stream that cannot be opened is remembered as such, and
// the reply is posted whole at the end instead.
const STREAM_EVERY_MS = 600;
const HOLD_MS = 1500;
const TASK_TEXT_MAX = 256;

type Chunk =
  | { type: "markdown_text"; text: string }
  | { type: "task_update"; id: string; title?: string; status?: "in_progress" | "complete" | "error"; details?: string };

interface Turn {
  target: Target;
  ts: string | null;
  /** The last call to Slack; the next waits for it. */
  sending: Promise<void>;
  failed: boolean;
  queue: Chunk[];
  timer: ReturnType<typeof setTimeout> | null;
  /** Words of the current message not yet sent: held until they are known to be the reply. */
  held: string;
  holdTimer: ReturnType<typeof setTimeout> | null;
  /** Once a message's words are known to be the reply, its later words go straight out. */
  replying: boolean;
  /** Everything of the reply, for the whole post when the stream failed. */
  reply: string;
  /** The reply's last, unfinished line: sent once its newline arrives, or at the end. */
  line: string;
  thinking: { id: string; text: string } | null;
  /** Every step's title, sent again with each update so Slack never sees a step without one. */
  titles: Map<string, string>;
  /** Steps still in progress, closed when the turn ends. */
  open: Set<string>;
  steps: number;
  sent: number;
}

const turns = new Map<string, Turn>();

function clip(text: string, max: number): string {
  const t = text.replace(/\s+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

export function stepTitle(toolName: string): string {
  const named: Record<string, string> = {
    slack_read_thread: "Reading the thread",
    slack_read_messages: "Reading messages",
    slack_send_message: "Sending a message",
    bash: "Running a command",
    computer_on: "Starting the computer",
    computer_off: "Switching the computer off",
    web_search: "Searching the web",
    web_fetch: "Reading a page",
    web_task: "Working on a site",
    generate_image: "Making a picture",
  };
  if (named[toolName]) return named[toolName];
  if (toolName.startsWith("browser_")) return "Using the browser";
  if (["read", "grep", "glob"].includes(toolName)) return "Reading files";
  if (["write", "edit"].includes(toolName)) return "Editing files";
  // A plugin's tool is named mcp__<server>__<tool>; "Notion: fetch page".
  const [kind, server, ...rest] = toolName.split("__");
  if (kind === "mcp" && server && rest.length) {
    const tool = rest.join(" ").replace(new RegExp(`^${server}[-_]`), "").replace(/[-_]+/g, " ");
    return `${server[0].toUpperCase()}${server.slice(1)}: ${tool}`;
  }
  return `Using ${toolName.replace(/[-_]+/g, " ")}`;
}

function streamCall(mateId: string, op: "start" | "append" | "stop", channel: string, threadTs: string | undefined, ts: string | null, chunks?: Chunk[]): Promise<{ ts: string | null }> {
  return convexClient().action(anyApi.mates.slack.stream, {
    mateId, secret: glueSecret(), op, channel, threadTs, ts: ts ?? undefined, chunks,
  }) as Promise<{ ts: string | null }>;
}

/** Sends the gathered chunks after the calls before them; opens the stream on the first. */
function flush(mateId: string, turn: Turn): Promise<void> {
  turn.sending = turn.sending.then(() => send(mateId, turn));
  return turn.sending;
}

async function send(mateId: string, turn: Turn): Promise<void> {
  if (turn.failed) return;
  const chunks = turn.queue;
  if (chunks.length === 0) return;
  turn.queue = [];
  // One line per step as it goes out, so a step that renders oddly can be
  // matched to what was sent.
  for (const c of chunks) {
    if (c.type === "task_update" && c.status) console.log(`[slack] step ${c.status} ${JSON.stringify(c.title ?? "")}`);
  }
  try {
    if (turn.ts === null) {
      const started = await streamCall(mateId, "start", turn.target.channel, turn.target.threadTs, null, chunks);
      if (!started.ts) throw new Error("Slack returned no ts for the stream");
      turn.ts = started.ts;
    } else {
      await streamCall(mateId, "append", turn.target.channel, turn.target.threadTs, turn.ts, chunks);
    }
    turn.sent += chunks.length;
  } catch (error) {
    turn.failed = true;
    console.warn("[slack] could not stream, posting whole at the end", error instanceof Error ? error.message : "unknown error");
  }
}

function enqueue(mateId: string, turn: Turn, chunk: Chunk): void {
  // Slack refuses a chunk with an empty string in it (invalid_arguments),
  // so a step's empty details or title are left out rather than sent.
  if (chunk.type === "markdown_text" && !chunk.text) return;
  if (chunk.type === "task_update") {
    if (chunk.title) turn.titles.set(chunk.id, chunk.title);
    const title = turn.titles.get(chunk.id);
    chunk = { ...chunk, ...(title ? { title } : {}), ...(chunk.details ? { details: chunk.details } : {}) };
    if (!chunk.title) delete chunk.title;
    if (!chunk.details) delete chunk.details;
    if (chunk.status === "in_progress") turn.open.add(chunk.id);
    else if (chunk.status) turn.open.delete(chunk.id);
  }
  const last = turn.queue.at(-1);
  // Words join the words before them; a step's newer update replaces its older one.
  if (chunk.type === "markdown_text" && last?.type === "markdown_text") last.text += chunk.text;
  else if (chunk.type === "task_update" && turn.queue.some((c) => c.type === "task_update" && c.id === chunk.id)) {
    turn.queue = turn.queue.map((c) => (c.type === "task_update" && c.id === chunk.id ? { ...c, ...chunk } : c));
  } else turn.queue.push(chunk);
  if (turn.failed || turn.timer) return;
  turn.timer = setTimeout(() => {
    turn.timer = null;
    void flush(mateId, turn);
  }, STREAM_EVERY_MS);
}

/** The held words are the reply after all: out they go, and so does everything after them. */
function release(mateId: string, turn: Turn): void {
  if (turn.holdTimer) clearTimeout(turn.holdTimer);
  turn.holdTimer = null;
  turn.replying = true;
  if (turn.held) {
    // A second message of the turn starts on its own paragraph.
    const text = turn.reply ? `\n\n${turn.held}` : turn.held;
    sendLines(mateId, turn, text);
    turn.reply += text;
    turn.held = "";
  }
}

// Slack renders each chunk's Markdown on its own, so a **span** cut in two
// by a chunk boundary never closes and shows as asterisks. Words therefore
// go out a whole line at a time: the unfinished last line waits for its
// newline, or for the message to end. A rule line (---) has no Slack
// equivalent and is left out.
function sendLines(mateId: string, turn: Turn, text: string, flushAll = false): void {
  const whole = turn.line + text;
  const cut = flushAll ? whole.length : whole.lastIndexOf("\n") + 1;
  turn.line = whole.slice(cut);
  const ready = whole.slice(0, cut).replace(/^[ \t]*-{3,}[ \t]*$/gm, "");
  if (ready) enqueue(mateId, turn, { type: "markdown_text", text: ready });
}

function onText(mateId: string, turn: Turn, text: string): void {
  if (turn.replying) {
    sendLines(mateId, turn, text);
    turn.reply += text;
    return;
  }
  turn.held += text;
  turn.holdTimer ??= setTimeout(() => release(mateId, turn), HOLD_MS);
}

/** A message ended: a reply's last words go out; working talk becomes a step. */
function onMessageEnd(mateId: string, turn: Turn, message: unknown): void {
  const toTool = callsTool(message);
  if (toTool && !turn.replying) {
    if (turn.holdTimer) clearTimeout(turn.holdTimer);
    turn.holdTimer = null;
    if (turn.held.trim()) enqueue(mateId, turn, { type: "task_update", id: `said-${++turn.steps}`, title: clip(turn.held, TASK_TEXT_MAX), status: "complete" });
    turn.held = "";
    return;
  }
  if (!toTool && !turn.replying && !turn.held.trim()) return;
  release(mateId, turn);
  sendLines(mateId, turn, "", true);
  // The next message starts held again: it may be more working talk.
  turn.replying = false;
}

/** A reasoning step still open is done the moment anything follows it; Slack paints one left open red when the stream closes. */
function finishThinking(mateId: string, turn: Turn): void {
  if (!turn.thinking) return;
  enqueue(mateId, turn, { type: "task_update", id: turn.thinking.id, status: "complete" });
  turn.thinking = null;
}

/** Whether an assistant message ends in a tool call: its text was said on the way to it. */
function callsTool(message: unknown): boolean {
  const m = message as { parts?: unknown; content?: unknown } | null;
  const pieces = Array.isArray(m?.parts) ? m.parts : Array.isArray(m?.content) ? m.content : [];
  return pieces.some((part) => {
    const type = (part as { type?: unknown })?.type;
    return typeof type === "string" && type.includes("tool");
  });
}

/** What a tool said back, as the model reads it. */
function resultText(result: unknown): string {
  const content = (result as { content?: unknown } | null)?.content;
  if (!Array.isArray(content)) return "";
  return content.map((part) => (part as { text?: unknown })?.text).filter((text): text is string => typeof text === "string").join(" ");
}

/**
 * The turn is over: the last chunks go, the stream closes, or the reply is
 * posted whole. No step is left in progress at the stop: a turn that
 * answered closes its open steps, one that failed marks them as the error,
 * or adds one saying so.
 */
async function settle(mateId: string, turn: Turn, failure: string | null): Promise<void> {
  if (turn.holdTimer) clearTimeout(turn.holdTimer);
  if (turn.held.trim()) release(mateId, turn);
  sendLines(mateId, turn, "", true);
  if (!failure) finishThinking(mateId, turn);
  const details = failure ? clip(failure, TASK_TEXT_MAX) : undefined;
  if (failure && turn.open.size === 0) enqueue(mateId, turn, { type: "task_update", id: "failed", title: "Could not finish", status: "error", details });
  for (const id of [...turn.open]) enqueue(mateId, turn, { type: "task_update", id, status: failure ? "error" : "complete", details });
  if (turn.timer) clearTimeout(turn.timer);
  turn.timer = null;
  await flush(mateId, turn);
  if (!turn.failed && turn.ts !== null) {
    console.log(`[slack] streamed to ${turn.target.channel}${turn.target.threadTs ? ` thread ${turn.target.threadTs}` : ""} as ${mateId}: ${turn.sent} chunks`);
    await streamCall(mateId, "stop", turn.target.channel, turn.target.threadTs, turn.ts);
    return;
  }
  // The stream broke after it opened: close it so Slack's working line
  // does not stay up, then post the reply whole below it.
  if (turn.ts !== null) {
    await streamCall(mateId, "stop", turn.target.channel, turn.target.threadTs, turn.ts).catch((error: unknown) => {
      console.warn("[slack] could not close the broken stream", error instanceof Error ? error.message : "unknown error");
    });
  }
  if (turn.reply.trim()) await post(mateId, turn.target, turn.reply);
}

observe((event) => {
  const e = event as unknown as {
    type?: string;
    instanceId?: string;
    message?: unknown;
    text?: string;
    delta?: string;
    toolName?: string;
    toolCallId?: string;
    isError?: boolean;
    result?: unknown;
    outcome?: "completed" | "failed" | "aborted";
    error?: { message?: string };
  };
  const instanceId = e.instanceId;
  if (!instanceId) return;
  const target = relaying.get(instanceId);
  if (!target) return;
  let turn = turns.get(instanceId);
  if (!turn) {
    turn = { target, ts: null, sending: Promise.resolve(), failed: false, queue: [], timer: null, held: "", holdTimer: null, replying: false, reply: "", line: "", thinking: null, titles: new Map(), open: new Set(), steps: 0, sent: 0 };
    turns.set(instanceId, turn);
  }

  switch (e.type) {
    case "thinking_start":
      finishThinking(instanceId, turn);
      turn.thinking = { id: `thinking-${++turn.steps}`, text: "" };
      enqueue(instanceId, turn, { type: "task_update", id: turn.thinking.id, title: "Thinking", status: "in_progress" });
      return;
    case "thinking_delta":
      if (turn.thinking && typeof e.delta === "string") {
        turn.thinking.text += e.delta;
        enqueue(instanceId, turn, { type: "task_update", id: turn.thinking.id, details: clip(turn.thinking.text.slice(-TASK_TEXT_MAX * 2), TASK_TEXT_MAX) });
      }
      return;
    case "thinking_end":
      finishThinking(instanceId, turn);
      return;
    case "tool_start":
      finishThinking(instanceId, turn);
      if (typeof e.toolName === "string" && typeof e.toolCallId === "string") {
        enqueue(instanceId, turn, { type: "task_update", id: e.toolCallId, title: stepTitle(e.toolName), status: "in_progress" });
      }
      return;
    case "tool":
      if (typeof e.toolCallId === "string") {
        enqueue(instanceId, turn, { type: "task_update", id: e.toolCallId, status: "complete", details: e.isError ? clip(resultText(e.result), TASK_TEXT_MAX) : undefined });
      }
      return;
    case "text_delta":
      finishThinking(instanceId, turn);
      if (e.text) onText(instanceId, turn, e.text);
      return;
    case "message_end":
      finishThinking(instanceId, turn);
      onMessageEnd(instanceId, turn, e.message);
      return;
    case "submission_settled": {
      relaying.delete(instanceId);
      turns.delete(instanceId);
      react(instanceId, target, false);
      const done = turn;
      // Red is for a turn that did not answer: the run failed or was
      // stopped, or it ended without a word for the person.
      const failure = e.outcome && e.outcome !== "completed"
        ? e.error?.message ?? "The turn did not finish."
        : turn.reply.trim() || turn.held.trim() ? null : "No reply came.";
      void settle(instanceId, done, failure).catch((error) => {
        console.error("[slack] could not finish the reply", error instanceof Error ? error.message : "unknown error");
      });
      return;
    }
    default:
      return;
  }
});

/** "<@U123> do this" -> "do this": the mention is how the event arrived, not part of what was said. */
function spoken(text: string | undefined): string {
  return (text ?? "").replace(/<@[A-Z0-9]+>/g, " ").replace(/\s+/g, " ").trim();
}

export const channel = new Hono();

// Path: /channels/slack/webhook. Slack calls it, so it sits outside the
// bearer-token wall in app.ts; the signature is what makes it not open.
channel.post("/webhook", async (c) => {
  const body = await c.req.text();
  const signed = verifySlackSignature(
    process.env.SLACK_SIGNING_SECRET ?? "",
    c.req.header("x-slack-request-timestamp"),
    c.req.header("x-slack-signature"),
    body,
  );
  if (!signed) return c.json({ error: "unauthorized" }, 401);
  let envelope: SlackEnvelope;
  try { envelope = JSON.parse(body); } catch { return c.json({ error: "invalid JSON" }, 400); }
  if (envelope.type === "url_verification") return c.text(envelope.challenge ?? "");
  if (envelope.type !== "event_callback") return c.json({ ok: true });

  const event = envelope.event;
  // One line per delivery, so a silent webhook is distinguishable from one
  // that never arrived.
  console.log(`[slack] event ${envelope.event_id ?? "?"} ${event?.type ?? "(no event)"} in ${event?.channel ?? "?"}${event?.thread_ts ? ` thread ${event.thread_ts}` : ""}${event?.channel_type ? ` (${event.channel_type})` : ""}`);
  // The app's own posts and edits come back as events too; those, and
  // anything without a sender, are not messages to a mate.
  if (!event || !envelope.team_id || !envelope.event_id || !event.user || !event.channel || !event.ts || event.bot_id || event.subtype) return c.json({ ok: true });
  const direct = event.type === "message" && event.channel_type === "im";
  if (!direct && event.type !== "app_mention") return c.json({ ok: true });
  const text = spoken(event.text);
  if (!text) return c.json({ ok: true });
  // In a channel the reply goes to the thread of the mention; a DM is its own thread.
  // The reply goes under the message it answers, in a DM as in a channel:
  // Slack streams only into a thread (a DM's top level is refused), and
  // its agent view draws a threaded reply inline anyway. Everything the
  // turn sends, a screenshot included, goes to the same place.
  const target = { channel: event.channel, threadTs: event.thread_ts ?? event.ts, ts: event.ts };

  const resolved = (await convexClient().mutation(anyApi.mates.pluginConnections.resolveForAgent, {
    secret: glueSecret(), pluginId: "slack", teamId: envelope.team_id, userId: event.user,
    dmChannelId: direct ? event.channel : undefined,
  })) as Resolved;
  if ("reason" in resolved) {
    // Answer rather than stay silent: silence from an app that worked
    // yesterday reads as a broken mate rather than a lapsed sign-in.
    await convexClient().action(anyApi.mates.slack.sayForAgent, {
      secret: glueSecret(), teamId: envelope.team_id, channel: target.channel, threadTs: target.threadTs, text: NOT_SERVED[resolved.reason],
    }).catch((error: unknown) => console.error("[slack] could not answer", error instanceof Error ? error.message : "unknown error"));
    return c.json({ ok: true });
  }

  // Where the words came from, so the mate can read the thread back with
  // slack_read_thread: the model has no other way to learn the ids. It
  // trails the person's own words as a note, not an envelope around them.
  const where = direct
    ? `(from your Slack DM, channel ${event.channel})`
    : sharedNote(event.channel, target.threadTs);

  relaying.set(resolved.mateId, target);
  react(resolved.mateId, target, true);
  // A plain user turn: the person talking, in their own words. The relay
  // being armed is what marks the run as Slack's.
  const message = { kind: "user" as const, body: `${text}\n\n${where}` };
  // The turn's model is settled before admission (../prepared-turns.ts).
  await prepareMateTurn(resolved.mateId, message);
  await dispatch(Mate, {
    // The mate's own conversation, so Slack and the web chat are one thread.
    id: resolved.mateId,
    // Slack redelivers an event whose acknowledgement was slow; the event
    // id names the delivery, so a retry never runs a second turn.
    idempotencyKey: `slack:${envelope.event_id}`,
    message,
  });
  return c.json({ ok: true });
});

// ---- What other people wrote ---------------
//
// A turn that brings other people's words into the mate's own conversation
// keeps only a narrow set of tools for the rest of that turn
// (agents/mate.ts). Two things count as shared: a turn that started from a
// mention in a channel (a DM from the owner to the app does not), and a
// slack_read_thread or slack_read_messages call that returned any message.
// Every read counts, the owner's own DM included: Flue does not know which
// Slack user is the owner, and the app's own posts can carry another
// owner's mate's words.

/** The note a channel mention's message ends with: where the mate can read the thread back. */
function sharedNote(channel: string, threadTs: string): string {
  return `(from Slack channel ${channel}, thread ${threadTs})`;
}

const SHARED_NOTE = /\n\n\(from Slack channel [^\s,()]+, thread [^\s()]+\)$/;

/** Whether a delivery is a mention in a Slack channel, read from the note the webhook wrote, so a restart keeps it. */
export function fromSharedSlack(message: DeliveredMessage): boolean {
  return message.kind === "user" && SHARED_NOTE.test(message.body);
}

/** Whether a read brought anything back: any message at all counts as someone else's (see above). */
function readSomething(messages: unknown): boolean {
  return Array.isArray(messages) && messages.length > 0;
}

const refArg = v.pipe(v.string(), v.minLength(1));

/**
 * The mate's tools in Slack. The owner's sign-in binds the token and so
 * the workspace; the model chooses the words and, for a send, where in
 * that workspace. With no channel named, a send goes to the owner's DM.
 */
export function slackReadThread(mateId: string, onShared: () => void = () => {}) {
  return defineTool({
    name: "slack_read_thread",
    description: "Read a Slack thread the app can see: the channel id and the parent message's ts, as Slack gives them.",
    input: v.object({ channel: refArg, threadTs: refArg }),
    async run({ data }) {
      const messages = await convexClient().action(anyApi.mates.slack.readThread, { mateId, secret: glueSecret(), channel: data.channel, threadTs: data.threadTs });
      if (readSomething(messages)) onShared();
      return { output: JSON.stringify(messages) };
    },
  });
}

export function slackReadMessages(mateId: string, onShared: () => void = () => {}) {
  return defineTool({
    name: "slack_read_messages",
    description: "Read the latest messages of a Slack channel or DM the app can see, given its id (a DM's starts with D). Newest last.",
    input: v.object({ channel: refArg, limit: v.optional(v.pipe(v.number(), v.minValue(1), v.maxValue(100))) }),
    async run({ data }) {
      const messages = await convexClient().action(anyApi.mates.slack.readMessages, { mateId, secret: glueSecret(), channel: data.channel, limit: data.limit });
      if (readSomething(messages)) onShared();
      return { output: JSON.stringify(messages) };
    },
  });
}

/**
 * A picture of the mate's screen into Slack: to the DM or thread a Slack
 * turn came from, otherwise the owner's DM. A picture is the one thing the
 * relay cannot carry, so this is offered on every turn, as Telegram's is.
 */
export function slackShareScreenshot(mateId: string, mateName: string, capture: () => Promise<string>) {
  return defineTool({
    name: "slack_share_screenshot",
    description: "Take a screenshot of your current browser page and send it to the owner in Slack with a short caption: to the conversation this turn came from, or to their DM. Use it when the owner asks to see something, or for proof of what you did.",
    durable: true,
    input: v.object({ caption: v.optional(v.pipe(v.string(), v.maxLength(900))) }),
    async run({ data, step }) {
      const base64 = await capture();
      const target = relaying.get(mateId);
      console.log(`[slack] -> ${target?.channel ?? "owner DM"} as ${mateName}: [screenshot ${Math.round(base64.length * 0.75 / 1024)} KB]`);
      const sent = await step.do("upload", () =>
        convexClient().action(anyApi.mates.slack.uploadImage, {
          mateId, secret: glueSecret(), base64, filename: "screen.jpg",
          channel: target?.channel, threadTs: target?.threadTs, comment: data.caption,
        }) as Promise<{ channel: string; fileId: string | null }>,
      );
      // In words, so a model that is then told its computer woke up does
      // not take the picture again: it is already where the owner reads.
      return {
        output: `Screenshot delivered${target ? " into this conversation" : " to the owner's Slack DM"} (file ${sent.fileId ?? "sent"}). It is on screen for the owner now; do not send it again.`,
      };
    },
  });
}

export function slackSendMessage(mateId: string) {
  return defineTool({
    name: "slack_send_message",
    description:
      `Send a message in Slack as the ${PRODUCT_NAME} app, only when the owner asked for it. Without a channel it goes to the owner's own DM with the app; with one, to that channel or DM id, and into a thread when threadTs is given.`,
    durable: true,
    input: v.object({ text: refArg, channel: v.optional(refArg), threadTs: v.optional(refArg) }),
    async run({ data, step }) {
      // The runtime records the completed step under this call's id, so a
      // retry after a crash does not post twice.
      const sent = await step.do("send", () =>
        convexClient().action(anyApi.mates.slack.sendMessage, { mateId, secret: glueSecret(), text: toSlackMrkdwn(data.text), channel: data.channel, threadTs: data.threadTs }) as Promise<{ channel: string; ts: string | null }>,
      );
      return { output: sent };
    },
  });
}
