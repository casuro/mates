// The Markdown a mate writes, rendered as Telegram HTML.
//
// Telegram formats a message only in its own two dialects, and it is strict:
// one unbalanced tag or unescaped character rejects the whole message with a
// 400 rather than degrading. So the relay used to escape everything and send
// plain text, and a mate's **bold** arrived on the phone as literal asterisks.
//
// HTML is the safer target. MarkdownV2 needs twenty characters escaped
// everywhere outside formatting; HTML needs three, and they are escaped here
// exactly as before. Only recognised patterns become tags, so anything this
// does not understand is still sent verbatim and safe - the failure mode is
// "unformatted", never "rejected".
//
// The constructs are the ones a mate actually produces, measured on a real
// conversation: bold and bullets by far, then tables, headings, and the odd
// inline code. Tables cannot be drawn in Telegram, so they become one line
// per row. Links, fences and blockquotes never appeared and are left alone.

function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** Inline formatting on one already-escaped line: bold, italic, code. */
function inline(line: string): string {
  return (
    line
      // `code` first, so nothing inside it is treated as emphasis.
      .replace(/`([^`\n]+)`/g, "<code>$1</code>")
      // A picture (![alt](url), from generate_image) as a link on its alt
      // text: Telegram draws its preview under the message.
      .replace(/!\[([^\]\n]*)\]\((https:\/\/[^)\s"]+)\)/g, (_, alt: string, url: string) => `<a href="${url}">${alt || "picture"}</a>`)
      .replace(/\*\*([^*\n]+)\*\*/g, "<b>$1</b>")
      .replace(/__([^_\n]+)__/g, "<b>$1</b>")
      // Single-marker italic: not touching a word character on the outside,
      // so snake_case and file_names.md survive, and the content must not
      // start or end with a space, so "a * b * c" and "5 * 3" stay maths
      // rather than becoming <i> b </i>.
      .replace(/(^|[^\w*])\*(\S(?:[^*\n]*\S)?)\*(?![\w*])/g, "$1<i>$2</i>")
      .replace(/(^|[^\w_])_(\S(?:[^_\n]*\S)?)_(?![\w_])/g, "$1<i>$2</i>")
      .replace(/~~([^~\n]+)~~/g, "<s>$1</s>")
  );
}

/** A Markdown table row, as its cells. Null when the line is not one. */
function tableCells(line: string): string[] | null {
  const t = line.trim();
  if (!t.startsWith("|") || !t.endsWith("|")) return null;
  return t.slice(1, -1).split("|").map((c) => c.trim());
}

function isTableRule(line: string): boolean {
  const cells = tableCells(line);
  return cells !== null && cells.every((c) => /^:?-{2,}:?$/.test(c));
}

/**
 * Markdown to Telegram HTML. Escapes first, then adds tags, so the text
 * itself can never break the markup.
 */
export function toTelegramHtml(markdown: string): string {
  const lines = escapeHtml(markdown).split("\n");
  const out: string[] = [];
  let inFence = false;
  let fence: string[] = [];

  for (const raw of lines) {
    // Fenced code: verbatim, no inline formatting, wrapped in <pre>.
    if (/^\s*```/.test(raw)) {
      if (inFence) {
        out.push(`<pre>${fence.join("\n")}</pre>`);
        fence = [];
      }
      inFence = !inFence;
      continue;
    }
    if (inFence) {
      fence.push(raw);
      continue;
    }

    // A table's rule row carries no information.
    if (isTableRule(raw)) continue;
    const cells = tableCells(raw);
    if (cells) {
      // One row per line, cells joined, first cell bold as the row's label.
      const [head, ...rest] = cells.map(inline);
      out.push(rest.length ? `<b>${head}</b>: ${rest.join(" · ")}` : `<b>${head}</b>`);
      continue;
    }

    // Headings become bold lines: Telegram has no heading.
    const heading = raw.match(/^\s*#{1,6}\s+(.+?)\s*#*\s*$/);
    if (heading) {
      out.push(`<b>${inline(heading[1])}</b>`);
      continue;
    }

    // Bullets: a real bullet character, indentation kept for nesting.
    const bullet = raw.match(/^(\s*)[-*+]\s+(.*)$/);
    if (bullet) {
      out.push(`${bullet[1]}• ${inline(bullet[2])}`);
      continue;
    }

    // Numbered lists read fine as they are; just format the text.
    const numbered = raw.match(/^(\s*\d+[.)]\s+)(.*)$/);
    if (numbered) {
      out.push(`${numbered[1]}${inline(numbered[2])}`);
      continue;
    }

    out.push(inline(raw));
  }
  if (inFence && fence.length) out.push(`<pre>${fence.join("\n")}</pre>`);
  return out.join("\n");
}
