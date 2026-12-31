// What was typed and not sent, by mate, while the app runs: a chat that is
// left and opened again still has it in its box.

const drafts = new Map<string, string>();

export const draftOf = (mateId: string): string => drafts.get(mateId) ?? "";

export function keepDraft(mateId: string, text: string): void {
  if (text) drafts.set(mateId, text);
  else drafts.delete(mateId);
}

export const forgetDrafts = (): void => drafts.clear();
