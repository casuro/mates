import { describe, expect, test } from "bun:test";
import { offers, tokenRanges, typingToken } from "../apps/web/src/lib/mentions.ts";

// The one message box's mentions (components/kokonutui/ai-composer.tsx):
// what is being typed after a trigger, what it offers, and where a picked
// mention sits in the text.
const members = [
  { id: "a", text: "Ops" },
  { id: "b", text: "Ops Team" },
  { id: "c", text: "Ana Lima" },
];

describe("mentions", () => {
  test("the word typed after a trigger, at the caret", () => {
    expect(typingToken("hi @an", 6, "@")).toEqual({ start: 3, query: "an" });
    expect(typingToken("@", 1, "@")).toEqual({ start: 0, query: "" });
    expect(typingToken("mail@an", 7, "@")).toBeNull();
    expect(typingToken("hi @ana lima", 12, "@")).toBeNull();
  });

  test("offers on the start of the text or of any of its words", () => {
    expect(offers(members[2], "li")).toBe(true);
    expect(offers(members[2], "ima")).toBe(false);
  });

  test("the longest mention wins and must end a word", () => {
    const text = "ask @Ops Team and @ops, not @opsx";
    expect(tokenRanges(text, "@", members).map((r) => [r.token.id, text.slice(r.start, r.end)])).toEqual([
      ["b", "@Ops Team"],
      ["a", "@ops"],
    ]);
  });
});
