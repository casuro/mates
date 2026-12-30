import { expect, test } from "bun:test";
import { create, update } from "../apps/web/convex/mates/index.ts";
import { MATE_COLORS } from "../apps/web/convex/mates/defaults.ts";
import { COLOR_CHOICES } from "../apps/web/src/components/panel/agent-visuals.ts";
import { MASCOT_CHARACTERS, helperLook, mascotCharacter, shapeOf } from "../apps/web/convex/lib/agentLooks.ts";
import { existsSync } from "node:fs";

// A mate's look, its colour and its animal, is stored by id
// and checked on the way in, so a hand-made request cannot put an arbitrary
// string where the client expects a known one. Materials and shapes from before
// are still taken.

class MemoryDb {
  constructor(rows = {}) {
    this.rows = Object.fromEntries(
      Object.entries(rows).map(([table, values]) => [table, values.map((row) => ({ ...row }))]),
    );
  }

  async get(id) {
    return Object.values(this.rows).flat().find((row) => row._id === id) ?? null;
  }

  async patch(id, value) {
    const row = await this.get(id);
    if (!row) throw new Error(`Missing row: ${id}`);
    Object.assign(row, value);
  }

  query(table) {
    const filters = [];
    const result = () =>
      (this.rows[table] ?? []).filter((row) => filters.every(([field, value]) => row[field] === value));
    const terminal = {
      first: async () => result()[0] ?? null,
      unique: async () => result()[0] ?? null,
      collect: async () => result(),
    };
    return {
      ...terminal,
      withIndex: (_name, build) => {
        const q = { eq: (field, value) => (filters.push([field, value]), q) };
        build(q);
        return terminal;
      },
    };
  }
}

const owner = { _id: "users:owner", clerkId: "clerk-owner", email: "owner@example.com" };
const organization = { _id: "organizations:team", memberCount: 1, plan: "start" };
const mate = {
  _id: "mates:1",
  organizationId: organization._id,
  ownerId: owner._id,
  name: "Scout",
  instructions: "Find things",
};

function context() {
  return {
    auth: { getUserIdentity: async () => ({ subject: owner.clerkId }) },
    db: new MemoryDb({
      users: [owner],
      organizations: [organization],
      memberships: [
        { _id: "memberships:owner", orgId: organization._id, userId: owner._id, role: "owner", status: "active" },
      ],
      mates: [mate],
    }),
  };
}

test("a mate's owner can dress it in a material and take it off again", async () => {
  const ctx = context();
  await update._handler(ctx, { mateId: mate._id, texture: "fur" });
  expect((await ctx.db.get(mate._id)).texture).toBe("fur");

  await update._handler(ctx, { mateId: mate._id, texture: "" });
  expect((await ctx.db.get(mate._id)).texture).toBeUndefined();
});

test("an unknown material is refused", async () => {
  const ctx = context();
  await expect(update._handler(ctx, { mateId: mate._id, texture: "velvet" })).rejects.toThrow(
    "Unknown material: velvet",
  );
  expect((await ctx.db.get(mate._id)).texture).toBeUndefined();
});

test("a mate's owner can pick its shape, and an unknown shape is refused", async () => {
  const ctx = context();
  await update._handler(ctx, { mateId: mate._id, shape: "galet" });
  expect((await ctx.db.get(mate._id)).shape).toBe("galet");

  await update._handler(ctx, { mateId: mate._id, shape: "" });
  expect((await ctx.db.get(mate._id)).shape).toBeUndefined();

  await expect(update._handler(ctx, { mateId: mate._id, shape: "star" })).rejects.toThrow("Unknown shape: star");
});

test("a mate's owner can make it any of the characters, stored as its shape", async () => {
  const ctx = context();
  for (const { id } of MASCOT_CHARACTERS) {
    await update._handler(ctx, { mateId: mate._id, shape: id });
    expect((await ctx.db.get(mate._id)).shape).toBe(id);
    expect(mascotCharacter(id)).toBe(id);
  }
  expect(MASCOT_CHARACTERS.map((c) => c.id)).toEqual(["penguin", "koala", "elephant", "red-panda"]);
  // A body is not a character, and neither is nothing.
  expect(mascotCharacter("galet")).toBeNull();
  expect(mascotCharacter(undefined)).toBeNull();
});

test("a mate with an old shape, or none, is always the same animal, the one the Mac app picks", () => {
  const animals = MASCOT_CHARACTERS.map((c) => c.id);
  const onMac = (id) => animals[[...id].reduce((n, c) => n + c.charCodeAt(0), 0) % animals.length]; // cloud/index.cjs faceOf
  const ids = Array.from({ length: 40 }, (_, i) => `k17${i}abc${i * 7}`);
  for (const _id of ids) {
    for (const shape of [undefined, null, "", "galet", "cercle"]) expect(shapeOf({ _id, shape })).toBe(onMac(_id));
    expect(shapeOf({ _id, shape: "koala" })).toBe("koala");
  }
  expect(new Set(ids.map((_id) => shapeOf({ _id }))).size).toBe(4);
});

test("the app builder's helpers are animals the builder is not, and the first 24 all differ", () => {
  for (const builder of [...MASCOT_CHARACTERS.map((c) => c.id), "none"]) {
    const looks = Array.from({ length: 24 }, (_, i) => helperLook(i, builder));
    expect(new Set(looks.map((l) => `${l.shape} ${l.color}`)).size).toBe(24);
    for (const { shape, color } of looks) {
      expect(shape).not.toBe(builder);
      expect(mascotCharacter(shape)).toBe(shape);
      expect(COLOR_CHOICES[color]).toBeDefined();
    }
  }
});

test("every character has the portraits the app shows it as", () => {
  // The five ClipMascot may ask for by name (clip-mascot.tsx Portrait).
  for (const { id } of MASCOT_CHARACTERS) {
    for (const portrait of ["neutral", "laptop", "phone", "thinking", "notes"]) {
      const file = new URL(`../apps/web/public/images/mascot-clips/${id}/portrait-${portrait}.png`, import.meta.url);
      expect([id, portrait, existsSync(file)]).toEqual([id, portrait, true]);
    }
  }
});

test("a previously saved custom outline remains valid", async () => {
  const ctx = context();
  const shape = `custom:${Array(64).fill("1.00").join(",")}`;
  await update._handler(ctx, { mateId: mate._id, shape });
  expect((await ctx.db.get(mate._id)).shape).toBe(shape);
});

test("a mate shows its reasoning only once its owner turns that on", async () => {
  const ctx = context();
  expect((await ctx.db.get(mate._id)).showReasoning).toBeUndefined();

  await update._handler(ctx, { mateId: mate._id, showReasoning: true });
  expect((await ctx.db.get(mate._id)).showReasoning).toBe(true);

  // Off is stored as absent, the same as a mate that never had it on.
  await update._handler(ctx, { mateId: mate._id, showReasoning: false });
  expect((await ctx.db.get(mate._id)).showReasoning).toBeUndefined();
});

test("flat colour is chosen explicitly, and clearing the material goes back to the default", async () => {
  const ctx = context();
  await update._handler(ctx, { mateId: mate._id, texture: "solid" });
  expect((await ctx.db.get(mate._id)).texture).toBe("solid");

  // Absent is the default material, fur.
  await update._handler(ctx, { mateId: mate._id, texture: "" });
  expect((await ctx.db.get(mate._id)).texture).toBeUndefined();
});

test("a new mate gets a colour from the palette when none is picked", async () => {
  const ctx = context();
  ctx.db.insert = async (table, value) => {
    const row = { _id: `${table}:new`, ...value };
    (ctx.db.rows[table] ??= []).push(row);
    return row._id;
  };
  const mateId = await create._handler(ctx, {
    organizationId: organization._id,
    name: "Scout",
    instructions: "Find things",
  });
  expect(MATE_COLORS).toContain((await ctx.db.get(mateId)).color);
});

test("Convex's mate colours are the palette the app draws", () => {
  expect([...MATE_COLORS].sort()).toEqual(Object.keys(COLOR_CHOICES).sort());
});
