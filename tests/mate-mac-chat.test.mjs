import { expect, test } from "bun:test";
import { macChatBody } from "../apps/agents/flue/src/mac-chat.ts";

// How a mate is told what was said on its owner's Mac (apps/agents/flue
// src/mac-chat.ts): as background it does not answer, with who said it,
// when, and on which Mac.

const at = Date.UTC(2026, 11, 25, 18, 5);
const page = (more = {}) => ({
  items: [
    { at, deviceName: "Noor's Mac", role: "user", text: "Move it to Thursday" },
    { at: at + 60_000, deviceName: "Noor's Mac", role: "mate", text: "Moved." },
  ],
  left: 0,
  upTo: 2,
  ...more,
});

test("nothing new is no signal", () => {
  expect(macChatBody({ items: [], left: 0, upTo: 4 }, "UTC")).toBeNull();
});

test("it opens with what it is, and says who, when and where, in the owner's time", () => {
  const body = macChatBody(page(), "America/New_York");
  expect(body).toStartWith("Background, not a request: this was said earlier on Noor's Mac,");
  expect(body).toContain("answer the message that was just sent to you");
  // Bun and Node put different words between the day and the time.
  expect(body).toMatch(/\(Fri, Dec 25\D+13:05, on Noor's Mac\) Your owner: Move it to Thursday\n\n\(Fri, Dec 25\D+13:06, on Noor's Mac\) You: Moved\.$/);
  expect(body).not.toContain("not shown");
});

test("it says how many were left out, names each Mac once, and survives an unknown time zone", () => {
  const two = page({ left: 1 });
  two.items[1].deviceName = "Studio";
  const body = macChatBody(two, "Nowhere/Land");
  expect(body).toContain("on Noor's Mac and Studio,");
  expect(body).toContain("(1 earlier message not shown; read_mac_chat has them)");
  expect(body).toContain("18:05");
  expect(macChatBody(page({ left: 3 }), "UTC")).toContain("(3 earlier messages not shown;");
});

test("notes come first under their own heading, and an event is not something the owner wrote", () => {
  const notes = { at, deviceName: "Noor's Mac", role: "mate", text: "Priya likes mornings", kind: "notes" };
  const event = { at, deviceName: "Noor's Mac", role: "user", text: "You said yes: send it", kind: "event" };
  const body = macChatBody(page({ items: [notes, event, page().items[1]] }), "UTC");
  expect(body).toContain("\n\nIts notes on Noor's Mac:\nPriya likes mornings\n\n(");
  expect(body).toContain("Shown to your owner: You said yes: send it");
  // Notes alone: nothing was said, so nothing is claimed to have been.
  const alone = macChatBody(page({ items: [notes] }), "UTC");
  expect(alone).toStartWith("Background, not a request: these are the notes you keep on Noor's Mac");
  expect(alone).toEndWith("Its notes on Noor's Mac:\nPriya likes mornings");
});
