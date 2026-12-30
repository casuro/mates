import type { AgentPromptOptions, AgentSendResult } from "@flue/sdk";
import { alreadyTaken } from "./mate-chat";

// Sending a message that has a key (lib/mate-chat/send-keys.ts). Flue takes
// a key once, so a send whose answer was lost on the way back is safe to
// make again. Pure; tests/mobile-mac-items.test.mjs.

/** Whether the message may have arrived all the same: nothing came back, or only that something broke. */
function unsure(error: unknown): boolean {
  const status = (error as { status?: unknown } | null)?.status;
  return typeof status !== "number" || status >= 500;
}

/** `send`, tried once more when it is not known whether the message arrived; a repeat of one Flue has counts as sent. */
export function sendOnce(
  send: (options: AgentPromptOptions) => Promise<AgentSendResult>,
  streamUrl: string,
  pause = 1_000,
): (options: AgentPromptOptions) => Promise<AgentSendResult> {
  return async (options) => {
    if (!options.idempotencyKey) return send(options);
    const attempt = () =>
      send(options).catch((error: unknown): AgentSendResult => {
        const submissionId = alreadyTaken(error);
        if (submissionId === null) throw error;
        return { submissionId, streamUrl, offset: "-1", uid: "", deduplicated: true };
      });
    try {
      return await attempt();
    } catch (error) {
      if (!unsure(error) || options.signal?.aborted) throw error;
      await new Promise((done) => setTimeout(done, pause));
      return attempt();
    }
  };
}
