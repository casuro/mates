// The key each message is sent with. Flue answers a key once, so a message
// that arrived, but whose answer was lost on the way back, is not answered
// twice when it is sent again.

import type { FlueConversationMessage } from "@flue/sdk";

interface Failed {
  words: string;
  key: string;
  /** The newest message the conversation held when it was sent. */
  after: string | undefined;
}

const newest = (messages: readonly FlueConversationMessage[]) => messages.findLast((m) => m.submissionId)?.id;

/** Whether the conversation has taken these words since `failed` was sent: sent again, they are then a new message. */
function arrived(failed: Failed, text: string, messages: readonly FlueConversationMessage[]): boolean {
  const from = messages.findIndex((m) => m.id === failed.after) + 1;
  return messages
    .slice(from)
    .some((m) => m.role === "user" && m.submissionId && m.parts.some((p) => p.type === "text" && p.text === text));
}

/**
 * Keys for one conversation's messages: a new one for each, and the same
 * one again when the message that failed last is sent again.
 */
export function sendKeys(make: () => string) {
  let failed: Failed | null = null;
  return {
    async send<T>(
      text: string,
      images: readonly { data: string }[],
      messages: readonly FlueConversationMessage[],
      deliver: (key: string) => Promise<T>,
    ): Promise<T> {
      const words = JSON.stringify([text, images.map((image) => image.data)]);
      const again = failed?.words === words && !arrived(failed, text, messages) ? failed : null;
      failed = null;
      const sent: Failed = again ?? { words, key: make(), after: newest(messages) };
      try {
        return await deliver(sent.key);
      } catch (error) {
        failed = sent;
        throw error;
      }
    },
  };
}

/**
 * The submission a refused send had already become: with a key Flue knows,
 * and a mate that changed between the tries, it answers 409. That is a
 * message that arrived, not one that failed. Its other 409 is not.
 */
export function alreadyTaken(error: unknown): string | null {
  const body = (error as { body?: unknown } | null)?.body as
    | { error?: { type?: unknown; meta?: { submissionId?: unknown } } }
    | undefined;
  const id = body?.error?.meta?.submissionId;
  return body?.error?.type === "submission_conflict" && typeof id === "string" ? id : null;
}
