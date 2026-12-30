// What a voice call reads of a chat (./voice-call.ts).

import type { FlueConversationMessage as ChatMessage } from "@flue/sdk";

const wordsOf = (m: ChatMessage) => m.parts.map((p) => (p.type === "text" ? p.text : "")).join("\n").trim();
const isShown = (m: ChatMessage) => !m.display || m.display === "visible";

/** The end of the chat as text, so a call knows what was being talked about. */
export function chatDigest(messages: readonly ChatMessage[], name: string, max = 3_000): string {
  const lines = messages.filter(isShown).slice(-30).flatMap((m) => {
    const text = wordsOf(m);
    return text && (m.role === "user" || m.role === "assistant") ? [`${m.role === "user" ? "The person" : name}: ${text}`] : [];
  });
  const out = lines.join("\n\n");
  return out.length > max ? `…${out.slice(-max)}` : out;
}

/** The agent's latest reply: the last thing it wrote since the person's last message. */
export function latestReply(messages: readonly ChatMessage[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (!isShown(m)) continue;
    if (m.role === "user") return "";
    if (m.role !== "assistant") continue;
    const text = m.parts.filter((p) => p.type === "text").pop();
    if (text?.type === "text" && text.text.trim()) return text.text.trim();
  }
  return "";
}
