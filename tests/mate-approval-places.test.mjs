import { expect, test } from "bun:test";
import { approvalsElsewhere, approvalsHere, decisionOf } from "../apps/web/src/lib/mate-approvals.ts";

// An approval is on the screen once: above the prompt in its own mate's
// chat, in the sidebar on every other page.

const requests = [
  { approvalId: "1", mateId: "ada" },
  { approvalId: "2", mateId: "bo" },
  { approvalId: "3", mateId: "ada" },
];
const ids = (list) => list.map((r) => r.approvalId);

test("a mate's chat shows its own approvals, in order, and the sidebar the others", () => {
  expect(ids(approvalsHere(requests, "ada"))).toEqual(["1", "3"]);
  expect(ids(approvalsElsewhere(requests, "/mates/ada"))).toEqual(["2"]);
});

test("away from a mate's chat the sidebar shows them all", () => {
  for (const path of ["/", "/settings/outside-agents", "/mates/channels/ada", "/mates/adam"]) {
    expect(ids(approvalsElsewhere(requests, path))).toEqual(["1", "2", "3"]);
  }
});

test("nothing is shown while the requests load", () => {
  expect(approvalsHere(undefined, "ada")).toEqual([]);
  expect(approvalsElsewhere(undefined, "/")).toEqual([]);
});

test("always allow approves this one and says so; the other answers never do", () => {
  expect(decisionOf("always")).toEqual({ decision: "approved", always: true });
  expect(decisionOf("approved")).toEqual({ decision: "approved" });
  expect(decisionOf("denied")).toEqual({ decision: "denied" });
});
