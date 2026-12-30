// A reply as it is read out loud: its words without its markdown, in sentences short enough that the first is soon heard. No package: the main
// process has none. What is written here is what a mate writes, not all of markdown.

const FIRST = 140, LONGEST = 240, MOST = 60_000; // characters: of the first sentence, of any other, and of what is read of one message
const CODE = "Code left out.";
const SAYS = /[\p{L}\p{N}]/u;

const EMOJI = /[#*0-9]\uFE0F?\u20E3|\p{Regional_Indicator}{2}|(?![©®™])\p{Extended_Pictographic}(?:[\uFE0F\uFE0E]|\p{Emoji_Modifier})?[\u{E0020}-\u{E007F}]*(?:\u200D\p{Extended_Pictographic}(?:[\uFE0F\uFE0E]|\p{Emoji_Modifier})?)*/gu;
const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'", nbsp: " ", ndash: "\u2013", mdash: "\u2014", hellip: "\u2026" };

/** The site an address is of: "https://www.shop.example/a?b" is "shop.example". */
const siteOf = (url) => url.replace(/^[a-z][a-z\d+.-]*:\/\//i, "").replace(/^[^/?#@]*@/, "").replace(/[/?#:].*$/s, "").replace(/^www\./i, "");
const ADDRESS = /\bhttps?:\/\/[^\s<>\u0000]+|\bwww\.[^\s<>\u0000]+|(?<![\w@./-])(?:[a-z\d-]+\.)+[a-z]{2,}\/[^\s<>\u0000]*/gi;
/** What ends the sentence, or closes a bracket opened before it, is not part of the address. */
function bare(url) {
  let end = url.length;
  for (; end; end--) {
    const c = url[end - 1];
    if (/[.,;:!?'"*_~\]}]/.test(c)) continue;
    if (c === ")" && url.slice(0, end).split(")").length > url.slice(0, end).split("(").length) continue;
    break;
  }
  return siteOf(url.slice(0, end)) + url.slice(end);
}

/** The words of one paragraph, cell or list item. `names`: the addresses that are named at the end of the message. */
function inline(text, names) {
  const kept = [];
  const keep = (s) => `\u0000${kept.push(s) - 1}\u0000`; // what looks like a mark in here is none
  const label = (s) => (/^\s*(?:https?:\/\/|www\.)\S+\s*$/i.test(s) ? siteOf(s.trim()) : s);
  let t = text.replace(/\u0000/g, "")
    .replace(/(?<!`)(`+)(?!`)(.+?)(?<!`)\1(?!`)/gs, (_, _marks, code) => keep(code.trim()))
    .replace(/\\([\\`*_{}[\]()#+\-.!|~>])/g, (_, c) => keep(c))
    .replace(/<!--.*?-->/gs, " ")
    .replace(/<(?:https?:\/\/|mailto:)[^\s<>]+>/gi, (m) => (/^<mailto:/i.test(m) ? m.slice(8, -1) : siteOf(m.slice(1, -1))))
    .replace(/<\/?[a-z][a-z\d-]*(?:\s[^<>]*)?\/?>/gi, (m) => (/^<\/?(?:br|p|div|li|td|th|tr)\b/i.test(m) ? " " : ""))
    .replace(/\[\^[^\]\s]+\]/g, "");
  // Twice: a picture may be the label of a link.
  for (let n = 0; n < 2; n++) t = t.replace(/!?\[([^[\]]*)\]\((?:<[^<>]*>|(?:[^()\s]|\([^()\s]*\))*)(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)/g, (_, words) => label(words));
  t = t.replace(/\[([^[\]]+)\](?:\[([^[\]]*)\])?/g, (all, words, name) => (names.has((name || words).trim().toLowerCase()) ? label(words) : all));
  t = t.replace(ADDRESS, bare)
    .replace(/\*\*(?=\S)(.+?)\*\*/gs, "$1").replace(/(?<!\w)__(?=\S)(.+?)__(?!\w)/gs, "$1").replace(/~~(?=\S)(.+?)~~/gs, "$1")
    .replace(/(?<![\w*])\*(?=[^\s*])([^*]+?)\*(?![\w*])/g, "$1").replace(/(?<!\w)_(?=[^\s_])([^_]+?)_(?!\w)/g, "$1")
    .replace(/&(?:#(\d{1,6})|([a-z]+));/gi, (m, n, name) => (n ? (Number(n) <= 0x10ffff ? String.fromCodePoint(Number(n)) : "") : ENTITIES[name.toLowerCase()] ?? m))
    .replace(/\u0000(\d+)\u0000/g, (_, n) => kept[n])
    .replace(EMOJI, " ").replace(/[\uFE0E\uFE0F]/g, "")
    .replace(/\s*(?:[\u2190-\u21FF]|<?[-=]+>)\s*/g, ", ")
    .replace(/\s+/g, " ").replace(/ ([.,;:!?)])/g, "$1");
  return t.trim();
}

const RULED = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/;
const cellsOf = (line) => line.trim().replace(/^\|/, "").replace(/(?<!\\)\|$/, "").split(/(?<!\\)\|/).map((c) => c.replace(/\\\|/g, "|"));

/** The message as pieces that are each said on their own: a paragraph, a heading, an item of a list, a row of a table. */
function pieces(text) {
  const lines = text.replace(/\r\n?/g, "\n").split("\n"), names = new Set(), out = [];
  const open = []; // the lines of the paragraph so far
  const end = () => { if (open.length) out.push(inline(open.splice(0).join(" "), names)); };
  for (const l of lines) { const m = /^\s{0,3}\[([^\]^][^\]]*)\]:\s*\S+/.exec(l); if (m) names.add(m[1].trim().toLowerCase()); }
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].replace(/^(?:\s{0,3}>\s?)+/, "");
    const fence = /^\s*(?:(?:[-*+]|\d{1,9}[.)])\s+)?(`{3,}|~{3,})([^`]*)$/.exec(line);
    if (fence) {
      end();
      const closes = new RegExp(`^\\s*(?:>\\s?)*\\s*${fence[1][0]}{${fence[1].length},}\\s*$`);
      while (++i < lines.length && !closes.test(lines[i]));
      if (out.at(-1) !== CODE) out.push(CODE);
      continue;
    }
    if (line.includes("|") && lines[i + 1]?.includes("-") && RULED.test(lines[i + 1].replace(/^(?:\s{0,3}>\s?)+/, "")) && cellsOf(line).length === cellsOf(lines[i + 1]).length) {
      end();
      const heads = cellsOf(line).map((c) => inline(c, names));
      let rows = 0;
      for (i += 2; i < lines.length && lines[i].trim() && lines[i].includes("|"); i++, rows++) {
        out.push(cellsOf(lines[i].replace(/^(?:\s{0,3}>\s?)+/, "")).map((c, n) => { const said = inline(c, names); return SAYS.test(said) ? (heads[n] ? `${heads[n].replace(/[:.]$/, "")}: ${said}` : said) : ""; }).filter(Boolean).join(", "));
      }
      if (!rows) out.push(heads.filter(Boolean).join(", "));
      i--;
      continue;
    }
    if (!line.trim() || /^\s{0,3}(?:(?:[-*_]\s*){3,}|=+)\s*$/.test(line) || /^\s{0,3}\[[^\]]+\]:\s*\S+/.test(line)) { end(); continue; }
    const heading = /^\s{0,3}#{1,6}\s+(.*?)\s*#*\s*$/.exec(line);
    if (heading) { end(); out.push(inline(heading[1], names)); continue; }
    const item = /^\s*(?:[-*+]|(\d{1,9})[.)])\s+(?:\[[ xX]\]\s+)?(.*)$/.exec(line);
    // A number is said, and is not the end of a sentence.
    if (item) { end(); open.push(item[1] ? `${item[1]}: ${item[2]}` : item[2]); continue; }
    open.push(line.trim());
  }
  end();
  return out.filter((p) => SAYS.test(p)).map((p) => (/[.!?\u2026\u3002\uFF01\uFF1F]["'\u201D\u2019)\]]*$/u.test(p) ? p : `${p.replace(/[,;:\u2013\u2014-]+$/, "").trimEnd()}.`));
}

const segmenter = new Intl.Segmenter(undefined, { granularity: "sentence" });
/** The point after these ends no sentence, or need not. */
const SHORT = /(?:^|[\s("'])(?:mr|mrs|ms|dr|prof|st|vs|etc|e\.g|i\.e|approx|no|nr|inc|ltd|co|jan|feb|mar|apr|jun|jul|aug|sept?|oct|nov|dec|\p{Lu})\.$/iu;
function sentences(piece) {
  const out = [];
  let begun = "";
  for (const { segment } of segmenter.segment(piece)) {
    begun += segment;
    if (SHORT.test(begun.trimEnd())) continue;
    out.push(begun.trim());
    begun = "";
  }
  if (begun.trim()) out.push(begun.trim());
  return out;
}

/** A long sentence in parts: after a comma or the like where there is one, else between words. */
function cut(sentence, first, others) {
  const out = [];
  let rest = sentence;
  for (let max = first; rest.length > max; max = others) {
    const room = rest.slice(0, max + 1), least = max * 0.4;
    let at = Math.max(...[...room.matchAll(/[,;:)\u2013\u2014](?=\s)|[\u3001\uFF0C\uFF1B]/g)].map((m) => m.index + 1), 0);
    if (at < least) at = room.lastIndexOf(" ");
    if (at < least) at = /[\uD800-\uDBFF]/.test(rest[max - 1]) ? max - 1 : max;
    out.push(rest.slice(0, at).trim());
    rest = rest.slice(at).trim();
  }
  if (rest) out.push(rest);
  return out;
}

/** What is said of a message, in order. Empty when there is nothing in it to say. */
function speakable(text) {
  const out = [];
  for (const piece of pieces(String(text ?? "").slice(0, MOST))) for (const sentence of sentences(piece)) out.push(...cut(sentence, out.length ? LONGEST : FIRST, LONGEST).filter((s) => SAYS.test(s)));
  return out;
}

module.exports = { speakable, FIRST, LONGEST };
