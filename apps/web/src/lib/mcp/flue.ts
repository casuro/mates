import { createFlueClient, FlueExecutionError, type FlueClient, type FlueConversationMessage } from "@flue/sdk";
import { flueUpstream } from "@/lib/flue/proxy";

// A mate's 1:1 conversation, reached by the MCP server (docs/mcp-server.md)
// the way the web chat's proxy reaches it: the conversation id is the
// mates._id, the seed rides on every send, and the bearer token never
// leaves the server.

/**
 * How long one tool call waits for a reply. A serverless host cuts a request at about
 * 30 seconds (src/lib/flue/proxy.ts, LIVE_READ_WINDOW_MS); a mate that needs
 * longer is picked up again with read_mate_chat.
 */
export const REPLY_WAIT_MS = 20_000;

export type ReplyOutcome =
  | { status: "replied"; text: string }
  | { status: "working"; messageId: string }
  | { status: "failed"; reason: string };

export interface ChatLine {
  from: "you" | "mate";
  at: string | null;
  text: string;
}

function clientFor(mateId: string): FlueClient {
  const upstream = flueUpstream("mate");
  if (!upstream) throw new Error("Mates are not reachable from this deployment.");
  return createFlueClient({ url: `${upstream.url}/agents/mate/${encodeURIComponent(mateId)}`, token: upstream.token });
}

/** Sends the owner's words as their own turn; the reply is waited for separately. */
export async function sendToMate(mateId: string, text: string, seed: unknown): Promise<string> {
  const admission = await clientFor(mateId).send({ message: { kind: "user", body: text }, initialData: seed });
  return admission.submissionId;
}

/** The reply to one message, if it comes within the wait; otherwise "working", to be asked again. */
export async function awaitReply(mateId: string, messageId: string, waitMs = REPLY_WAIT_MS): Promise<ReplyOutcome> {
  const deadline = AbortSignal.timeout(waitMs);
  try {
    const reply = await clientFor(mateId).read(messageId, { signal: deadline });
    return { status: "replied", text: reply.text.trim() || "(The mate finished without writing a reply.)" };
  } catch (error) {
    if (deadline.aborted) return { status: "working", messageId };
    if (error instanceof FlueExecutionError) {
      return { status: "failed", reason: error.failure === "aborted" ? "The turn was stopped." : "The mate's turn failed." };
    }
    throw error;
  }
}

/** The text a message shows in the chat: its text parts, without reasoning; attachments by name. */
function lineText(message: FlueConversationMessage): string {
  const pieces: string[] = [];
  for (const part of message.parts) {
    if (part.type === "text") pieces.push(part.text);
    else if (part.type === "file") pieces.push(`[attachment: ${part.filename ?? part.mediaType}]`);
  }
  return pieces.join("").trim();
}

/** The newest chat messages, oldest first, and whether a message is still being worked on. */
export async function recentChat(mateId: string, limit: number): Promise<{ lines: ChatLine[]; working: boolean }> {
  // The window counts hidden and diagnostic messages too, so it reads wider
  // than asked and trims to the visible chat.
  const snapshot = await clientFor(mateId).history({ limit: limit * 4 });
  const settled = new Set(snapshot.settlements.map((s) => s.submissionId));
  const working = snapshot.messages.some((m) => m.purpose === "user" && m.submissionId !== undefined && !settled.has(m.submissionId));
  const lines = snapshot.messages
    .filter((m) => m.display === "visible" && (m.purpose === "user" || m.purpose === "assistant"))
    .map((m): ChatLine => ({ from: m.purpose === "user" ? "you" : "mate", at: m.timestamp ?? null, text: lineText(m) }))
    .filter((line) => line.text)
    .slice(-limit);
  return { lines, working };
}
