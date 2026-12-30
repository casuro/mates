import { afterEach, expect, setSystemTime, test } from "bun:test";
import { create, get, list, remove, update } from "../apps/web/convex/mates/index.ts";
import { UNUSED_FOR_MS, SWEEP_BATCH, sweep } from "../apps/web/convex/mates/avatarCleanup.ts";
import { mates as directoryMates } from "../apps/web/convex/mates/directory.ts";
import { mateImage } from "../apps/web/convex/mates/push.ts";
import { deleteMine, purgeStep } from "../apps/web/convex/core/users/deletion.ts";
import { backend } from "./micro-apps-db.mjs";

// A mate wearing an avatar of its own (convex/lib/mateAvatar.ts): who may
// put one on, what takes it off, who sees it, and when its files go.

afterEach(() => setSystemTime());

const NOW = new Date("2026-12-28T12:00:00Z");

function world() {
  setSystemTime(NOW);
  const b = backend({});
  // A row as it was read, as Convex gives it: a later patch does not change it.
  const live = b.ctx.db.get;
  b.ctx.db.get = async (id) => structuredClone(await live(id));
  const files = new Set();
  const file = () => {
    const { _id } = b.add("_storage", { contentType: "image/png", size: 10 });
    files.add(_id);
    return _id;
  };
  b.ctx.storage.getUrl = async (id) => (files.has(id) ? `https://files.test/${id}` : null);
  b.ctx.storage.delete = async (id) => {
    if (!files.delete(id)) throw new Error(`No such file: ${id}`);
    await b.ctx.db.delete(id);
  };
  const org = b.add("organizations", { name: "Acme", memberCount: 2, plan: "start" });
  const person = (clerkId, role) => {
    const user = b.add("users", { clerkId, email: `${clerkId}@acme.test` });
    b.add("memberships", { orgId: org._id, userId: user._id, role, status: "active" });
    return user;
  };
  const pat = person("pat", "member");
  const sam = person("sam", "owner");
  /** An avatar with four files: a draft, the master, and two of its states. */
  const avatar = (more = {}) =>
    b.add("mateAvatars", {
      organizationId: org._id,
      userId: pat._id,
      by: "cloud",
      words: "a fox",
      references: [],
      drafts: [{ storageId: file() }],
      master: file(),
      status: "making",
      states: { standing: { status: "ready", storageId: file() }, laptop: { status: "ready", storageId: file() }, phone: { status: "making" } },
      createdAt: Date.now(),
      updatedAt: Date.now(),
      ...more,
    });
  const make = (more = {}, as = "pat") => b.call(create, { organizationId: org._id, name: "Scout", instructions: "Find things", shape: "koala", ...more }, as);
  const edit = (mateId, patch, as = "pat") => b.call(update, { mateId, ...patch }, as);
  const row = (id) => b.ctx.db.get(id);
  return { b, files, org, sam, avatar, make, edit, row };
}

const face = (a) => {
  const at = (state) => `https://files.test/${a.states[state].storageId}`;
  return { avatarId: a._id, standing: at("standing"), laptop: at("laptop"), phone: at("standing") };
};

test("a mate made with an avatar keeps its animal, and every reader gets both", async () => {
  const w = world();
  const a = w.avatar();
  const seen = face(a);
  const mateId = await w.make({ avatarId: a._id });
  expect(await w.row(mateId)).toMatchObject({ shape: "koala", avatarId: a._id });
  expect((await w.row(a._id)).usedAt).toBe(NOW.getTime());
  expect(await w.b.call(get, { mateId }, "pat")).toMatchObject({ shape: "koala", avatar: seen });
  expect((await w.b.call(list, { organizationId: w.org._id }, "pat"))[0].avatar).toEqual(seen);
  expect((await w.b.call(directoryMates, { organizationId: w.org._id }, "pat"))[0].look).toMatchObject({ shape: "koala", avatar: seen });
  expect(await mateImage(w.b.ctx, await w.row(mateId))).toBe(seen.standing);

  const plain = await w.make({ avatarId: null });
  expect((await w.b.call(get, { mateId: plain }, "pat")).avatar).toBeNull();
});

test("only an avatar of its owner's, in the same organization, with a picture, can be worn", async () => {
  const w = world();
  const other = w.b.add("organizations", { name: "Other" });
  const mateId = await w.make();
  for (const more of [{ userId: w.sam._id }, { organizationId: other._id }, { status: "drafted", states: undefined }]) {
    const a = w.avatar(more);
    await expect(w.make({ avatarId: a._id })).rejects.toThrow("This avatar");
    await expect(w.edit(mateId, { name: "New", avatarId: a._id })).rejects.toThrow("This avatar");
    expect((await w.row(a._id)).usedAt).toBeUndefined();
  }
  await expect(w.edit(mateId, { avatarId: w.avatar()._id }, "sam")).rejects.toThrow("Not authorized");
  expect((await w.row(mateId)).name).toBe("Scout");
  expect((await w.row(mateId)).avatarId).toBeUndefined();
});

test("another animal or null takes the avatar off and deletes it; a rename with the same animal does not", async () => {
  for (const patch of [{ shape: "penguin" }, { avatarId: null }, { shape: "koala", avatarId: null }]) {
    const w = world();
    const a = w.avatar();
    const mateId = await w.make({ avatarId: a._id });
    await w.edit(mateId, { name: "Renamed", shape: "koala" });
    expect((await w.row(mateId)).avatarId).toBe(a._id);

    await w.edit(mateId, patch);
    expect((await w.row(mateId)).shape).toBe(patch.shape ?? "koala");
    expect((await w.row(mateId)).avatarId).toBeUndefined();
    expect(await w.row(a._id)).toBeNull();
    expect(w.files.size).toBe(0);
  }
});

test("a mate with no shape saved keeps its avatar when an app names the round body it had", async () => {
  const w = world();
  const a = w.avatar();
  const mateId = await w.make({ shape: undefined, avatarId: a._id });
  await w.edit(mateId, { name: "Renamed", shape: "cercle" });
  expect((await w.row(mateId)).avatarId).toBe(a._id);
});

test("an avatar changed for another goes, and one a second mate wears stays until that mate goes", async () => {
  const w = world();
  const [first, second] = [w.avatar(), w.avatar()];
  const mateId = await w.make({ avatarId: first._id });
  const twin = await w.make({ avatarId: first._id });
  await w.edit(mateId, { shape: "penguin", avatarId: second._id });
  expect((await w.row(mateId)).avatarId).toBe(second._id);
  expect(await w.row(first._id)).not.toBeNull();
  await w.b.call(remove, { mateId: twin }, "pat");
  expect(await w.row(first._id)).toBeNull();
  expect(await w.row(second._id)).not.toBeNull();
  await w.b.call(remove, { mateId }, "pat");
  expect(w.files.size).toBe(0);
});

test("avatars nobody wears go a day after their last change, a batch at a time", async () => {
  const w = world();
  const worn = w.avatar();
  await w.make({ avatarId: worn._id });
  for (let i = 0; i < SWEEP_BATCH + 2; i++) w.avatar();
  setSystemTime(new Date(NOW.getTime() + UNUSED_FOR_MS - 1000));
  const fresh = w.avatar();
  await w.b.call(sweep, {});
  expect(w.b.rows("mateAvatars")).toHaveLength(SWEEP_BATCH + 4);

  setSystemTime(new Date(NOW.getTime() + UNUSED_FOR_MS + 1000));
  await w.b.call(sweep, {});
  expect(w.b.scheduled.map((job) => job.name)).toContain("mates/avatarCleanup:sweep");
  await w.b.drain(["mates/avatarCleanup:sweep"]);
  expect(w.b.rows("mateAvatars").map((a) => a._id).sort()).toEqual([worn._id, fresh._id].sort());
  // The worn one let go of its draft when it was put on.
  expect(w.files.size).toBe(3 + 4);
});

test("a person who leaves takes their avatars and files, worn or not; a teammate's stay", async () => {
  const w = world();
  const theirs = w.avatar({ userId: w.sam._id });
  await w.make({ avatarId: w.avatar()._id });
  w.avatar();
  await w.b.call(deleteMine, {}, "pat");
  expect(w.b.rows("mateAvatars").map((a) => a._id)).toEqual([theirs._id]);
  expect(w.files.size).toBe(4);
});

test("an organization's purge deletes every file of its avatars", async () => {
  const w = world();
  w.avatar();
  w.avatar({ userId: w.sam._id });
  await w.b.call(purgeStep, { organizationId: w.org._id, step: 0 });
  await w.b.drain(["core/users/deletion:purgeStep"]);
  expect(w.b.rows("mateAvatars")).toEqual([]);
  expect(w.files.size).toBe(0);
});
