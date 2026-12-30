// The pictures of a mate's latest turn (generate_image), read off its
// parts: one being made, or one made. The chat holds a surface for each
// (components/ai/generated-picture.tsx) until the reply is showing the
// picture itself. That is the surface's to know, not this list's: a reply
// is typed out after its text has arrived, so the text carrying the
// picture's line does not mean the picture is on screen yet.

export interface PendingPicture {
  id: string;
  prompt?: string;
  /** The shape asked for, as "16:9"; square when absent. */
  aspectRatio?: string;
  /** "making" while the tool runs; "placing" once made. */
  stage: "making" | "placing";
  /** The picture's address, once made. */
  url?: string;
}

type Part = { type: string; toolName?: string; toolCallId?: string; state?: string; input?: unknown; output?: unknown; text?: string };
type Message = { role: string; parts: Part[] };

const STORED = /\]\((https:\/\/[^)\s]+\/api\/storage\/[^)\s]+)\)/;

export function pendingPictures(messages: readonly Message[]): PendingPicture[] {
  // The turn in progress: every assistant message since the owner's last
  // one. A reply after a tool call is a message of its own, so the tool
  // that made a picture and the text that shows it are rarely in the same.
  let from = messages.length;
  while (from > 0 && messages[from - 1].role === "assistant") from--;
  const parts = messages.slice(from).flatMap((message) => message.parts);
  const pending: PendingPicture[] = [];
  parts.forEach((part, index) => {
    if (part.type !== "dynamic-tool" || part.toolName !== "generate_image" || part.state === "output-error") return;
    const input = (part.input ?? {}) as { prompt?: unknown; aspectRatio?: unknown };
    const picture = {
      id: part.toolCallId ?? `picture-${index}`,
      ...(typeof input.prompt === "string" ? { prompt: input.prompt } : {}),
      ...(typeof input.aspectRatio === "string" ? { aspectRatio: input.aspectRatio } : {}),
    };
    if (part.state !== "output-available") {
      pending.push({ ...picture, stage: "making" });
      return;
    }
    // Made: its line is in the tool's answer. A refusal or a failure has none.
    const output = typeof part.output === "string" ? part.output : JSON.stringify(part.output ?? "");
    const url = STORED.exec(output)?.[1];
    if (url) pending.push({ ...picture, stage: "placing", url });
  });
  return pending;
}
