import { shapeOf } from "../apps/web/convex/lib/agentLooks.ts";
import { expect, test } from "bun:test";
import { breakdown, timeline } from "../apps/web/convex/billing/usage.ts";
import { microsFromCredits } from "../apps/web/convex/billing/credits.ts";
import { backend } from "./events-reads-db.mjs";

// Settings > Org usage and Settings > Usage: the
// organization's whole usage is its admins'; a member reads their own
// rows and no one else's. The breakdown splits a window by kind, by
// person and by mate.

const NOW = Date.now();
const WINDOW = { startAt: NOW - 86_400_000, endAt: NOW + 86_400_000 };

function organization(clerkId) {
  const db = backend({}, { identity: clerkId ? { subject: clerkId } : null });
  const org = db.add("organizations", { name: "Mates" });
  const admin = db.add("users", { clerkId: "clerk_admin", email: "admin@acme.example", firstName: "Ada" });
  const member = db.add("users", { clerkId: "clerk_member", email: "member@acme.example", firstName: "Mo" });
  db.add("memberships", { orgId: org._id, userId: admin._id, status: "active", role: "admin" });
  db.add("memberships", { orgId: org._id, userId: member._id, status: "active", role: "member" });
  const mate = db.add("mates", { organizationId: org._id, ownerId: member._id, name: "Chief of Staff", color: "violet" });
  const spend = (credits, fields) =>
    db.add("aiCostEvents", {
      organizationId: org._id,
      occurredAt: NOW,
      costMicros: microsFromCredits(credits),
      model: "z-ai/glm",
      provider: "openrouter",
      siteKey: "x",
      status: "settled",
      ...fields,
    });
  spend(12, { userId: admin._id, costCategory: "Generation" });
  spend(4, { userId: member._id, costCategory: "Research" });
  spend(6, { userId: member._id, costCategory: "Mates", subjectType: "mate", subjectId: mate._id });
  spend(1, { costCategory: "Insights" });
  return { ...db, org, admin, member, mate };
}

test("an admin's breakdown splits the window by kind, by person and by mate", async () => {
  const { execution, org, admin, member, mate } = organization("clerk_admin");
  const result = await breakdown._handler(execution(), { organizationId: org._id, ...WINDOW });

  expect(result.total).toBeCloseTo(23);
  expect(result.humans).toBeCloseTo(16);
  expect(result.agents).toBeCloseTo(6);
  // The row with no person on it is the organization's own.
  expect(result.unattributed).toBeCloseTo(1);
  expect(result.kinds.map((k) => k.kind)).toEqual(["Content", "Mates", "Research", "Other"]);

  // The biggest spender first; a person's total is their own plus their mates'.
  // Each with how many mates they have.
  expect(result.people.map((p) => [p.userId, p.mates, p.own, p.viaMates, p.total])).toEqual([
    [admin._id, 0, 12, 0, 12],
    [member._id, 1, 4, 6, 10],
  ]);
  expect(result.mates).toEqual([
    { mateId: mate._id, name: "Chief of Staff", deleted: false, color: "violet", texture: null, shape: shapeOf(mate), avatar: null, owner: "Mo", credits: 6 },
  ]);
});

test("a mate deleted since it spent is still counted, and marked", async () => {
  const { execution, org, mate } = organization("clerk_admin");
  await execution().db.delete(mate._id);
  const result = await breakdown._handler(execution(), { organizationId: org._id, ...WINDOW });
  expect(result.agents).toBeCloseTo(6);
  expect(result.mates).toMatchObject([{ mateId: mate._id, name: "A deleted mate", deleted: true, owner: "Mo", credits: 6 }]);
});

test("a member gets no breakdown and none of the organization's usage", async () => {
  const { execution, org } = organization("clerk_member");
  expect(await breakdown._handler(execution(), { organizationId: org._id, ...WINDOW })).toBeNull();
  expect(await timeline._handler(execution(), { organizationId: org._id })).toBeNull();
});

test("a member's own usage is their rows only", async () => {
  const { execution, org } = organization("clerk_member");
  const mine = await timeline._handler(execution(), { organizationId: org._id, mine: true });
  const total = mine.days.reduce((sum, d) => sum + Object.values(d.kinds).reduce((a, b) => a + b, 0), 0);
  // Their evaluation and their mate's turn; not the admin's, not the organization's own.
  expect(total).toBeCloseTo(10);
  expect(mine.people.map((p) => p.name)).toEqual(["Mo"]);
});

test("someone outside the organization reads nothing, even their own", async () => {
  const { execution, org } = organization("clerk_stranger");
  expect(await timeline._handler(execution(), { organizationId: org._id, mine: true })).toBeNull();
});
