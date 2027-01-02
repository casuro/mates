import { Editor } from "@tiptap/core";
import { Markdown } from "@tiptap/markdown";
import StarterKit from "@tiptap/starter-kit";
import { lessonSteps } from "@/lib/lesson-steps";
import { tidy } from "./writing";

// The document editor knows a part of Markdown, and drops the rest (tables,
// pictures, boxes to tick, HTML). A text that has some of that is written as
// Markdown instead.

/** What a lesson is written with: no empty line after a list, which a click below the steps would write in. */
export const DOCUMENT = [StarterKit.configure({ link: { openOnClick: false }, underline: false, trailingNode: false }), Markdown];

interface Token {
  type: string;
  raw?: string;
  text?: string;
  depth?: number;
  lang?: string;
  href?: string;
  title?: string | null;
  ordered?: boolean;
  start?: number | "";
  tokens?: Token[];
  items?: Token[];
}

const SIGNS: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'" };
/** As it is read. Other names of signs are marked: the editor makes plain letters of them. */
const words = (text = "") => text.replace(/&(#?\w+);/g, (all, name: string) => SIGNS[name] ?? `\0${all}`).replace(/\s+/g, " ");

/** What a text says, without how it is set: two with the same say the same. */
const content = (tokens: Token[] = []): string => tokens.map(said).join("");
function said(token: Token): string {
  const inner = () => content(token.tokens);
  switch (token.type) {
    case "space": return "";
    case "br": return " ";
    case "escape": return token.text ?? "";
    case "text": return token.tokens ? `\n${inner()}` : words(token.text);
    case "paragraph": return `\n${inner()}`;
    case "strong": case "em": case "del": case "blockquote": return `${token.type}(${inner()})`;
    case "heading": return `h${token.depth}(${inner()})`;
    case "codespan": return `code(${token.text})`;
    case "code": return `code ${token.lang ?? ""}(${token.text})`;
    case "link": return `link ${token.href} ${token.title ?? ""}(${inner()})`;
    case "hr": return "hr()";
    case "list": return `list ${token.ordered ? token.start : ""}(${(token.items ?? []).map((item) => content(item.tokens)).filter(Boolean).map((item) => `item(${item})`).join("")})`;
    default: return `${token.type} ${token.raw}`;
  }
}
const settled = (text: string) => text.replace(/ +/g, " ").replace(/ ?\n ?/g, "\n");

/** Whether the document editor gives a text back as it was, apart from how it is set. */
export function keepsAll(body: string): boolean {
  if (!body.trim()) return true;
  let editor: Editor | undefined;
  try {
    editor = new Editor({ element: null, extensions: DOCUMENT, content: body, contentType: "markdown" });
    const back = tidy(editor.getMarkdown()), read = (text: string) => settled(content(editor!.markdown!.instance.lexer(text) as Token[]));
    return read(body) === read(back) && lessonSteps(body).join("\n") === lessonSteps(back).join("\n");
  } catch {
    return false;
  } finally {
    editor?.destroy();
  }
}
