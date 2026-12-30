import { record } from "./app-cards";

// Where a mate gave an outside agent a job (docs/mcp-server.md, "Outside
// agents"), so the chat can draw that job right there. The id is the
// approval's, read from the tool's answer, never from what the model wrote.

interface Part {
  type: string;
  toolName?: string;
  result?: unknown;
}

/** The approval an ask_outside_agent call opened, or null. */
export function outsideAskOf(toolName: string, result: unknown): string | null {
  if (toolName !== "ask_outside_agent") return null;
  const outer = record(result);
  const answer = outer && "output" in outer ? record(outer.output) : outer;
  const id = answer?.approvalId;
  return typeof id === "string" && id ? id : null;
}

/** Message index to the jobs asked for there: each once, where it was first asked, so it keeps its place in the history. */
export function outsideCardPlaces(messages: readonly { role: string; content: string | readonly Part[] }[]): Map<number, string[]> {
  const seen = new Set<string>();
  const places = new Map<number, string[]>();
  messages.forEach((message, i) => {
    if (message.role !== "assistant" || typeof message.content === "string") return;
    for (const part of message.content) {
      const id = part.type === "tool-call" && part.toolName ? outsideAskOf(part.toolName, part.result) : null;
      if (!id || seen.has(id)) continue;
      seen.add(id);
      places.set(i, [...(places.get(i) ?? []), id]);
    }
  });
  return places;
}
