// Mentions in a message's text: "@Name" for a person or mate, "#title" for
// a channel. Pure, shared by the composer that writes them and the views
// that draw them as chips.

/** Something that can be named after a trigger: its id and the text that follows the trigger. */
export interface MentionTarget {
  id: string;
  text: string;
}

const WORD = /[\p{L}\p{N}_]/u;
const WORD_OR_DASH = /[\p{L}\p{N}_-]/u;
const REGEX_SPECIALS = /[.*+?^${}()|[\]\\]/g;

/**
 * Where each target's trigger-and-text sits in a text, longest first so
 * "#ops-team" beats "#ops". Case is ignored; a mention starts a word and
 * ends one.
 */
export function tokenRanges<T extends MentionTarget>(
  text: string,
  trigger: string,
  targets: readonly T[],
): { start: number; end: number; token: T }[] {
  const byLength = [...targets].filter((t) => t.text).sort((a, b) => b.text.length - a.text.length);
  const lower = text.toLowerCase();
  const found: { start: number; end: number; token: T }[] = [];
  for (let at = lower.indexOf(trigger); at >= 0; at = lower.indexOf(trigger, at + 1)) {
    if (at > 0 && WORD.test(text.charAt(at - 1))) continue;
    const token = byLength.find((t) => {
      const end = at + trigger.length + t.text.length;
      return lower.startsWith(t.text.toLowerCase(), at + trigger.length) && !WORD_OR_DASH.test(text.charAt(end));
    });
    if (!token) continue;
    found.push({ start: at, end: at + trigger.length + token.text.length, token });
    at += token.text.length;
  }
  return found;
}

/** The word being typed after `trigger` at the caret, if any: where the trigger sits and what is typed so far, in lower case. */
export function typingToken(text: string, caret: number, trigger: string): { start: number; query: string } | null {
  const before = text.slice(0, caret);
  const escaped = trigger.replace(REGEX_SPECIALS, "\\$&");
  const match = new RegExp(`(^|\\s)${escaped}([^\\s${escaped}]*)$`).exec(before);
  return match ? { start: before.length - match[2].length - 1, query: match[2].toLowerCase() } : null;
}

/** Whether a target is offered for what has been typed: its text, or one of its words, starts with it. */
export function offers(target: MentionTarget, query: string): boolean {
  const text = target.text.toLowerCase();
  return text.startsWith(query) || text.split(/[\s,-]+/).some((word) => word.startsWith(query));
}
