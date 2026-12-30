import { expect, test } from "bun:test";
import { parseMentions } from "../apps/web/convex/lib/mateRooms.ts";
import { insertMention, mentionMatches, mentionQuery } from "../apps/mobile/src/lib/mentions.ts";

// Typing "@" in a channel on the phone offers who is in it and puts the
// name in; the server then reads that name as a mention. These hold the
// two ends together.

const members = [
  { principalId: "agent:1", name: "Executive Assistant" },
  { principalId: "agent:2", name: "E2E Browser" },
  { principalId: "user:1", name: "Noor Haddad" },
];

test("an @ that starts a word is a mention being typed", () => {
  expect(mentionQuery("@", 1)).toEqual({ at: 0, query: "" });
  expect(mentionQuery("ask @exe", 8)).toEqual({ at: 4, query: "exe" });
  expect(mentionQuery("ask @Executive As", 17)).toEqual({ at: 4, query: "Executive As" });
});

test("an @ inside a word, or with a line break after it, is not", () => {
  expect(mentionQuery("mail noora@casuro", 17)).toBeNull();
  expect(mentionQuery("@exe\nmore", 9)).toBeNull();
  expect(mentionQuery("no mention here", 15)).toBeNull();
});

test("only the text before the cursor counts", () => {
  expect(mentionQuery("@exe and more", 4)).toEqual({ at: 0, query: "exe" });
});

test("matches start with what was typed, then any word of a name that does", () => {
  expect(mentionMatches("", members).map((m) => m.name)).toEqual(["Executive Assistant", "E2E Browser", "Noor Haddad"]);
  expect(mentionMatches("e", members).map((m) => m.name)).toEqual(["Executive Assistant", "E2E Browser"]);
  expect(mentionMatches("bro", members).map((m) => m.name)).toEqual(["E2E Browser"]);
  expect(mentionMatches("zzz", members)).toEqual([]);
});

test("a name typed out in full, with the sentence going on, offers nobody", () => {
  expect(mentionMatches("E2E Browser what is", members)).toEqual([]);
  expect(mentionMatches("E2E Browser", members).map((m) => m.name)).toEqual(["E2E Browser"]);
});

test("picking a member writes a mention the server reads", () => {
  const typed = "ask @exe";
  const mention = mentionQuery(typed, typed.length);
  const { text, cursor } = insertMention(typed, typed.length, mention, "Executive Assistant");
  expect(text).toBe("ask @Executive Assistant ");
  expect(cursor).toBe(text.length);
  expect(parseMentions(`${text}what is 2 plus 2?`, members)).toEqual(["agent:1"]);
});

test("picking in the middle of a message keeps what follows", () => {
  const typed = "@e please reply";
  const mention = mentionQuery(typed, 2);
  expect(insertMention(typed, 2, mention, "E2E Browser").text).toBe("@E2E Browser please reply");
});
