import { afterAll, beforeAll, expect, test } from "bun:test";
import schema from "../apps/web/convex/schema.ts";
import { get, record, uploadUrl } from "../apps/web/convex/mates/mateProfiles.ts";
import { backend } from "./events-reads-db.mjs";

// A backup of one mate view's Chrome profile is one mateProfiles row per
// workspace key and display; a newer backup replaces the row and deletes the
// archive it replaces from storage, so a desktop keeps one copy of each
// profile however often it is backed up.

const SECRET = "test-secret";
let saved;
beforeAll(() => {
  saved = process.env.FLUE_AGENT_SECRET;
  process.env.FLUE_AGENT_SECRET = SECRET;
});
afterAll(() => {
  if (saved === undefined) delete process.env.FLUE_AGENT_SECRET;
  else process.env.FLUE_AGENT_SECRET = saved;
});

// The test database, with a storage that remembers what was deleted.
function world() {
  const db = backend();
  const deleted = [];
  const ctx = () => {
    const c = db.execution();
    c.storage = {
      delete: async (id) => void deleted.push(id),
      getUrl: async (id) => `https://storage.test/${id}`,
      generateUploadUrl: async () => "https://upload.test/once",
    };
    return c;
  };
  return { db, deleted, ctx };
}

const backup = (extra = {}) => ({
  secret: SECRET,
  workspaceKey: "orgs:acme:users:jo",
  display: 10,
  storageId: "_storage:a",
  hash: "a".repeat(64),
  bytes: 6_400_000,
  chromeMajor: "149",
  ...extra,
});

test("one row per workspace and display, the replaced archive deleted", async () => {
  const { db, deleted, ctx } = world();
  const first = await record._handler(ctx(), backup());
  const again = await record._handler(ctx(), backup({ storageId: "_storage:b", hash: "b".repeat(64), bytes: 7_000_000 }));
  expect(again).toBe(first);
  expect(db.tables.mateProfiles).toHaveLength(1);
  expect(db.tables.mateProfiles[0]).toMatchObject({ storageId: "_storage:b", hash: "b".repeat(64), bytes: 7_000_000 });
  expect(deleted).toEqual(["_storage:a"]);
});

test("another display or another workspace is its own row, and deletes nothing", async () => {
  const { db, deleted, ctx } = world();
  await record._handler(ctx(), backup());
  await record._handler(ctx(), backup({ display: 11, storageId: "_storage:c" }));
  await record._handler(ctx(), backup({ display: 0, storageId: "_storage:d", chromeMajor: "" }));
  await record._handler(ctx(), backup({ workspaceKey: "orgs:acme:users:ann", storageId: "_storage:e" }));
  expect(db.tables.mateProfiles).toHaveLength(4);
  expect(deleted).toEqual([]);
});

test("recording the same archive again keeps it", async () => {
  const { deleted, ctx } = world();
  await record._handler(ctx(), backup());
  await record._handler(ctx(), backup());
  expect(deleted).toEqual([]);
});

test("the backup reads back with a download URL, and nothing for a display never backed up", async () => {
  const { ctx } = world();
  await record._handler(ctx(), backup());
  const found = await get._handler(ctx(), { secret: SECRET, workspaceKey: "orgs:acme:users:jo", display: 10 });
  expect(found).toMatchObject({ hash: "a".repeat(64), bytes: 6_400_000, chromeMajor: "149", url: "https://storage.test/_storage:a" });
  expect(await get._handler(ctx(), { secret: SECRET, workspaceKey: "orgs:acme:users:jo", display: 12 })).toBeNull();
});

test("the server secret is required for every call", async () => {
  const { ctx } = world();
  await expect(record._handler(ctx(), backup({ secret: "nope" }))).rejects.toThrow("Invalid server secret");
  await expect(uploadUrl._handler(ctx(), { secret: "nope" })).rejects.toThrow("Invalid server secret");
  await expect(get._handler(ctx(), { secret: "nope", workspaceKey: "k", display: 10 })).rejects.toThrow("Invalid server secret");
  expect(await uploadUrl._handler(ctx(), { secret: SECRET })).toBe("https://upload.test/once");
});

test("the table is indexed by workspace key and display", () => {
  const indexes = Object.fromEntries(schema.tables.mateProfiles.indexes.map((i) => [i.indexDescriptor, i.fields]));
  expect(indexes.by_workspace_display).toEqual(["workspaceKey", "display"]);
});
