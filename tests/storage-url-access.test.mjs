import { expect, test } from "bun:test";
import { backend } from "./events-reads-db.mjs";
import { getStorageUrl, storeFileMetadata } from "../apps/web/convex/core/storage/main.ts";

// A file's URL (convex/core/storage/main.ts getStorageUrl) is for whoever
// may see the file: its uploader. A storage id alone (a resume, a
// recording, another company's attachment) opens nothing, and nobody can
// record someone else's old file as theirs to get there.

const HOUR = 60 * 60 * 1000;

function world() {
  const b = backend({ organizations: [{ name: "Acme" }, { name: "Evil" }] });
  const [acme, evil] = b.tables.organizations.map((o) => o._id);
  const person = (clerkId, orgId) => {
    const userId = b.add("users", { clerkId, email: `${clerkId}@test.com` })._id;
    b.add("memberships", { orgId, userId, status: "active", role: "member" });
    return userId;
  };
  const recruiter = person("clerk_acme", acme);
  person("clerk_acme2", acme);
  person("clerk_evil", evil);
  const file = (age) => {
    const id = b.add("_storage", { size: 1 })._id;
    b.tables._storage.find((f) => f._id === id)._creationTime = Date.now() - age;
    return id;
  };
  const resume = file(3 * HOUR); // another organization's, uploaded long ago, recorded by nobody
  const logo = file(3 * HOUR);
  b.add("storage", { storageId: logo, ownerId: "clerk_acme", fileName: "logo.png", fileType: "image/png" });
  const as = (subject) => ({
    ...b.execution(),
    auth: { getUserIdentity: async () => (subject ? { subject, email: `${subject}@test.com` } : null) },
    storage: { getUrl: async (id) => `https://files.test/${id}` },
  });
  return { b, acme, recruiter, resume, logo, file, as };
}

test("a storage id alone gets no one a URL", async () => {
  const w = world();
  await expect(getStorageUrl._handler(w.as("clerk_evil"), { storageId: w.resume })).rejects.toThrow();
  await expect(getStorageUrl._handler(w.as("clerk_evil"), { storageId: w.logo })).rejects.toThrow();
  await expect(getStorageUrl._handler(w.as(null), { storageId: w.logo })).rejects.toThrow();
});

test("nobody records an old or someone else's file as theirs", async () => {
  const w = world();
  await expect(storeFileMetadata._handler(w.as("clerk_evil"), { storageId: w.resume, fileName: "r.pdf", fileType: "application/pdf" })).rejects.toThrow();
  await expect(storeFileMetadata._handler(w.as("clerk_evil"), { storageId: w.logo, fileName: "l.png", fileType: "image/png" })).rejects.toThrow();
  expect(w.b.tables.storage).toHaveLength(1);
  await expect(getStorageUrl._handler(w.as("clerk_evil"), { storageId: w.resume })).rejects.toThrow();
});

test("the uploader records a fresh upload and reads it back", async () => {
  const w = world();
  const fresh = w.file(60_000);
  await storeFileMetadata._handler(w.as("clerk_acme"), { storageId: fresh, fileName: "a.png", fileType: "image/png" });
  expect(await getStorageUrl._handler(w.as("clerk_acme"), { storageId: fresh })).toBe(`https://files.test/${fresh}`);
  expect(await getStorageUrl._handler(w.as("clerk_acme"), { storageId: w.logo })).toBe(`https://files.test/${w.logo}`);
  // Recording it twice is harmless; a colleague still cannot take it.
  await storeFileMetadata._handler(w.as("clerk_acme"), { storageId: fresh, fileName: "a.png", fileType: "image/png" });
  await expect(storeFileMetadata._handler(w.as("clerk_acme2"), { storageId: fresh, fileName: "a.png", fileType: "image/png" })).rejects.toThrow();
  expect(w.b.tables.storage.filter((r) => r.storageId === fresh)).toHaveLength(1);
});
