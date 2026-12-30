// Mentioning someone in a channel. The server reads a mention as "@" and a
// member's name, the "@" starting a word (apps/web/convex/lib/mateRooms.ts
// parseMentions), so the phone has only to help type it: find the "@" being
// typed, offer who it could be, and put the name in. Pure, so
// tests/mobile-mentions.test.mjs can check it.

/** What a name is made of, as the server counts it (mateRooms.ts NAME_CHAR). */
const NAME_CHAR = /[\p{L}\p{N}_]/u;

/** A mention being typed: where its "@" is, and what has been typed after it. */
export interface MentionQuery {
  at: number;
  query: string;
}

/** The longest a name can be typed before it is clearly not one. */
const QUERY_MAX = 40;

/**
 * The mention being typed at the cursor, if there is one: the nearest "@"
 * before it that starts a word, with nothing but a name's worth of text
 * (letters, digits, spaces, no line break) between it and the cursor.
 */
export function mentionQuery(text: string, cursor: number): MentionQuery | null {
  const before = text.slice(0, cursor);
  const at = before.lastIndexOf("@");
  if (at < 0) return null;
  // An "@" inside a word (an email address) mentions nobody.
  if (at > 0 && NAME_CHAR.test(before.charAt(at - 1))) return null;
  const query = before.slice(at + 1);
  if (query.length > QUERY_MAX || /[\n@]/.test(query)) return null;
  return { at, query };
}

/**
 * Who a typed mention could be: members whose name starts with what was
 * typed first, then those with a word that does. Nobody once a name has
 * been typed out in full and the sentence has gone on past it.
 */
export function mentionMatches<M extends { name: string }>(query: string, members: readonly M[]): M[] {
  const typed = query.toLowerCase();
  const named = members.filter((member) => member.name.trim());
  // "@Melon what is" - the name is done; the rest is the message.
  if (named.some((m) => typed.startsWith(`${m.name.toLowerCase()} `))) return [];
  const starts = named.filter((m) => m.name.toLowerCase().startsWith(typed));
  const within = named.filter(
    (m) => !starts.includes(m) && m.name.toLowerCase().split(/\s+/).some((word) => word.startsWith(typed)),
  );
  return [...starts, ...within];
}

/** The text with the mention being typed replaced by the member's name, and where the cursor lands. */
export function insertMention(text: string, cursor: number, mention: MentionQuery, name: string): { text: string; cursor: number } {
  const head = `${text.slice(0, mention.at)}@${name} `;
  return { text: head + text.slice(cursor).replace(/^ /, ""), cursor: head.length };
}
