import { expect, test } from "bun:test";
import { ensureOwnOrganization, OWN_ORGANIZATION_NAME } from "../apps/web/convex/core/organizations/main.ts";
import { getOrCreateIndividualAccount } from "../apps/web/convex/core/organizations/individual.ts";
import { walletStanding } from "../apps/web/convex/billing/credits.ts";
import { EXECUTIVE_ASSISTANT } from "../apps/web/convex/mates/defaults.ts";
import { backend } from "./events-reads-db.mjs";

// Everybody starts with an organization (core/organizations/main.ts
// ensureOwnOrganization): someone signed in who belongs to none is given
// one of their own, made the way any organization is.

function world(user = {}, more = {}) {
  const w = backend(more, { identity: { subject: "clerk_pat" } });
  const pat = w.add("users", { clerkId: "clerk_pat", email: "pat.lee@gmail.com", firstName: "Pat", lastName: "Lee", ...user });
  return { ...w, pat };
}

test("signing up with no organization gives the person their own, as its owner, as a new organization is made", async () => {
  const w = world();
  const orgId = await ensureOwnOrganization._handler(w.execution(), {});

  const [org] = w.tables.organizations;
  expect(org._id).toBe(orgId);
  // Always the same name, whoever they are; they can rename it.
  expect(OWN_ORGANIZATION_NAME).toBe("Default organization");
  expect(org).toMatchObject({ name: "Default organization", memberCount: 1 });
  for (const field of ["kind", "individualOwnerId", "individualStartedAt", "domain", "trialEndsAt"]) expect(field in org).toBe(false);
  expect(w.tables.memberships).toEqual([
    expect.objectContaining({ orgId, userId: w.pat._id, role: "owner", status: "active", invitedByUserId: w.pat._id }),
  ]);
  // A new seat's default mate.
  expect(w.tables.mates).toEqual([expect.objectContaining({ organizationId: orgId, ownerId: w.pat._id, name: EXECUTIVE_ASSISTANT.name })]);
  // Nothing limits what they may spend.
  expect(await walletStanding(w.execution(), org, w.pat._id)).toMatchObject({ canSpend: true });
});

test("asking again, or already belonging somewhere, makes nothing new", async () => {
  const w = world();
  const first = await ensureOwnOrganization._handler(w.execution(), {});
  expect(await ensureOwnOrganization._handler(w.execution(), {})).toBe(first);
  expect(w.tables.organizations).toHaveLength(1);

  const invited = world({}, { organizations: [{ name: "Acme" }] });
  const acme = invited.tables.organizations[0];
  invited.add("memberships", { orgId: acme._id, userId: invited.pat._id, role: "member", status: "active" });
  expect(await ensureOwnOrganization._handler(invited.execution(), {})).toBe(acme._id);
  expect(invited.tables.organizations).toHaveLength(1);
});

test("the name does not depend on the person", async () => {
  const w = world({ firstName: undefined, lastName: undefined });
  await ensureOwnOrganization._handler(w.execution(), {});
  expect(w.tables.organizations[0].name).toBe("Default organization");

});

test("the iPhone app's old address makes the same organization", () => {
  expect(getOrCreateIndividualAccount).toBe(ensureOwnOrganization);
});
