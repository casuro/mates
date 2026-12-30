// The Markdown a mate writes, rendered as Slack mrkdwn.
//
// Slack does not read Markdown. Its own markup ("mrkdwn") is close but
// not the same: *bold* with one star, _italic_, ~strike~, `code` and
// ```fences``` as in Markdown, <url|text> for a link, a leading > for a
// quote, and no headings or tables at all. Sent as is, a mate's **bold**
// arrived in Slack as literal asterisks.
//
// Same approach as telegram-format.ts: escape first, then rewrite only the
// patterns a mate actually produces, so anything unrecognised is still sent
// verbatim and safe. Slack never rejects a message for its markup, so the
// failure mode is "unformatted", never "lost". The three characters Slack
// needs escaped in text are &, < and > (they are how it writes links and
// mentions); a link this builds is the one place a raw < is emitted.

function escape(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

// Stands in for a finished bold span while single-star italic is rewritten,
// so *bold* is not read a second time as italic.
const BOLD = "\u0001";
// Holds the place of a code span while the rest of the line is rewritten,
// so nothing inside backticks is read as emphasis.
const CODE = "\u0002";

/** Inline formatting on one already-escaped line. */
function inline(line: string): string {
  const code: string[] = [];
  return (
    line
      .replace(/`([^`\n]+)`/g, (span: string) => `${CODE}${code.push(span) - 1}${CODE}`)
      // [text](url) -> <url|text>. The url was escaped with the rest of the
      // line; Slack wants it plain inside the angle brackets. A picture
      // (![alt](url), from generate_image) is sent as its link.
      .replace(/!?\[([^\]\n]+)\]\((https?:\/\/[^)\s]+)\)/g, (_, text: string, url: string) => `<${url.replace(/&amp;/g, "&")}|${text}>`)
      .replace(/\*\*([^*\n]+)\*\*/g, `${BOLD}$1${BOLD}`)
      .replace(/__([^_\n]+)__/g, `${BOLD}$1${BOLD}`)
      // Single-marker italic: not touching a word character on the outside,
      // so snake_case and file_names.md survive, and the content must not
      // start or end with a space, so "5 * 3" stays maths.
      .replace(/(^|[^\w*])\*(\S(?:[^*\n]*\S)?)\*(?![\w*])/g, "$1_$2_")
      .replace(/~~([^~\n]+)~~/g, "~$1~")
      .replace(new RegExp(BOLD, "g"), "*")
      .replace(new RegExp(`${CODE}(\\d+)${CODE}`, "g"), (_, i: string) => code[Number(i)])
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
 * Markdown to Slack mrkdwn. Escapes first, then rewrites, so the text
 * itself can never be read as a link or a mention.
 */
export function toSlackMrkdwn(markdown: string): string {
  const out: string[] = [];
  let inFence = false;

  for (const raw of markdown.split("\n")) {
    // Fenced code: Slack reads the same fence; the body is escaped only.
    if (/^\s*```/.test(raw)) {
      inFence = !inFence;
      out.push("```");
      continue;
    }
    if (inFence) {
      out.push(escape(raw));
      continue;
    }

    // A quote keeps its marker, which must stay a raw > for Slack.
    const quote = raw.match(/^\s*>\s?(.*)$/);
    if (quote) {
      out.push(`> ${inline(escape(quote[1]))}`);
      continue;
    }

    const line = escape(raw);

    // A table's rule row carries no information.
    if (isTableRule(line)) continue;
    const cells = tableCells(line);
    if (cells) {
      // One row per line, cells joined, first cell bold as the row's label.
      const [head, ...rest] = cells.map(inline);
      out.push(rest.length ? `*${head}*: ${rest.join(" · ")}` : `*${head}*`);
      continue;
    }

    // Headings become bold lines: Slack has no heading.
    const heading = line.match(/^\s*#{1,6}\s+(.+?)\s*#*\s*$/);
    if (heading) {
      out.push(`*${inline(heading[1])}*`);
      continue;
    }

    // Bullets: a real bullet character, indentation kept for nesting.
    const bullet = line.match(/^(\s*)[-*+]\s+(.*)$/);
    if (bullet) {
      out.push(`${bullet[1]}• ${inline(bullet[2])}`);
      continue;
    }

    // Numbered lists read fine as they are; just format the text.
    const numbered = line.match(/^(\s*\d+[.)]\s+)(.*)$/);
    if (numbered) {
      out.push(`${numbered[1]}${inline(numbered[2])}`);
      continue;
    }

    out.push(inline(line));
  }
  if (inFence) out.push("```");
  return out.join("\n");
}
