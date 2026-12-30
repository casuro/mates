import { useSyncExternalStore } from "react";
import type { Item } from "./types";

/** The message that the next one answers. `who`: the mate's name. */
export type Reply = NonNullable<Item["reply"]> & { who: string };

// One for each chat, kept beside its draft (Prompt.tsx).
const replies = new Map<string, Reply>(), heard = new Set<() => void>();
const listen = (f: () => void) => { heard.add(f); return () => { heard.delete(f); }; };
export const replyOf = (chat: string) => replies.get(chat) ?? null;
export function replyTo(chat: string, reply: Reply | null) { if (reply) replies.set(chat, reply); else if (!replies.delete(chat)) return; heard.forEach((f) => f()); }
export const useReply = (chat: string) => useSyncExternalStore(listen, () => replyOf(chat));

/** Asks the chat that `from` is in to bring a message into view (Chat.tsx): this one, or the one that `by` answers, whose id is not known until it has been read. */
export type Sought = { id: string; by?: string };
export const reveal = (from: Element, sought: Sought) => from.closest("[data-chat]")?.dispatchEvent(new CustomEvent("reveal", { detail: sought }));
