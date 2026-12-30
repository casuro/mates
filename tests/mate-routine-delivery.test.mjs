import { test, expect, spyOn } from "bun:test";
import { claim, dispatched, noteError, savePayload, tick } from "../apps/web/convex/mates/routines.ts";

test("a failed routine dispatch retries the same occurrence before advancing", async () => {
  let now = 1_000_000;
  const clock = spyOn(Date, "now").mockImplementation(() => now);
  const routine = {
    _id: "mateRoutines:one", mateId: "mates:one", organizationId: "organizations:one",
    status: "active", schedule: { kind: "interval", minutes: 5 }, nextRunAt: now,
  };
  const mate = { _id: "mates:one", organizationId: "organizations:one", ownerId: "users:one" };
  const rows = { [routine._id]: routine, [mate._id]: mate };
  const ctx = { db: {
    get: async (id) => rows[id] ?? null,
    patch: async (id, patch) => Object.assign(rows[id], patch),
  } };
  try {
    const first = await claim._handler(ctx, { routineId: routine._id, now });
    expect(first.occurrenceAt).toBe(now);
    expect(routine.pending.occurrenceAt).toBe(now);
    now = routine.nextRunAt;
    const retry = await claim._handler(ctx, { routineId: routine._id, now });
    expect(retry.occurrenceAt).toBe(first.occurrenceAt);
    await dispatched._handler(ctx, { routineId: routine._id, occurrenceAt: first.occurrenceAt });
    expect(routine.pending).toBeUndefined();
    expect(routine.nextRunAt).toBeGreaterThan(now);
  } finally { clock.mockRestore(); }
});

test("routine HTTP admission carries a stable occurrence id", async () => {
  const saved = process.env.FLUE_MATE_URL;
  process.env.FLUE_MATE_URL = "https://flue.example";
  const routine = { _id: "mateRoutines:one", mateId: "mates:one", title: "Say Hi", prompt: "Say hi", nextRunAt: 1_000 };
  let sent;
  const fetchMock = spyOn(globalThis, "fetch").mockImplementation(async (_url, options) => {
    sent = JSON.parse(options.body);
    return new Response("", { status: 202 });
  });
  const ctx = {
    runQuery: async (_query, args) => args.now ? [routine] : { name: "Mate" },
    runMutation: async (_mutation, args) => "now" in args
      ? { routine, mate: { _id: "mates:one" }, occurrenceAt: 1_000 }
      : "payload" in args ? args.payload : undefined,
  };
  try {
    await tick._handler(ctx, {});
    expect(sent.idempotencyKey).toBe("routine:mateRoutines:one:1000");
    expect(sent.attributes.occurrenceId).toBe("mateRoutines:one:1000");
  } finally {
    fetchMock.mockRestore();
    if (saved === undefined) delete process.env.FLUE_MATE_URL;
    else process.env.FLUE_MATE_URL = saved;
  }
});

test("a retried occurrence keeps its original HTTP payload", async () => {
  const routine = { _id: "mateRoutines:one", status: "active", pending: { occurrenceAt: 1_000 } };
  const ctx = { db: {
    get: async () => routine,
    patch: async (_id, patch) => Object.assign(routine, patch),
  } };
  expect(await savePayload._handler(ctx, { routineId: routine._id, occurrenceAt: 1_000, payload: "first" })).toBe("first");
  expect(await savePayload._handler(ctx, { routineId: routine._id, occurrenceAt: 1_000, payload: "changed" })).toBe("first");
});

test("failed admission backs off and eventually skips the occurrence", async () => {
  let now = 1_000_000;
  const clock = spyOn(Date, "now").mockImplementation(() => now);
  const routine = { _id: "mateRoutines:one", mateId: "mates:one", organizationId: "organizations:one", status: "active", schedule: { kind: "interval", minutes: 5 }, nextRunAt: now };
  const mate = { _id: "mates:one", organizationId: "organizations:one", ownerId: "users:one" };
  const rows = { [routine._id]: routine, [mate._id]: mate };
  const ctx = { db: { get: async (id) => rows[id] ?? null, patch: async (id, patch) => Object.assign(rows[id], patch) } };
  try {
    for (let attempt = 1; attempt <= 3; attempt++) {
      const claimed = await claim._handler(ctx, { routineId: routine._id, now });
      expect(claimed.occurrenceAt).toBe(1_000_000);
      expect(routine.nextRunAt - now).toBeGreaterThan(60_000);
      await noteError._handler(ctx, { routineId: routine._id, occurrenceAt: claimed.occurrenceAt, attempts: claimed.attempts, error: "Flue down" });
      if (attempt < 3) {
        expect(routine.pending).toBeDefined();
        expect(await claim._handler(ctx, { routineId: routine._id, now: now + 60_000 })).toBeNull();
        now = routine.nextRunAt;
      }
    }
    expect(routine.pending).toBeUndefined();
    expect(routine.nextRunAt).toBeGreaterThan(now);
    expect(routine.lastError).toContain("Flue down");
  } finally { clock.mockRestore(); }
});

test("an abandoned lease also stops after the attempt cap", async () => {
  const routine = { _id: "mateRoutines:one", mateId: "mates:one", organizationId: "organizations:one", status: "active", schedule: { kind: "interval", minutes: 5 }, nextRunAt: 1_000, pending: { occurrenceAt: 1_000, attempts: 3 } };
  const mate = { _id: "mates:one", organizationId: "organizations:one", ownerId: "users:one" };
  const rows = { [routine._id]: routine, [mate._id]: mate };
  const ctx = { db: { get: async (id) => rows[id] ?? null, patch: async (id, patch) => Object.assign(rows[id], patch) } };
  expect(await claim._handler(ctx, { routineId: routine._id, now: 1_000 })).toBeNull();
  expect(routine.pending).toBeUndefined();
  expect(routine.nextRunAt).toBeGreaterThan(1_000);
});
