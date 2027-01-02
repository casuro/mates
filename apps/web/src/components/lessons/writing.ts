// A lesson while it is written.

export interface LessonText {
  title: string;
  description: string;
  body: string;
}
export interface Writing {
  /** Another one for each text that did not come from the editor itself, which then begins anew. */
  turn: number;
  /** As it was saved. */
  first: LessonText;
  now: LessonText;
  /** The `updatedAt` of what it was made from, or null for one that was never saved. */
  base: number | null;
}

export const sameText = (a: LessonText, b: LessonText) => a.title === b.title && a.description === b.description && a.body === b.body;
export const isChanged = ({ first, now }: Writing) => !sameText(first, now);

export function begun(lesson?: LessonText & { updatedAt: number }, before?: Writing): Writing {
  const { title, description, body } = lesson ?? { title: "", description: "", body: "" };
  const text = { title, description, body };
  return { turn: before ? before.turn + (before.now.body === body ? 0 : 1) : 0, first: text, now: text, base: lesson?.updatedAt ?? null };
}

/** What to show when the lesson comes, or comes anew, say from the Mac: words that were not saved stay, until they are the same. */
export const newest = (writing: Writing, lesson: LessonText & { updatedAt: number }): Writing =>
  lesson.updatedAt > (writing.base ?? 0) && (!isChanged(writing) || sameText(writing.now, lesson)) ? begun(lesson, writing) : writing;

/** After `text` was saved. What was written meanwhile is still to be saved. */
export const saved = (writing: Writing, text: LessonText, base: number): Writing => ({ ...writing, first: text, base });

type Write<T> = (lesson: LessonText & { key: string; base: number | null }) => Promise<T & { updatedAt: number }>;

/** Writes a lesson, or if it was changed somewhere else, what was written here as a second one beside it. */
export async function writeOrCopy<T extends object>({ key, base, first, text, write, save }: { key: string; base: number | null; first: LessonText; text: LessonText; write: Write<T>; save: Write<object> }): Promise<{ key: string; updatedAt: number; done: T | null }> {
  try {
    const done = await write({ key, ...text, base });
    return { key, updatedAt: done.updatedAt, done };
  } catch (e) {
    // With no words of its own there is nothing to keep: the newest is shown instead.
    if ((e as { data?: { code?: unknown } } | null)?.data?.code !== "lesson_changed" || sameText(first, text)) throw e;
    const copy = newLessonKey();
    return { key: copy, updatedAt: (await save({ key: copy, ...text, base: null })).updatedAt, done: null };
  }
}

/** The lesson a page shows, and the address it was opened at. */
export interface Open {
  /** Null for one that was never saved. */
  key: string | null;
  path: string;
  /** Another one for each that was opened, and the same one while a save gives the lesson its address. */
  turn: number;
}

/** What to show at `path`. A save changes the address without leaving the page, so the page itself has to see where a link leads after that. */
export function follow(open: Open, path: string): Open {
  if (path === open.path) return open;
  const at = path.lastIndexOf("/") + 1;
  if (path.slice(0, at) !== open.path.slice(0, open.path.lastIndexOf("/") + 1)) return open; // on the way out
  const last = path.slice(at), key = last === "new" ? null : last;
  return { key, path, turn: key === open.key ? open.turn : open.turn + 1 };
}

/** 32 hex digits. Not crypto.randomUUID, which a server on plain http in a private network does not have. */
export const newLessonKey = () => [...crypto.getRandomValues(new Uint8Array(16))].map((byte) => byte.toString(16).padStart(2, "0")).join("");

/** Without the escapes that Markdown can do without, which would be read as words: "Salt &amp; pepper". Code has none. */
const unescaped = (text: string) =>
  text
    .split(/(```[\s\S]*?```|`[^`\n]*`)/)
    .map((part, i) => (i % 2 ? part : part.replace(/&lt;(?![a-z/!?])/gi, "<").replace(/(?<!^\s*)&gt;/gm, ">").replace(/&amp;(?!#?\w+;)/g, "&")))
    .join("");

/** What the editor writes, without its marks for an empty line or an empty step, which would be read as words. */
export const tidy = (text: string) =>
  unescaped(text)
    .split("\n")
    .filter((line) => !/^\s*(?:&nbsp;|\u00a0|(?:[-*+]|\d+[.)])(?:\s+(?:&nbsp;|\u00a0)?)?)\s*$/.test(line))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

/** Puts a text on the clipboard that is still on its way: a browser lets a page do so only right at the click. */
export async function copyComing(text: Promise<string>): Promise<void> {
  if (navigator.clipboard && typeof ClipboardItem !== "undefined") {
    const blob = text.then((words) => new Blob([words], { type: "text/plain" }));
    blob.catch(() => {}); // said below; a browser that refused before reading it would leave it unheard
    try {
      await navigator.clipboard.write([new ClipboardItem({ "text/plain": blob })]);
      return;
    } catch {
      await text; // what went wrong on the way is said as it is
    }
  }
  // Plain http, or a browser that takes no promise.
  const field = document.createElement("textarea");
  field.value = await text;
  field.style.position = "fixed";
  field.style.opacity = "0";
  document.body.append(field);
  field.select();
  const copied = document.execCommand("copy");
  field.remove();
  if (!copied) throw new Error(`The link could not be copied: ${field.value}`);
}
