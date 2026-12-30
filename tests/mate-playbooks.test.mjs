import { expect, test } from "bun:test";
import { createFromPlaybook } from "../apps/web/convex/mates/index.ts";
import { MATE_PLAYBOOKS } from "../apps/web/convex/mates/playbooks.ts";
import { EXECUTIVE_ASSISTANT } from "../apps/web/convex/mates/defaults.ts";
import { MASCOT_CHARACTER_IDS } from "../apps/web/convex/lib/agentLooks.ts";
import { backend } from "./events-reads-db.mjs";

// Mates off the shelf (convex/mates/playbooks.ts): three, each made into an
// ordinary mate.

function world() {
  const db = backend({}, { identity: { subject: "clerk_ada" } });
  const ada = db.add("users", { clerkId: "clerk_ada", email: "ada@acme.example" });
  const org = db.add("organizations", { name: "Mates" });
  db.add("memberships", { orgId: org._id, userId: ada._id, status: "active", role: "owner" });
  return { ...db, ada, org };
}

test("every organization is offered the same three, each a character", () => {
  expect(MATE_PLAYBOOKS.map((p) => p.name)).toEqual([EXECUTIVE_ASSISTANT.name, "Chief of Staff", "Sales Navigator"]);
  for (const playbook of MATE_PLAYBOOKS) {
    expect(MASCOT_CHARACTER_IDS).toContain(playbook.character);
    expect(playbook.instructions.length).toBeGreaterThan(80);
  }
  expect(new Set(MATE_PLAYBOOKS.map((p) => p.id)).size).toBe(MATE_PLAYBOOKS.length);
});

test("taking one makes a mate with its brief and character, and a second press makes no twin", async () => {
  const w = world();
  const args = { organizationId: w.org._id, playbookId: "chief-of-staff", timezone: "Europe/Paris", locale: "fr-FR" };
  const mateId = await createFromPlaybook._handler(w.execution(), args);
  expect(w.tables.mates).toMatchObject([
    {
      _id: mateId,
      organizationId: w.org._id,
      ownerId: w.ada._id,
      name: "Chief of Staff",
      shape: "penguin",
      model: EXECUTIVE_ASSISTANT.model,
      timezone: "Europe/Paris",
      locale: "fr-FR",
    },
  ]);
  expect(w.tables.mates[0].instructions).toContain("You are my chief of staff");
  expect(await createFromPlaybook._handler(w.execution(), args)).toBe(mateId);
  expect(w.tables.mates).toHaveLength(1);
});

test("only a playbook on the shelf is on offer", async () => {
  const w = world();
  const take = (organizationId, playbookId) => createFromPlaybook._handler(w.execution(), { organizationId, playbookId });
  await expect(take(w.org._id, "event-hunter")).rejects.toThrow("That mate is not on offer here");
  await expect(take(w.org._id, "no-such-mate")).rejects.toThrow("That mate is not on offer here");
  expect(w.tables.mates ?? []).toHaveLength(0);
  await take(w.org._id, "sales-navigator");
  expect(w.tables.mates).toMatchObject([{ name: "Sales Navigator", shape: "elephant" }]);
});
