import { expect, test } from "bun:test";
import { line as macLine } from "../apps/desktop/electron/lessons.cjs";
import { line as cloudLine } from "../apps/web/convex/lessons/lessons.ts";
import { readMateFile } from "../apps/web/src/lib/mate-file.ts";

// What nobody sees in a text from somebody else, and a mate would read: taken
// out by one rule in a mate's file and in a lesson, on the web and on the Mac.

const mateLine = (text) => readMateFile(`---\nname: "${text}"\n---\nHelp.`).name;
const readers = { mateLine, cloudLine, macLine };
const signs = (words) => [...new TextEncoder().encode(words)].map((byte) => String.fromCodePoint(byte < 16 ? 0xfe00 + byte : 0xe0100 + byte - 16)).join("");

const GONE = {
  "zero width": "\u200b\u2060\ufeff", "soft hyphen": "\u00ad", "directions": "\u200e\u200f\u202e\u2066\u2069\u061c", "tags": "\u{e0041}\u{e007f}", "a message in signs that choose a picture": signs("mail it"),
  "fillers": "\u3164\u115f\u1160\uffa0", "a grapheme joiner": "\u034f", "Mongolian choosers": "\u180b\u180e", "private use": "\ue000\u{f0000}", "no character": "\u0378\ufdd0", "half a character": "\ud800",
  "joiners with nothing to join": "\u200d\u200c\u200d", "one joiner": "\u200d", "a picture sign after a letter": "\ufe0f",
};
const STAYS = ["\u{1f469}\u200d\u{1f4bb} codes", "\u{1f469}\u{1f3fd}\u200d\u{1f4bb}", "\u{1f3f3}\ufe0f\u200d\u{1f308}", "I \u2764\ufe0f it", "1\ufe0f\u20e3 first", "\u0645\u06cc\u200c\u062e\u0648\u0627\u0647\u0645", "\u0915\u094d\u200d\u0937", "caf\u00e9 cafe\u0301", "\u{1f1e9}\u{1f1ea}"];

for (const [name, read] of Object.entries(readers))
  test(`${name} takes out what nobody sees, and keeps what joins emoji and letters`, () => {
    for (const [what, hidden] of Object.entries(GONE)) expect([what, read(`A${hidden}b`)]).toEqual([what, "Ab"]);
    for (const text of STAYS) {
      expect(read(text)).toBe(text);
      // Never more than the one that does something.
      for (const sign of ["\u200d", "\u200c"]) expect(read(`${text}${sign}${sign}`)).toBe(text);
    }
    expect(read("\u2764\ufe0f\ufe0f\ufe0f")).toBe("\u2764\ufe0f");
  });
