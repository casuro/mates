import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { MASCOT_CHARACTERS, shapeOf } from "../apps/web/convex/lib/agentLooks.ts";
import { IN_VIEW_MS, preview, register, turnForAgent, unregister } from "../apps/web/convex/mates/push.ts";

// When a mate's turn is worth a push to its owner's phone
// (apps/web/convex/mates/push.ts), against an in-memory database.

process.env.FLUE_AGENT_SECRET = "test-secret";
const secret = "test-secret";

class MemoryDb {
  constructor(rows) {
    this.rows = Object.fromEntries(Object.entries(rows).map(([table, values]) => [table, values.map((row) => ({ ...row }))]));
    this.next = 1;
  }
  normalizeId(table, id) {
    return id.startsWith(`${table}:`) ? id : null;
  }
  async get(id) {
    return (this.rows[id.split(":")[0]] ?? []).find((row) => row._id === id) ?? null;
  }
  async insert(table, value) {
    const row = { _id: `${table}:${this.next++}`, ...value };
    (this.rows[table] ??= []).push(row);
    return row._id;
  }
  async patch(id, value) {
    Object.assign(await this.get(id), value);
  }
  async delete(id) {
    const table = id.split(":")[0];
    this.rows[table] = this.rows[table].filter((row) => row._id !== id);
  }
  query(table) {
    const filters = [];
    const result = () => (this.rows[table] ?? []).filter((row) => filters.every(([key, value]) => row[key] === value));
    return {
      withIndex: (_name, range) => {
        const q = { eq: (key, value) => (filters.push([key, value]), q) };
        range(q);
        return { first: async () => result()[0] ?? null, collect: async () => result() };
      },
    };
  }
}

function world(mate = {}) {
  const db = new MemoryDb({
    users: [
      { _id: "users:pat", clerkId: "clerk-pat" },
      { _id: "users:sam", clerkId: "clerk-sam" },
    ],
    mates: [{ _id: "mates:ea", name: "Melon", ownerId: "users:pat", organizationId: "organizations:1", ...mate }],
    pushDevices: [{ _id: "pushDevices:0", userId: "users:pat", token: "ExponentPushToken[pat]", platform: "ios", lastSeenAt: 1 }],
  });
  const pushes = [];
  const ctx = (clerkId) => ({
    db,
    auth: { getUserIdentity: async () => (clerkId ? { subject: clerkId } : null) },
    scheduler: { runAfter: async (_ms, _fn, args) => pushes.push(args) },
  });
  return { db, pushes, ctx };
}

const turn = (ctx, args) => turnForAgent._handler(ctx, { secret, mateId: "mates:ea", outcome: "replied", text: "Done.", ...args });

test("a reply is pushed to the owner's phone, opening that chat in its account", async () => {
  const { pushes, ctx } = world();
  await turn(ctx(null), { text: "**Booked** the 3pm with [Dana](https://x.test).\n\nAnything else?" });
  expect(pushes).toEqual([
    {
      userId: "users:pat",
      title: "Melon",
      body: "Booked the 3pm with Dana. Anything else?",
      opens: { accountId: "organizations:1", mateId: "mates:ea" },
      from: { sender: "mates:ea", image: undefined },
    },
  ]);
});

test("a mate that is a character sends its portrait, which the web app serves; an old shape is sent as its animal", async () => {
  process.env.NEXT_PUBLIC_BASE_APP_URL = "https://app.example/";
  for (const { id } of MASCOT_CHARACTERS) {
    const { pushes, ctx } = world({ shape: id });
    await turn(ctx(null));
    expect(pushes[0].from.image).toBe(`https://app.example/images/mascot-clips/${id}/portrait-neutral.png`);
    expect(existsSync(join(import.meta.dir, `../apps/web/public/images/mascot-clips/${id}/portrait-neutral.png`))).toBe(true);
  }
  const shape = world({ shape: "galet" });
  await turn(shape.ctx(null));
  expect(shape.pushes[0].from.image).toBe(`https://app.example/images/mascot-clips/${shapeOf({ _id: "mates:ea" })}/portrait-neutral.png`);
  delete process.env.NEXT_PUBLIC_BASE_APP_URL;
});

test("a server that keeps its mates' words sends none of them, nor where the picture is", async () => {
  Object.assign(process.env, { PRIVATE_NOTIFICATIONS: "true", NEXT_PUBLIC_BASE_APP_URL: "https://app.example" });
  try {
    const { pushes, ctx } = world({ shape: MASCOT_CHARACTERS[0].id });
    await turn(ctx(null), { text: "Your salary is 1234." });
    await turn(ctx(null), { outcome: "failed", text: "No key for bank.test." });
    expect(pushes.map(({ title, body, from }) => [title, body, from])).toEqual([
      ["Melon", "Sent you a reply.", { sender: "mates:ea" }],
      ["Melon", "Couldn't finish.", { sender: "mates:ea" }],
    ]);
    expect(JSON.stringify(pushes)).not.toMatch(/1234|bank|https?:/);
    // Anything else leaves it as it was.
    for (const off of ["", "false", "0", "no"]) {
      process.env.PRIVATE_NOTIFICATIONS = off;
      const open = world();
      await turn(open.ctx(null));
      expect(open.pushes[0].body).toBe("Done.");
    }
  } finally {
    delete process.env.PRIVATE_NOTIFICATIONS;
    delete process.env.NEXT_PUBLIC_BASE_APP_URL;
  }
});

test("every notification says what it is without a mate's words", () => {
  const web = join(import.meta.dir, "../apps/web/convex");
  const calls = [...new Bun.Glob("**/*.ts").scanSync(web)].flatMap((file) => [...readFileSync(join(web, file), "utf8").matchAll(/await pushToUser\(ctx,[\s\S]*?\n +\}\);/g)].map(([call]) => call));
  expect(calls.length).toBeGreaterThanOrEqual(3);
  for (const call of calls) expect(/plain: (.*),\n/.exec(call)?.[1]).toMatch(/^("[^"$]*"|outcome === "failed" \? "[^"]*" : REPLIED)$/);
});

test("no push while the chat is in view, and one again once the heartbeat is stale", async () => {
  const fresh = world({ ownerInViewAt: Date.now() - 30_000 });
  await turn(fresh.ctx(null));
  expect(fresh.pushes).toHaveLength(0);

  const stale = world({ ownerInViewAt: Date.now() - IN_VIEW_MS - 1_000 });
  await turn(stale.ctx(null));
  expect(stale.pushes).toHaveLength(1);
});

test("a message the owner sent does not count as looking: only the in-view field is read", async () => {
  const { pushes, ctx } = world({ ownerSeenAt: Date.now() });
  await turn(ctx(null));
  expect(pushes).toHaveLength(1);
});

test("a failed turn says so in one line", async () => {
  const { pushes, ctx } = world();
  await turn(ctx(null), { outcome: "failed", text: "Connection error." });
  expect(pushes[0].body).toBe("Couldn't finish: Connection error.");
});

test("nothing for an owner with no phone, an unknown mate, or a wrong secret", async () => {
  const none = world();
  none.db.rows.pushDevices = [];
  await turn(none.ctx(null));
  expect(none.pushes).toHaveLength(0);

  const unknown = world();
  await turn(unknown.ctx(null), { mateId: "builderSessions:1" });
  expect(unknown.pushes).toHaveLength(0);

  const { ctx } = world();
  await expect(turn(ctx(null), { secret: "wrong" })).rejects.toThrow();
});

test("a token belongs to whoever is signed in on the phone, and only they can take it back", async () => {
  const { db, ctx } = world();
  // Sam signs in on Pat's phone: the token moves, not doubles.
  await register._handler(ctx("clerk-sam"), { token: "ExponentPushToken[pat]", build: "4" });
  expect(db.rows.pushDevices).toHaveLength(1);
  expect(db.rows.pushDevices[0]).toMatchObject({ userId: "users:sam", build: "4" });

  await unregister._handler(ctx("clerk-pat"), { token: "ExponentPushToken[pat]" });
  expect(db.rows.pushDevices).toHaveLength(1);
  await unregister._handler(ctx("clerk-sam"), { token: "ExponentPushToken[pat]" });
  expect(db.rows.pushDevices).toHaveLength(0);

  await register._handler(ctx("clerk-pat"), { token: "not a token" });
  expect(db.rows.pushDevices).toHaveLength(0);
});

test("a long reply is cut at a word", () => {
  const cut = preview("word ".repeat(60));
  expect(cut.length).toBeLessThanOrEqual(141);
  expect(cut.endsWith("word…")).toBe(true);
});
