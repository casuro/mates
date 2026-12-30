import { expect, test } from "bun:test";
import { callLength, callLine, callParty, usNumber } from "../apps/web/src/lib/mate-chat/phone.ts";
import { formatUsNumber } from "../apps/web/convex/lib/matePhone.ts";

// How a mate's calls read on the web's Phone tab and the phone's mate card
// (apps/web/src/lib/mate-chat/phone.ts).

test("a number reads the same from the shared folder as from Convex", () => {
  for (const number of ["+14155550123", "+442071838750", "anonymous", ""]) {
    expect(usNumber(number)).toBe(formatUsNumber(number));
  }
  expect(usNumber("+14155550123")).toBe("(415) 555-0123");
});

test("a call's line says what became of it, how long it was and what it was about", () => {
  expect(callLine({ outcome: "answered", endedAt: 2, seconds: 65, summary: "Booked Friday" })).toBe("Answered · 1m 5s · Booked Friday");
  expect(callLine({ outcome: "missed", endedAt: 2 })).toBe("Missed");
  expect(callLine({ outcome: "voicemail", endedAt: 2, seconds: 9 })).toBe("Voicemail · 9s");
  // An outcome with no words of its own reads as itself.
  expect(callLine({ outcome: "parked", endedAt: 2, seconds: 9 })).toBe("parked · 9s");
  expect(callLine({})).toBe("On the line");
  expect(callLength(0)).toBe("");
});

test("the other end is the owner, a withheld number, or the number", () => {
  expect(callParty({ role: "owner", otherParty: "+14155550123" })).toBe("You");
  expect(callParty({ role: "guest", otherParty: "anonymous" })).toBe("Withheld");
  expect(callParty({ role: "guest", otherParty: "+14155550123" })).toBe("(415) 555-0123");
});
