import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import * as phone from "../apps/mobile/src/components/approvals/request.ts";
import * as web from "../apps/web/src/lib/mate-approvals.ts";

const share = { mateId: "ada", mateName: "Ada", requesterName: "Bo Li", outsideAgent: null, scope: "gmail", level: "summary", expiresAt: 1_000 };
const task = { ...share, outsideAgent: "Grok Bot" };

test("an answer means on the phone what it means on the web", () => {
  for (const answer of ["approved", "always", "denied"]) expect(phone.decisionOf(answer)).toEqual(web.decisionOf(answer));
});

test("a chat shows its own mate's requests, as on the web", () => {
  const requests = [share, { ...share, mateId: "bo" }];
  expect(phone.approvalsHere(requests, "ada")).toEqual(web.approvalsHere(requests, "ada"));
  expect(phone.approvalsHere(undefined, "ada")).toEqual([]);
});

test("a level is said in the words of the web's sharing settings", () => {
  const source = readFileSync(new URL("../apps/web/src/components/mates/mate-sharing.tsx", import.meta.url), "utf8").toLowerCase();
  for (const scope of ["google-calendar", "gmail"]) {
    for (const level of ["summary", "full"]) {
      const [title, hint] = phone.levelOf(scope, scope, level).toLowerCase().split(": ");
      expect(source).toContain(`level: "${level}", title: "${title}", hint: "${hint}"`);
    }
  }
  expect(phone.levelOf("notion", "Notion", "full")).toBe("Everything: any of its Notion tools, and what they return");
  expect(phone.levelOf("notion", "Notion", "summary")).toBe("Summary");
});

test("each kind of request says what it asks", () => {
  expect(phone.titleOf(share, "Gmail")).toBe("Bo Li asks Ada to share your Gmail");
  expect(phone.titleOf(task, "")).toBe("Send this task to Grok Bot?");
  expect(phone.rowOf(share, "Gmail")).toEqual({ title: "Bo Li asks Ada", what: "To share Gmail (summary)" });
  expect(phone.rowOf(task, "")).toEqual({ title: "Ada asks to send a task", what: "To Grok Bot" });
});

test("what became of a request", () => {
  expect(phone.doneWords(share, "approved")).toBe("Ada can share it for a day");
  expect(phone.doneWords(task, "always")).toBe("Sent to Grok Bot");
  expect(phone.doneWords(task, "denied")).toBe("Declined");
  expect(phone.goneWords(share, 999)).toBe("The request was already answered");
  expect(phone.goneWords(share, 1_000)).toBe("The request ran out of time");
});

test("time left", () => {
  expect(phone.timeLeft(59 * 60_000, 0)).toBe("59 min left");
  expect(phone.timeLeft(20 * 3_600_000, 0)).toBe("20 h left");
  expect(phone.timeLeft(0, 5)).toBe("0 min left");
});

test("a tapped approval opens the mate's chat, where it is answered", () => {
  expect(phone.mateToOpen({ accountId: "o", channelId: "c", sender: "ada" })).toBe("ada");
  expect(phone.mateToOpen({ accountId: "o", mateId: "ada", sender: "ada" })).toBe("ada");
  expect(phone.mateToOpen({ channelId: "c" })).toBeNull();
});
