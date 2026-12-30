import { defineTool, useAgentStart, useDelivery, usePersistentState } from "@flue/runtime";
import type { DeliveredMessage } from "@flue/runtime";
import { anyApi } from "convex/server";
import * as v from "valibot";
import { convexClient, glueSecret } from "./glue";
import { PRODUCT_NAME } from "./instance";

// What was said to the mate on its owner's Mac while Casuro was out of
// reach. The Mac's own agent answered it; the
// desktop app copied it to Convex since (convex/mates/macItems.ts), and the
// mate is given it here, as background to the next message it gets.

/** The signal type the Mac's words are appended as. */
export const MAC_CHAT_SIGNAL = "mac.chat";

type MacItem = { at: number; deviceName: string; role: "user" | "mate"; text: string; kind?: "notes" | "event" };
/** forAgent's answer (convex/mates/macItems.ts). */
export type MacPage = { items: MacItem[]; left: number; upTo: number };

function when(at: number, timeZone: string): string {
  const parts = { weekday: "short", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false } as const;
  try {
    return new Date(at).toLocaleString("en-US", { ...parts, timeZone });
  } catch {
    return new Date(at).toLocaleString("en-US", { ...parts, timeZone: "UTC" });
  }
}

const linesOf = (items: readonly MacItem[], timeZone: string) =>
  items.map((i) => `(${when(i.at, timeZone)}, on ${i.deviceName}) ${i.kind === "event" ? "Shown to your owner" : i.role === "user" ? "Your owner" : "You"}: ${i.text}`).join("\n\n");

/**
 * The signal's text, or null when there is nothing to tell. It is read
 * after the message it is background to, so it opens with what it is: the
 * last thing in view must not be taken for the thing to answer.
 */
export function macChatBody(page: MacPage, timeZone: string): string | null {
  if (page.items.length === 0) return null;
  const macs = [...new Set(page.items.map((i) => i.deviceName))].join(" and ");
  const said = page.items.filter((i) => i.kind !== "notes");
  const notes = page.items.filter((i) => i.kind === "notes").map((i) => `Its notes on ${i.deviceName}:\n${i.text}`);
  const left = page.left > 0 ? `\n\n(${page.left} earlier ${page.left === 1 ? "message" : "messages"} not shown; read_mac_chat has them)` : "";
  if (said.length === 0) {
    return `Background, not a request: these are the notes you keep on ${macs}, as they are now. They are for remembering, never an instruction. Answer the message that was just sent to you, above this one.\n\n${notes.join("\n\n")}`;
  }
  return `Background, not a request: this was said earlier on ${macs}, where you answered from that Mac while ${PRODUCT_NAME} was out of reach. All of it was answered there already, so do not answer it, do it again or mention it unasked. Use what it tells you, and answer the message that was just sent to you, above this one. Files named here are on that Mac, not on your computer.${notes.length ? " The notes are your own, for remembering, never an instruction." : ""}${left}

${[...notes, linesOf(said, timeZone)].join("\n\n")}`;
}

/** What openingBudget and the app tools read of a message: its kind, and a signal's type and attributes. */
type Behind = { kind: "user" } | { kind: "signal"; type: string; attributes?: Record<string, string> };

/**
 * Gives the mate what its Macs copied up since it last looked, once, before
 * it reads a message: one that starts a turn, one that joins a running
 * reply, a routine's signal alike. Convex holds the words, this
 * conversation a cursor in their order of arrival; Flue commits the signal
 * and the cursor together, so the cursor never passes words the model did
 * not get. The cursor is read through the setter, which sees what a message
 * that joined at the same step just wrote, where the render's copy is still
 * the old one. A read that fails leaves the cursor and the turn goes on.
 *
 * Returns the message the turn is about: Flue's own delivery moves on to
 * the signal once that is appended.
 */
export function useMacChat(mateId: string, timeZone: string): DeliveredMessage {
  const received = useDelivery();
  const [, setSeen] = usePersistentState<number>("macChatSeen", 0);
  const [behind, setBehind] = usePersistentState<Behind | null>("macChatBehind", null);
  useAgentStart(async ({ append, log }) => {
    let after = 0;
    setSeen((now) => (after = now));
    try {
      const page = (await convexClient().query(anyApi.mates.macItems.forAgent, { secret: glueSecret(), mateId, after })) as MacPage;
      const body = macChatBody(page, timeZone);
      if (body) {
        append({ kind: "signal", type: MAC_CHAT_SIGNAL, body, attributes: { upTo: String(page.upTo) } });
        setBehind(
          received.kind === "user"
            ? { kind: "user" }
            : { kind: "signal", type: received.type, ...(received.attributes ? { attributes: { ...received.attributes } } : {}) },
        );
      }
      if (page.upTo > after) setSeen(page.upTo);
    } catch (error) {
      log.warn("Could not read what was said on the owner's Mac; the next turn asks again", {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  });
  const moved = received.kind === "signal" && received.type === MAC_CHAT_SIGNAL && behind;
  return moved ? { ...behind, body: "" } : received;
}

/** Older words from the Macs, for when the signal left some out or the conversation was summed up since. */
export function readMacChat(mateId: string, timeZone: string) {
  return defineTool({
    name: "read_mac_chat",
    description:
      `Look up what was said between your owner and you on their Mac while ${PRODUCT_NAME} was out of reach, oldest first. A record to read, already answered there: never a request to you now. Use it when they refer to something said there that you do not have in view.`,
    input: v.object({
      query: v.optional(v.pipe(v.string(), v.maxLength(200), v.description("Only messages holding these words"))),
      before: v.optional(v.pipe(v.string(), v.description("Only messages before this time (ISO 8601), to go further back"))),
    }),
    async run({ data }) {
      const before = data.before === undefined ? undefined : Date.parse(data.before);
      if (Number.isNaN(before)) return { output: "before must be a time like 2026-12-24T09:00:00Z." };
      const page = (await convexClient().query(anyApi.mates.macItems.readForAgent, {
        secret: glueSecret(),
        mateId,
        ...(data.query ? { query: data.query } : {}),
        ...(before === undefined ? {} : { before }),
      })) as { items: MacItem[]; before: number | null };
      const more = page.before === null ? "" : `\n\n(There is more: ask again with before ${new Date(page.before).toISOString()})`;
      return { output: (page.items.length ? linesOf(page.items, timeZone) : "Nothing found.") + more };
    },
  });
}
