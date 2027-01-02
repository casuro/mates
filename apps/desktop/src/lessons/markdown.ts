import { Markdown, MarkdownManager } from "@tiptap/markdown";
import StarterKit from "@tiptap/starter-kit";

/** What the document view of a lesson knows, without the empty line after a list, which a click below the steps would write in. */
const KIT = StarterKit.configure({ link: { openOnClick: false }, underline: false, trailingNode: false });
export const KNOWN = [KIT, Markdown];
let manager: MarkdownManager | null = null;

/** Its words and signs, without those that Markdown writes in more than one way. */
const content = (text: string) => text
  .replace(/^(?:[ \t]*>)*[ \t]*\d+[.)][ \t]/gm, "").replace(/<(https?:[^\s<>]+|[^\s<>@]+@[^\s<>]+)>/g, "$1")
  .replace(/<(?=[a-z/!])/gi, "\u0001") // a tag or a comment, which is not the same once it is written as words
  .replace(/&nbsp;/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&amp;/g, "&")
  .replace(/[\s\\*_#=+`~>-]/g, "").replace(/\[([^\]]*)\]\((?:mailto:|https?:\/\/)?\1\)/g, "$1");

/** Whether the document view gives all of it back. It drops what it does not know, as tables, pictures, boxes to tick, HTML and comments. */
export function keepsAll(body: string): boolean {
  manager ??= new MarkdownManager({ extensions: [KIT] });
  try { return content(manager.serialize(manager.parse(body))) === content(body); } catch { return false; }
}
/** A file without what stands at its top (electron/lessons.cjs). */
export const bodyOf = (file: string) => file.replace(/^---[ \t]*\r?\n(?:[\s\S]*?\r?\n)??---[ \t]*(?:\r?\n|$)/, "");

/** Without the escapes that Markdown can do without, which would be read as words: "Salt &amp; pepper". Code has none. */
const unescaped = (text: string) => text.split(/(```[\s\S]*?```|`[^`\n]*`)/)
  .map((part, i) => (i % 2 ? part : part.replace(/&lt;(?![a-z/!?])/gi, "<").replace(/(?<!^\s*)&gt;/gm, ">").replace(/&amp;(?!#?\w+;)/g, "&"))).join("");
/** What the editor writes, without its marks for an empty line or an empty step, which would be read as words. */
export const tidy = (text: string) => unescaped(text).split("\n").filter((l) => !/^\s*(?:&nbsp;|\u00a0|(?:[-*+]|\d+[.)])(?:\s+(?:&nbsp;|\u00a0)?)?)\s*$/.test(l)).join("\n").replace(/\n{3,}/g, "\n\n").trim();
