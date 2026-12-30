import { expect, test } from "bun:test";
import { backend } from "./events-reads-db.mjs";

// An organization's records are read and changed by its own active members
// (and admins, for changes), whoever else holds its id: being signed in to
// Casuro, which every person with a personal account is, is not enough.

function world() {
  const b = backend({ organizations: [{ name: "Acme", domain: "acme.com" }, { name: "Evil" }] });
  const [acme, evil] = b.tables.organizations.map((o) => o._id);
  const person = (clerkId, orgId, role = "member") => {
    const userId = b.add("users", { clerkId, email: `${clerkId}@test.com` })._id;
    b.add("memberships", { orgId, userId, status: "active", role });
    return userId;
  };
  const admin = person("clerk_admin", acme, "admin");
  const member = person("clerk_member", acme);
  const attacker = person("clerk_evil", evil, "owner");
  const as = (subject) => ({
    ...b.execution(),
    auth: { getUserIdentity: async () => (subject ? { subject, email: `${subject}@test.com` } : null) },
  });
  return { b, acme, evil, admin, member, attacker, as };
}

test("the organization row is its members'; a stranger gets nothing of it by id or by domain", async () => {
  const { getOrganizationById, getOrganizationByDomain, getOrganizationFace } = await import("../apps/web/convex/core/organizations/main.ts");
  const w = world();
  w.b.tables.organizations[0].website = "inside.acme.com";
  expect(await getOrganizationById._handler(w.as("clerk_evil"), { id: w.acme })).toBeNull();
  expect(await getOrganizationById._handler(w.as(null), { id: w.acme })).toBeNull();
  // The sign-in domain check learns which organization it is, nothing more.
  expect(await getOrganizationByDomain._handler(w.as(null), { domain: "ACME.com" })).toEqual({ _id: w.acme, name: "Acme", slug: undefined });
  // A candidate's page shows the name and logo.
  expect(await getOrganizationFace._handler(w.as(null), { id: w.acme })).toEqual({ _id: w.acme, name: "Acme", imageUrl: undefined });
  // A member reads the whole row.
  expect(await getOrganizationById._handler(w.as("clerk_member"), { id: w.acme })).toMatchObject({ name: "Acme", website: "inside.acme.com" });
});

