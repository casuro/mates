// What a message carries to the server beside the person's words. The server has no field for either, so both go into its text, where the
// mate reads them and the web and the iPhone app show them as they are, and are taken out again here:
//   the message it answers, as a quote at its head: `Item.reply`;
//   what was said in the same chat while the mate ran on this Mac (../pairs.cjs), at its end. No chat of this app draws that.

const MOST = 2000; // characters of the message answered
/** Written by the person to the mate: "my" is the person's own message. */
const HEAD = { user: "> From my message:", mate: "> From your message:" };
const FROM = "--- Earlier in this chat, as background and not as a request ---", TO = "--- End of the background ---";

const lines = (text) => String(text).replace(/\r\n?/g, "\n").trim().split("\n");
const quoted = (text) => { const all = lines(text).join("\n"); return (all.length > MOST ? `${all.slice(0, MOST - 1).trimEnd()}…` : all).split("\n").map((l) => l.trimEnd()); };

/** `text` as it is sent. `reply`: { kind, text } of the message answered. `background`: what was said, already chosen and cut. */
function pack(text, { reply, background } = {}) {
  const head = reply ? `${HEAD[reply.kind]}\n${quoted(reply.text).map((l) => (l ? `> ${l}` : ">")).join("\n")}\n\n` : "";
  // A line in it that looks like the end must not be one: what followed would be read as the person's.
  const told = background && lines(background).map((l) => (/^\s*---/.test(l) ? `  ${l.trim()}` : l)).join("\n");
  return `${head}${text}${told ? `\n\n${FROM}\n${told}\n${TO}` : ""}`;
}

/** What `pack` made, taken apart again: { text, reply?: { kind, text } }. Any other message is its own text. */
function unpack(sent) {
  let text = String(sent), reply;
  if (text.endsWith(`\n${TO}`)) { const at = text.lastIndexOf(`\n\n${FROM}\n`); if (at > 0) text = text.slice(0, at); }
  const all = text.split("\n"), kind = Object.keys(HEAD).find((k) => HEAD[k] === all[0]);
  if (kind) {
    const end = all.findIndex((l, i) => i && !l.startsWith(">")), rest = end > 1 && all[end] === "" ? all.slice(end + 1).join("\n").trim() : "";
    if (rest) { reply = { kind, text: all.slice(1, end).map((l) => l.replace(/^> ?/, "")).join("\n") }; text = rest; }
  }
  return reply ? { text, reply } : { text };
}

/** The id of the message a reply answers: the last of `items` with those words, or "" when it is not among them, as when it is further back than what is loaded. */
const answered = (items, reply) => items.findLast((i) => i.kind === reply.kind && quoted(i.text).join("\n") === reply.text)?.id || "";

/** The chat's items, each message of the person's taken apart. */
function readBack(items) {
  const out = [];
  for (const item of items) {
    if (item.kind !== "user") { out.push(item); continue; }
    const { text, reply } = item.reply ? item : unpack(item.text);
    out.push({ ...item, text, ...(reply ? { reply: { id: answered(out, reply), kind: reply.kind, text: reply.text } } : {}) });
  }
  return out;
}

module.exports = { pack, unpack, answered, readBack };
