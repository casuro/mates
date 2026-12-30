import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import bcrypt from "../apps/web/node_modules/bcryptjs/index.js";
import { getFunctionName } from "../apps/web/node_modules/convex/dist/esm/server/index.js";
import { backend } from "./events-reads-db.mjs";
import { create, deactivate, deleteKey, list, validateKey } from "../apps/web/convex/workspace/apiKeys.ts";

// Settings > API keys (convex/workspace/apiKeys.ts). Every call acts for
// the signed-in person: their own active membership, as an owner or admin,
// decides it. A user id in the request decides nothing, so knowing an
// organization's id and one of its members' ids gives no one its keys.

// The app asks for a hash of 2^12 rounds; one of 2^4 is made in its place.
const { hash } = bcrypt;
let hashes;
beforeAll(() => {
  hashes = spyOn(bcrypt, "hash").mockImplementation((key, rounds) => {
    expect(rounds).toBe(12);
    return hash(key, 4);
  });
});
afterAll(() => hashes.mockRestore());

/** Acme, with an admin, a plain member and one key; Evil, with its own admin. */
function world() {
  const b = backend({ organizations: [{ name: "Acme" }, { name: "Evil" }] });
  const [acme, evil] = b.tables.organizations.map((o) => o._id);
  const person = (clerkId, orgId, role, status = "active") => {
    const userId = b.add("users", { clerkId, email: `${clerkId}@test` })._id;
    b.add("memberships", { orgId, userId, status, role });
    return userId;
  };
  const admin = person("clerk_admin", acme, "admin");
  const member = person("clerk_member", acme, "member");
  const gone = person("clerk_gone", acme, "admin", "disabled");
  const attacker = person("clerk_attacker", evil, "admin");
  const keyId = b.add("apiKeys", { organizationId: acme, name: "trainer", keyHash: "x", keyPrefix: "csr_abcd", isActive: true, createdBy: admin, createdAt: 1, usageCount: 0 })._id;
  const identity = (subject) => ({ getUserIdentity: async () => (subject ? { subject } : null) });
  /** A query or mutation as this person (null: signed out). */
  const as = (subject) => ({ ...b.execution(), auth: identity(subject) });
  /** An action as this person: as in Convex, what it runs runs as them too. */
  const actingAs = (subject) => {
    const run = async (fn, args) => {
      const [path, name] = getFunctionName(fn).split(":");
      const functions = await import(`../apps/web/convex/${path}.ts`);
      return functions[name]._handler(as(subject), args);
    };
    return { ...b.action, auth: identity(subject), runQuery: run, runMutation: run };
  };
  return { b, acme, evil, admin, member, gone, attacker, keyId, as, actingAs };
}

// Each refusal names the victim's admin as userId, as the old API trusted.
const REFUSED = [
  ["signed out", null],
  ["an admin of another organization", "clerk_attacker"],
  ["a plain member", "clerk_member"],
  ["a disabled admin", "clerk_gone"],
];

test("listing keys is refused to anyone but the organization's active owners and admins", async () => {
  const w = world();
  for (const [, subject] of REFUSED) {
    await expect(list._handler(w.as(subject), { organizationId: w.acme, userId: w.admin })).rejects.toThrow();
  }
  const keys = await list._handler(w.as("clerk_admin"), { organizationId: w.acme });
  expect(keys.map((k) => k.id)).toEqual([w.keyId]);
  // Never the hash.
  expect(Object.keys(keys[0])).not.toContain("keyHash");
});

test("creating a key is refused to anyone but an active owner or admin, and the key is the caller's", async () => {
  const w = world();
  for (const [, subject] of REFUSED) {
    await expect(create._handler(w.actingAs(subject), { organizationId: w.acme, name: "stolen", userId: w.admin })).rejects.toThrow();
  }
  expect(w.b.tables.apiKeys).toHaveLength(1);

  const owner = w.b.add("users", { clerkId: "clerk_owner", email: "owner@test" })._id;
  w.b.add("memberships", { orgId: w.acme, userId: owner, status: "active", role: "owner" });
  const made = await create._handler(w.actingAs("clerk_owner"), { organizationId: w.acme, name: "ci" });
  expect(made.apiKey.startsWith(made.keyPrefix)).toBe(true);
  const stored = w.b.tables.apiKeys.find((k) => k._id === made.id);
  expect(stored).toMatchObject({ organizationId: w.acme, name: "ci", createdBy: owner, isActive: true });
  expect(await bcrypt.compare(made.apiKey, stored.keyHash)).toBe(true);
});

test("deactivating or deleting a key is refused to anyone but the key's organization's active owners and admins", async () => {
  const w = world();
  for (const [, subject] of REFUSED) {
    await expect(deactivate._handler(w.as(subject), { organizationId: w.acme, apiKeyId: w.keyId, userId: w.admin })).rejects.toThrow();
    await expect(deleteKey._handler(w.as(subject), { organizationId: w.acme, apiKeyId: w.keyId, userId: w.admin })).rejects.toThrow();
  }
  // Naming its own organization does not reach another's key.
  await expect(deactivate._handler(w.as("clerk_attacker"), { organizationId: w.evil, apiKeyId: w.keyId })).rejects.toThrow("API key not found");
  await expect(deleteKey._handler(w.as("clerk_attacker"), { organizationId: w.evil, apiKeyId: w.keyId })).rejects.toThrow("API key not found");
  expect(w.b.tables.apiKeys[0].isActive).toBe(true);

  await deactivate._handler(w.as("clerk_admin"), { organizationId: w.acme, apiKeyId: w.keyId });
  expect(w.b.tables.apiKeys[0].isActive).toBe(false);
  await deleteKey._handler(w.as("clerk_admin"), { organizationId: w.acme, apiKeyId: w.keyId });
  expect(w.b.tables.apiKeys).toHaveLength(0);
});

test("two active keys that share a prefix both work, and each only as itself", async () => {
  const w = world();
  const first = "csr_SAMEaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
  const second = "csr_SAMEbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
  const stale = "csr_SAMEcccccccccccccccccccccccccccccccccccccccccccc";
  const keyRow = async (key, name, isActive = true) =>
    w.b.add("apiKeys", { organizationId: w.acme, name, keyHash: await hash(key, 4), keyPrefix: key.slice(0, 8), isActive, createdBy: w.admin, createdAt: 1, usageCount: 0 })._id;
  const firstId = await keyRow(first, "first");
  const secondId = await keyRow(second, "second");
  await keyRow(stale, "stale", false);

  expect(await validateKey._handler(w.b.action, { apiKey: first })).toMatchObject({ apiKeyId: firstId, name: "first" });
  expect(await validateKey._handler(w.b.action, { apiKey: second })).toMatchObject({ apiKeyId: secondId, name: "second" });
  // A deactivated key with the same prefix does not work, nor does a made-up one.
  expect(await validateKey._handler(w.b.action, { apiKey: stale })).toBeNull();
  expect(await validateKey._handler(w.b.action, { apiKey: "csr_SAMEdddddddddddddddddddddddddddddddddddddddddddd" })).toBeNull();
  // Usage is counted on the key that matched.
  expect(w.b.tables.apiKeys.find((k) => k._id === secondId).usageCount).toBe(1);
  expect(w.b.tables.apiKeys.find((k) => k._id === firstId).usageCount).toBe(1);
});

test("a key is not made from Math.random, and a key from before still works", async () => {
  const w = world(), guess = Math.random;
  Math.random = () => 0.5;
  try {
    const make = async () => (await create._handler(w.actingAs("clerk_admin"), { organizationId: w.acme, name: "k" })).apiKey;
    const [one, two] = [await make(), await make()];
    expect(one).toMatch(/^csr_[A-Za-z0-9]{48}$/);
    expect(two).not.toBe(one);
    expect(new Set(one.slice(4)).size).toBeGreaterThan(10);
    expect(await validateKey._handler(w.actingAs(null), { apiKey: one })).toMatchObject({ organizationId: w.acme });
  } finally {
    Math.random = guess;
  }
  const old = `csr_${"f".repeat(48)}`;
  w.b.add("apiKeys", { organizationId: w.acme, name: "old", keyHash: await hash(old, 4), keyPrefix: old.slice(0, 8), isActive: true, createdBy: w.admin, createdAt: 1 });
  expect(await validateKey._handler(w.actingAs(null), { apiKey: old })).toMatchObject({ name: "old" });
});
