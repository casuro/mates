// How a mate's conversation is drawn: the owner's edits and retries, and
// the answers-only view.
//
// Editing a message, and trying a reply again.
//
// A mate has one conversation, kept by Flue as an append-only log with no
// way to rewind it. So an edit is a new turn that says which earlier
// message it replaces, and the chat draws the conversation as if it had
// gone that way: from the replaced message on, everything up to the edit
// is left out, and the edit shows as the owner's message with just its new
// text. Nothing is deleted. The mate still remembers the abandoned stretch,
// and is told to treat it as abandoned, which keeps it honest about
// anything it actually did on the computer in the meantime.
//
// The marker travels in the message itself, so every device and every
// reload draws the same path with nothing stored beside the conversation.
// Pure, and shared with the iPhone app (README.md in this folder);
// tests/mate-transcript.test.mjs loads it directly.

const MARKER = /^\[edit:([^\]\s]+)\]\n[\s\S]*?\n---\n([\s\S]*)$/;

const NOTES = {
  edit: "(I edited one of my earlier messages; this replaces it. Treat everything after that message as abandoned, except what was said on my Mac: do not carry on from it, but keep in mind anything you actually did on the computer since. Answer the edited message below as if it were the one I sent.)",
  retry: "(Please try that again: answer the message below afresh. Treat your previous answer to it as abandoned, but keep in mind anything you actually did on the computer while working on it.)",
};

/**
 * The turn that replaces message `sourceId` with `text`: an edit, or a
 * retry (the same text again, for a fresh answer). Both draw the same way.
 */
export function editTurn(sourceId: string, text: string, kind: keyof typeof NOTES = "edit"): string {
  return [`[edit:${sourceId}]`, NOTES[kind], "---", text].join("\n");
}

/** The edit a message carries, if it is an edit turn. */
export function parseEdit(text: string): { sourceId: string; text: string } | null {
  const match = MARKER.exec(text);
  return match ? { sourceId: match[1], text: match[2] } : null;
}

type Part = { type: string; text?: string };
type Message = { id: string; role: string; parts: Part[] };

/**
 * The conversation as the owner's edits made it: each edit turn cuts the
 * transcript back to just before the message it replaces and takes that
 * message's place, showing only its new text. An edit of an edit works the
 * same way, since an edit turn is itself a message with an id. An edit
 * whose original is no longer in view shows as an ordinary message.
 */
export function applyEdits<M extends Message>(messages: readonly M[]): M[] {
  const out: M[] = [];
  for (const message of messages) {
    const textPart = message.role === "user" ? message.parts.find((p) => p.type === "text") : undefined;
    const edit = textPart?.text ? parseEdit(textPart.text) : null;
    if (!edit) {
      out.push(message);
      continue;
    }
    const replaced = out.findIndex((m) => m.id === edit.sourceId);
    if (replaced >= 0) out.length = replaced;
    out.push({
      ...message,
      parts: message.parts.map((p) => (p === textPart ? { ...p, text: edit.text } : p)),
    });
  }
  return out;
}

/**
 * The answers-only view (a mate with Show reasoning off): each reply keeps
 * only its last text. The notes a turn writes between steps would stack up
 * with nothing between them once its steps are hidden; the last text is
 * the answer once the turn is done, and the latest note while it works.
 * Dropped here rather than hidden on screen, so the reply's text, and
 * what copying it gives, is the answer the owner sees.
 */
export function answersOnly<M extends Message>(messages: readonly M[]): M[] {
  return messages.map((message) => {
    if (message.role !== "assistant") return message;
    let last = -1;
    message.parts.forEach((p, i) => {
      if (p.type === "text" && p.text?.trim()) last = i;
    });
    const parts = message.parts.filter((p, i) => p.type !== "text" || i === last);
    return parts.length === message.parts.length ? message : { ...message, parts };
  });
}
