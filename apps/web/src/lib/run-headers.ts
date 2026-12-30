import type { ThreadMessageLike } from "@assistant-ui/react";

// A reply that launches sub-agents is projected as several thread messages
// (components/agent-thread/agent-thread.tsx): what the lead said before the
// first task, then the run (its lanes), then what it said after. In a chat
// that heads every message with a face and a name, and hides the lead's
// work, that reads as a header with nothing under it, the run floating
// alone, and a second header for the answer. This puts the run under the
// lead's header, and the answer under the same one when the header had
// nothing else to say.

type Part = Exclude<ThreadMessageLike["content"], string>[number];

const parts = (message: ThreadMessageLike): readonly Part[] =>
  typeof message.content === "string" ? [] : message.content;
const agentOf = (part: Part | undefined): string | null =>
  part?.type === "data-agent" ? ((part.data as { agent?: string }).agent ?? null) : null;
const isRun = (message: ThreadMessageLike) => message.role === "assistant" && parts(message)[0]?.type === "data-run";
/**
 * A header with nothing to read under it but, perhaps, a run. Where the
 * chat hides the lead's work, its thinking and tool calls are nothing to
 * read either.
 */
const saysNothing = (message: ThreadMessageLike, workHidden: boolean) =>
  parts(message).every(
    (part) =>
      part.type === "data-agent" ||
      part.type === "data-run" ||
      (workHidden && (part.type === "reasoning" || part.type === "tool-call")),
  );

export function runsUnderHeaders(
  list: readonly ThreadMessageLike[],
  leadKey: string,
  // The chat shows only what the lead says, not its thinking and tool calls.
  workHidden = false,
): ThreadMessageLike[] {
  const out: ThreadMessageLike[] = [];
  for (const message of list) {
    const last = out[out.length - 1];
    const lastIsLead = last?.role === "assistant" && agentOf(parts(last)[0]) === leadKey;
    if (lastIsLead && isRun(message)) {
      // The run goes under the lead's header.
      out[out.length - 1] = { ...last, content: [...parts(last), ...parts(message)] };
      continue;
    }
    const continues =
      lastIsLead &&
      message.role === "assistant" &&
      agentOf(parts(message)[0]) === leadKey &&
      parts(last).some((part) => part.type === "data-run") &&
      saysNothing(last, workHidden);
    if (continues) {
      // The answer goes under the same header: the later badge stands (it
      // says whether the lead is still working), the run stays in place.
      const [badge, ...rest] = parts(message);
      out[out.length - 1] = { ...last, content: [badge, ...parts(last).slice(1), ...rest] };
      continue;
    }
    out.push(message);
  }
  return out;
}
