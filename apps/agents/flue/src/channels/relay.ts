// What relaying a mate's words to a chat channel needs, shared by Telegram
// and Slack: the text of a finished assistant message, and the guard that
// posts one completed turn once even when an observer sees it twice. Each
// channel keeps its own map of which mate is relaying where; this is only
// the part that would otherwise be copied.

/**
 * The text of a completed assistant message, with reasoning left out.
 * AgentMessage is deliberately not a stable exported shape, so this reads
 * it defensively and returns nothing when it does not recognise it.
 */
export function assistantText(message: unknown): string {
  const m = message as
    | { role?: string; content?: unknown; parts?: unknown }
    | null;
  if (!m || m.role !== "assistant") return "";
  if (typeof m.content === "string") return m.content.trim();
  // The harness keeps a message's pieces under `parts` in its own records
  // and under `content` in the Llm shape; a text piece is `type: "text"`
  // in both, and reasoning is never that.
  const pieces = Array.isArray(m.parts)
    ? m.parts
    : Array.isArray(m.content)
      ? m.content
      : [];
  return pieces
    .filter(
      (part): part is { type: string; text?: string } =>
        !!part && typeof part === "object" && (part as { type?: string }).type === "text",
    )
    .map((part) => part.text ?? "")
    .join("")
    .trim();
}

// One completed model turn is one relay, even when an observer sees it twice.
// ponytail: process-local history; use a durable receipt if replay after a
// process crash becomes a measured source of duplicate replies.
const relayedTurns = new Set<string>();

/**
 * Runs `send` once for this turn. A send that fails gives the turn back,
 * so a later observation of the same turn may try again; `onError` is
 * where the channel says what went wrong.
 */
export function relayOnce(
  e: { submissionId?: string; turnId?: string },
  send: () => Promise<unknown>,
  onError: (error: unknown) => void,
): void {
  const key = e.submissionId && e.turnId ? `${e.submissionId}:${e.turnId}` : null;
  if (key && relayedTurns.has(key)) return;
  if (key) {
    relayedTurns.add(key);
    if (relayedTurns.size > 1_000) relayedTurns.delete(relayedTurns.values().next().value!);
  }
  void send().catch((error) => {
    if (key) relayedTurns.delete(key);
    onError(error);
  });
}
