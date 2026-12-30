import { afterAll, beforeAll, expect, test } from "bun:test";
import { backend } from "./events-reads-db.mjs";

// An organization's domain decides who the first-run page sends to it
// ("ask your admin for an invite") and who it refuses a create form. So an
// organization may only claim the domain of its creator's own signed-in
// email: naming another company's domain would lock that company's people
// out of making their own.

// An edition may let only listed addresses make one (convex/abuse.ts).
let saved;
beforeAll(() => { saved = process.env.SIGNUP_ALLOWED_EMAILS; process.env.SIGNUP_ALLOWED_EMAILS = "eve@evil.io,sam@gmail.com"; });
afterAll(() => {
  if (saved === undefined) delete process.env.SIGNUP_ALLOWED_EMAILS;
  else process.env.SIGNUP_ALLOWED_EMAILS = saved;
});

const { createOrganization } = await import("../apps/web/convex/core/organizations/main.ts");

function world() {
  const b = backend({});
  b.add("users", { clerkId: "clerk_eve", email: "eve@evil.io" });
  const as = (subject, email) => ({
    ...b.execution(),
    auth: { getUserIdentity: async () => ({ subject, email, emailVerified: true }) },
  });
  return { b, as };
}

test("an organization cannot claim a domain that is not its creator's own", async () => {
  const w = world();
  await expect(
    createOrganization._handler(w.as("clerk_eve", "eve@evil.io"), { name: "Acme", domain: "acme.com" }),
  ).rejects.toThrow();
  expect((w.b.tables.organizations ?? []).filter((o) => o.domain === "acme.com")).toHaveLength(0);
});

test("the creator's own domain is kept, in lower case, and with no domain asked none is set", async () => {
  const w = world();
  const id = await createOrganization._handler(w.as("clerk_eve", "eve@evil.io"), { name: "Evil", domain: "Evil.IO" });
  expect(w.b.tables.organizations.find((o) => o._id === id).domain).toBe("evil.io");
  const other = await createOrganization._handler(w.as("clerk_eve", "eve@evil.io"), { name: "Side project" });
  expect(w.b.tables.organizations.find((o) => o._id === other).domain).toBeUndefined();
});

test("a member count from the browser is not stored: the creator is the one member", async () => {
  const w = world();
  const id = await createOrganization._handler(w.as("clerk_eve", "eve@evil.io"), { name: "Evil", memberCount: 5000 });
  expect(w.b.tables.organizations.find((o) => o._id === id).memberCount).toBe(1);
});
