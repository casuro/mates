import { defineTool, dispatch, observe, type DeliveredMessage } from "@flue/runtime";
import { createTelegramChannel } from "@flue/telegram";
import { Api, InputFile } from "grammy";
import type { Message } from "grammy/types";
import { anyApi } from "convex/server";
import * as v from "valibot";
import { convexClient, glueSecret } from "../glue";
import { Mate, prepareMateTurn } from "../agents/mate";
import { assistantText, relayOnce } from "./relay";
import { toTelegramHtml } from "./telegram-format";
import { PRODUCT_NAME } from "../instance";

// Telegram as a way into a person's mates. The chat belongs to the person
// (convex/mates/telegram.ts), and a row of buttons under the keyboard says
// which mate is listening, so having several assistants costs no setup: one
// link, then a tap to switch.
//
// A message continues that mate's own flue conversation - a mate's
// conversation id IS its mates._id - so Telegram and the mate's page in
// Casuro are one thread with one memory.
//
// Flue owns verified ingress: it checks the secret header Telegram echoes,
// parses the Update, and calls the handler below. Outbound is ours,
// through grammY.

export const client = new Api(process.env.TELEGRAM_BOT_TOKEN ?? "");

interface MateButton {
  mateId: string;
  name: string;
  canSee?: boolean;
}

/** "/start ABC123" -> "ABC123"; anything else -> null. */
function startCode(text: string | undefined): string | null {
  if (!text) return null;
  const match = /^\/start(?:@\w+)?\s+(\S+)/.exec(text.trim());
  return match ? match[1] : null;
}

function isCommand(text: string | undefined, name: string): boolean {
  if (!text) return false;
  return new RegExp(`^/${name}(?:@\\w+)?\\s*$`).test(text.trim());
}

/** Telegram's own cap on what a mate may download this way. */
const MAX_PHOTO_BYTES = 20 * 1024 * 1024;

interface ImageAttachment {
  type: "image";
  data: string;
  mimeType: string;
  filename?: string;
}

/**
 * The photo on a message, as an attachment the agent can see. Telegram
 * sends a photo as several sizes, smallest first; the last is the one
 * worth looking at. A document that is an image counts too, since that is
 * how a phone sends a screenshot "as a file".
 */
async function photoAttachment(message: Message): Promise<ImageAttachment | null> {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) return null;

  let fileId: string | undefined;
  let mimeType = "image/jpeg";
  let filename: string | undefined;
  if (message.photo?.length) {
    fileId = message.photo[message.photo.length - 1].file_id;
  } else if (message.document?.mime_type?.startsWith("image/")) {
    fileId = message.document.file_id;
    mimeType = message.document.mime_type;
    filename = message.document.file_name;
  }
  if (!fileId) return null;

  try {
    const file = await client.getFile(fileId);
    if (!file.file_path) return null;
    if ((file.file_size ?? 0) > MAX_PHOTO_BYTES) return null;
    // "bot<token>" is Telegram's own URL scheme, not our word for a mate.
    const res = await fetch(`https://api.telegram.org/file/bot${token}/${file.file_path}`);
    if (!res.ok) return null;
    const bytes = Buffer.from(await res.arrayBuffer());
    return { type: "image", data: bytes.toString("base64"), mimeType, filename };
  } catch {
    return null;
  }
}

/** Whether a Telegram-started run is in flight for this instance. */
export function isRelaying(instanceId: string): boolean {
  return relaying.has(instanceId);
}

// Message text, or a short placeholder describing a media-only message.
function messageBody(message: Message): string {
  if (message.text !== undefined) return message.text;
  if (message.caption !== undefined) return message.caption;
  if (message.photo) return "[photo message]";
  if (message.video) return "[video message]";
  if (message.voice) return "[voice message]";
  if (message.document) return "[document message]";
  if (message.sticker) return "[sticker message]";
  return "[non-text message]";
}

/**
 * The persistent row of mate names. Tapping one sends its name as an
 * ordinary message, which the handler reads as a switch - no commands for
 * someone to learn, and the bar stays put between messages.
 */
function keyboard(mates: MateButton[]) {
  if (mates.length < 2) return undefined;
  const rows: { text: string }[][] = [];
  for (let i = 0; i < mates.length; i += 2) {
    rows.push(mates.slice(i, i + 2).map((b) => ({ text: b.name })));
  }
  return {
    keyboard: rows,
    resize_keyboard: true,
    is_persistent: true,
    input_field_placeholder: "Message, or tap a name to switch",
  };
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

// Telegram shows "typing..." for five seconds per nudge, and a mate that
// browses can take much longer than that, so the nudge repeats until the
// reply goes out. The map is process-local, which is right here because
// the channel and the agents run in one server; a split would need the
// mate to stop its own typing instead.
const typing = new Map<number, ReturnType<typeof setInterval>>();

const TYPING_EVERY_MS = 4_500;
const TYPING_GIVE_UP_MS = 3 * 60_000;

export function stopTyping(chatId: number): void {
  const handle = typing.get(chatId);
  if (!handle) return;
  clearInterval(handle);
  typing.delete(chatId);
}

function startTyping(chatId: number): void {
  stopTyping(chatId);
  const nudge = () => {
    void client.sendChatAction(chatId, "typing").catch(() => undefined);
  };
  nudge();
  const handle = setInterval(() => {
    nudge();
  }, TYPING_EVERY_MS);
  typing.set(chatId, handle);
  // A run that dies without answering must not leave the chat typing
  // forever.
  setTimeout(() => stopTyping(chatId), TYPING_GIVE_UP_MS);
}

// While a Telegram message is being worked on, the mate's own messages are
// relayed to that chat as it writes them, so the owner watches the work the
// way they would on the mate's page instead of waiting in silence for a
// summary. Keyed by instance id, which for a mate IS its mates._id.
const relaying = new Map<
  string,
  { chatId: number; mateName: string }
>();

observe((event) => {
  const e = event as unknown as {
    type?: string;
    instanceId?: string;
    submissionId?: string;
    turnId?: string;
    message?: unknown;
  };
  const instanceId = e.instanceId;
  if (!instanceId) return;
  const target = relaying.get(instanceId);
  if (!target) return;

  if (e.type === "submission_settled") {
    relaying.delete(instanceId);
    stopTyping(target.chatId);
    return;
  }
  if (e.type !== "message_end") return;

  relayTelegramMessage(instanceId, target, e);
});

export function relayTelegramMessage(
  instanceId: string,
  target: { chatId: number; mateName: string },
  e: { message?: unknown; submissionId?: string; turnId?: string },
): void {
  const text = assistantText(e.message);
  if (!text) return;
  relayOnce(e, () => sendToLinkedMate(target.chatId, instanceId, target.mateName, text), (error) => {
    console.error("[telegram] could not relay message", error instanceof Error ? error.name : "unknown error");
  });
}

/** Telegram's hard limit on one message. */
const MAX_MESSAGE = 4096;


/**
 * Splits text that carries Telegram HTML tags to fit a message. A cut is moved
 * back to before the nearest open tag, so no part ever starts or ends inside
 * a <b>, <i>, <code>, <s> or <pre> pair - Telegram rejects an unbalanced
 * part outright rather than showing it plain.
 */
export function chunkHtml(html: string, size: number): string[] {
  if (html.length <= size) return [html];
  const parts: string[] = [];
  let rest = html;
  while (rest.length > size) {
    const window = rest.slice(0, size);
    let cut = Math.max(window.lastIndexOf("\n"), window.lastIndexOf(" "));
    if (cut <= size * 0.6) cut = size;
    // Prefer to cut before any tag pair still open at the cut point.
    let head = rest.slice(0, cut);
    let open = openTags(head);
    if (open.length) {
      const lastOpen = head.lastIndexOf("<");
      // Only back out if that leaves a real part behind; a span longer than
      // a whole message cannot be avoided and is closed and reopened instead.
      if (lastOpen > size * 0.3) {
        cut = lastOpen;
        head = rest.slice(0, cut);
        open = openTags(head);
      }
    }
    // Close what is still open at the end of this part, reopen it at the
    // start of the next, so every part Telegram receives is balanced.
    const closers = [...open].reverse().map((t) => `</${t}>`).join("");
    const reopeners = open.map((t) => `<${t}>`).join("");
    parts.push(head.trimEnd() + closers);
    rest = reopeners + rest.slice(cut).trimStart();
  }
  if (rest) parts.push(rest);
  return parts;
}

/** The tag names open (unclosed) at the end of a run of Telegram HTML. */
function openTags(html: string): string[] {
  const stack: string[] = [];
  for (const m of html.matchAll(/<(\/?)(b|i|code|s|pre)>/g)) {
    if (m[1]) {
      if (stack[stack.length - 1] === m[2]) stack.pop();
    } else stack.push(m[2]);
  }
  return stack;
}

/**
 * Say something as a mate: signed with its name and split to fit.
 */
export async function send(
  chatId: number,
  mateName: string,
  text: string,
  mates?: MateButton[],
  durable?: (name: string, sendPart: () => Promise<number>) => Promise<number>,
): Promise<number> {
  console.log(`[telegram] -> chat ${chatId} as ${mateName}: ${text.length} characters`);
  let last: number | null = null;
  // Formatted once, up front, so a chunk boundary can be placed with the
  // tags in view: a <b> split from its </b> would get that part rejected.
  const html = toTelegramHtml(text);
  const replyMarkup = mates ? keyboard(mates) : undefined;
  for (const [i, part] of chunkHtml(html, MAX_MESSAGE - 120).entries()) {
    const sendPart = async () => (await client.sendMessage(
      chatId,
      // Signed once, on the first part: the owner may have switched mates
      // since, and an unlabelled answer reads as if it came from whoever
      // they are talking to now.
      i === 0 ? `<b>${escapeHtml(mateName)}</b>\n${part}` : part,
      {
        parse_mode: "HTML",
        ...(i === 0 && replyMarkup ? { reply_markup: replyMarkup } : {}),
      },
    )).message_id;
    last = durable ? await durable(`send-${i}`, sendPart) : await sendPart();
  }
  return last!;
}

async function linkedChat(chatId: number, mateId: string): Promise<{ mates: MateButton[] }> {
  const chat = (await convexClient().query(anyApi.mates.telegram.resolveForAgent, {
    secret: glueSecret(),
    chatId,
  })) as { mates: MateButton[] } | null;
  if (!chat?.mates.some((mate) => mate.mateId === mateId)) {
    throw new Error("Telegram chat is no longer linked to this mate");
  }
  return chat;
}

async function sendToLinkedMate(chatId: number, mateId: string, mateName: string, text: string, durable?: (name: string, sendPart: () => Promise<number>) => Promise<number>): Promise<number> {
  const chat = await linkedChat(chatId, mateId);
  return send(chatId, mateName, text, chat.mates, durable);
}

async function say(
  chatId: number,
  text: string,
  mates?: MateButton[],
): Promise<void> {
  try {
    await client.sendMessage(chatId, text, {
      ...(mates ? { reply_markup: keyboard(mates) } : {}),
    });
  } catch {
    // A chat the mate was blocked from is not worth failing the webhook for:
    // Telegram would only redeliver it.
  }
}

// Telegram is optional. @flue/telegram validates the secret token against
// /^[A-Za-z0-9_-]{1,256}$/ at construction, so an unset variable with a ""
// fallback is not a quiet default - it throws, and because this runs at
// module load it takes the whole agent server down with it. An unconfigured
// integration must cost nothing, so the channel is only built when there is
// a token to build it with, and app.ts mounts the route only if it exists.
const secretToken = process.env.TELEGRAM_WEBHOOK_SECRET_TOKEN;

export const channel = !secretToken
  ? null
  : createTelegramChannel({
    secretToken,

    // Path: /channels/telegram/webhook
    async webhook({ update }): Promise<undefined> {
      const incoming = update.message ?? update.business_message;
      // One line per delivery, so a silent webhook is distinguishable from
      // one that never arrived.
      console.log(
        `[telegram] update ${update.update_id}` +
          (incoming
            ? ` chat ${incoming.chat.id} message ${incoming.message_id}`
            : " (no message)"),
      );
      if (!incoming) return undefined;

      // A group member must never gain access to the owner's mate through
      // a link code posted in that group (or through a legacy group link).
      if (incoming.chat.type !== "private") return undefined;

      const chatId = incoming.chat.id;
      const text = incoming.text ?? incoming.caption;
      const convex = convexClient();

      // A code spends itself once and binds this chat to the person it was
      // issued to. Everything else needs the chat to be bound already.
      const code = startCode(text);
      if (code) {
        const result = (await convex.mutation(anyApi.mates.telegram.linkForAgent, {
          secret: glueSecret(),
          code,
          chatId,
        })) as
          | { ok: true; mateId: string | null; mateName: string | null; mates: MateButton[] }
          | { ok: false; reason: "unknown" | "used" | "expired" };

        if (!result.ok) {
          await say(
            chatId,
            result.reason === "expired"
              ? `That link has expired. Start a new one from ${PRODUCT_NAME}.`
              : result.reason === "used"
                ? `That link was already used. Start a new one from ${PRODUCT_NAME}.`
                : `That link is not one of ours. Start one from ${PRODUCT_NAME}.`,
          );
          return undefined;
        }

        await say(
          chatId,
          result.mateName
            ? result.mates.length > 1
              ? `Linked. You are talking to ${result.mateName}. Tap a name below to switch.`
              : `Linked. You are talking to ${result.mateName}. Say what you need.`
            : `Linked. Make a mate in ${PRODUCT_NAME} and it will show up here.`,
          result.mates,
        );
        return undefined;
      }

      const chat = (await convex.query(anyApi.mates.telegram.resolveForAgent, {
        secret: glueSecret(),
        chatId,
      })) as {
        mateId: string | null;
        mateName: string | null;
        canSee: boolean;
        mates: MateButton[];
        /** Why the owner's wallet cannot pay for a turn (convex/mates/telegram.ts resolveForAgent). */
        blocked?: string;
      } | null;

      if (!chat) {
        // Answer anything, not just /start: silence from a chat that worked
        // yesterday reads as a broken mate rather than as a dropped link.
        await say(
          chatId,
          `This chat is not linked to ${PRODUCT_NAME}. Open ${PRODUCT_NAME}, add the Telegram plugin, and scan the code it shows you.`,
        );
        return undefined;
      }

      // Tapping a button sends that mate's name. Anything longer is a message.
      const tapped = text?.trim();
      if (tapped && chat.mates.some((b) => b.name.trim().toLowerCase() === tapped.toLowerCase())) {
        const switched = (await convex.mutation(anyApi.mates.telegram.switchForAgent, {
          secret: glueSecret(),
          chatId,
          name: tapped,
        })) as { mateId: string; mateName: string; mates: MateButton[] } | null;
        if (switched) {
          await say(chatId, `Now talking to ${switched.mateName}.`, switched.mates);
          return undefined;
        }
      }

      // Asking for the bar back, for a chat that lost it.
      if (isCommand(text, "mates")) {
        await say(
          chatId,
          chat.mates.length > 1
            ? `Tap a name to switch. ${chat.mateName} is listening.`
            : `${chat.mateName ?? "No mate"} is listening.`,
          chat.mates,
        );
        return undefined;
      }

      if (!chat.mateId) {
        await say(chatId, `You have no mates yet. Make one in ${PRODUCT_NAME} and it will show up here.`);
        return undefined;
      }

      // A message is a metered turn: none for a wallet that cannot pay.
      if (chat.blocked) {
        await say(chatId, `${chat.mateName ?? "Your mate"} cannot take messages: ${chat.blocked}. Credits are managed in ${PRODUCT_NAME} under Settings > Billing.`, chat.mates);
        return undefined;
      }

      // A photo to a mate whose model is text-only would only get a vague
      // apology from the model. Say what is actually wrong, and who can help.
      if ((incoming.photo?.length || incoming.document?.mime_type?.startsWith("image/")) && !chat.canSee) {
        const seeing = chat.mates.filter((b) => b.canSee && b.mateId !== chat.mateId);
        await say(
          chatId,
          `${chat.mateName} cannot see photos: its model is text-only. ` +
            (seeing.length > 0
              ? `Tap ${seeing.map((b) => b.name).join(" or ")} below and send it again, or change ${chat.mateName}'s model in ${PRODUCT_NAME}.`
              : `Change its model in ${PRODUCT_NAME} to one that can, like Claude Sonnet, and send it again.`),
          chat.mates,
        );
        return undefined;
      }

      // Something is happening now, even though the answer is a while away.
      startTyping(chatId);
      // Everything this mate writes while working on it goes to the chat, so
      // the owner watches rather than waits. Cleared when the run settles.
      relaying.set(chat.mateId, {
        chatId,
        mateName: chat.mateName ?? "Mate",
      });

      // Every Telegram message is an ordinary user turn: the person talking,
      // in their own words. It used to arrive as a telegram.message signal,
      // and a signal renders in the model's context as an envelope carrying
      // the chat id and sender - which a model reads as news ABOUT a message
      // ("you got a message from chat 871...") rather than as the message.
      // Photos always took this shape, because only a user turn carries
      // attachments, and they never had the problem. The relay being armed
      // (isRelaying) is what marks the run as Telegram's, not the shape.
      const photo = await photoAttachment(incoming);
      const message: DeliveredMessage = photo
        ? { kind: "user", body: incoming.caption ?? "(photo)", attachments: [photo] }
        : { kind: "user", body: messageBody(incoming) };

      // The turn's model is settled before admission (../prepared-turns.ts).
      await prepareMateTurn(chat.mateId, message);
      await dispatch(Mate, {
        // The mate's own conversation, so Telegram and the web chat are one
        // thread rather than two strangers wearing the same name.
        id: chat.mateId,
        // Telegram redelivers an update whose acknowledgement was slow; the
        // update id names the delivery, so a retry never runs a second turn.
        idempotencyKey: `telegram:${update.update_id}`,
        message,
      });
      return undefined;
    },
  });

/**
 * The mate's way to answer in Telegram. Trusted code binds the chat and the
 * name it signs with; the model only ever chooses the text, so it cannot
 * message anyone else or pose as another mate.
 */
export function postTelegramMessage(chatId: number, mateId: string, mateName: string) {
  return defineTool({
    name: "post_telegram_message",
    description:
      "Send a message to the owner's linked Telegram chat after a routine or other background work.",
    durable: true,
    input: v.object({ text: v.pipe(v.string(), v.minLength(1)) }),
    async run({ data: { text }, step }) {
      // The answer has arrived, so the chat stops saying otherwise.
      stopTyping(chatId);
      // The runtime records the completed tool step under this call's ID.
      // ponytail: a crash between Telegram accepting the send and Flue
      // recording this step can still duplicate a retry.
      const messageId = await sendToLinkedMate(chatId, mateId, mateName, text, (name, sendPart) => step.do(name, sendPart));
      return { output: { messageId } };
    },
  });
}

/**
 * A picture of the mate's screen, sent to the owner's chat. Evidence, when
 * asked for it: the capture is the mate's own browser page, and the chat
 * is bound in trusted code, so the model chooses only the caption.
 */
export function postTelegramScreenshot(
  chatId: number,
  mateId: string,
  mateName: string,
  capture: () => Promise<Buffer>,
) {
  return defineTool({
    name: "share_screenshot",
    description:
      "Take a screenshot of your current browser page and send it to the owner's Telegram chat, with a short caption. Use it when the owner asks to see something, or for proof of what you did.",
    input: v.object({ caption: v.optional(v.pipe(v.string(), v.maxLength(900))) }),
    async run({ data: { caption } }) {
      await linkedChat(chatId, mateId);
      const bytes = await capture();
      console.log(`[telegram] -> chat ${chatId} as ${mateName}: [screenshot ${bytes.length} bytes]`);
      const message = await client.sendPhoto(chatId, new InputFile(bytes, "screen.jpg"), {
        caption: `<b>${escapeHtml(mateName)}</b>` + (caption ? `\n${escapeHtml(caption)}` : ""),
        parse_mode: "HTML",
      });
      return { output: { messageId: message.message_id } };
    },
  });
}
