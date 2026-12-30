import { afterEach, beforeEach, expect, test } from "bun:test";
import { BACKOFF_MS, claim, deliver, enqueueWake, nextAttempt, outcomeOf, settle, sweep } from "../apps/web/convex/mates/wakeOutbox.ts";
import { backend } from "./events-reads-db.mjs";

// The outbox of wakes: a
// wake is a row sent to Flue with retries, a failed send is tried again,
// the last failure is dead and audited, and the sweep re-sends what lost
// its schedule. Flue is a stubbed fetch; no model, no network.

const ORG = "org_acme";
const DELIVER = "mates/wakeOutbox:deliver";

function world() {
  const b = backend({
    organizations: [{ _id: ORG, name: "Acme" }],
    users: [{ _id: "user_noor", firstName: "Noor", email: "noor@acme.test" }],
    memberships: [{ _id: "seat_noor", orgId: ORG, userId: "user_noor", role: "member", status: "active" }],
    mates: [{ _id: "mate_nora", organizationId: ORG, ownerId: "user_noor", name: "Nora", instructions: "" }],
  });
  const ctx = () => b.execution();
  const rows = () => b.tables.mateWakeDeliveries ?? [];
  const jobs = () => b.scheduled.filter((job) => job.name === DELIVER);
  return { b, ctx, rows, jobs };
}

const wake = (key = "wake:ev_1:mate_nora", channel) => ({
  mateId: "mate_nora",
  conversationId: channel ? `ch:${channel.channelId}:ag:mate_nora` : "mate_nora",
  signal: { type: "channel.message", body: "Is John free?", attributes: { from: "Noor" }, idempotencyKey: key },
  ...(channel ? { channel } : {}),
});

const CHANNEL = { channelId: "chan_1", requesterId: `casuro:${ORG}:user:user_noor`, audience: "org_member", chargeTo: `casuro:${ORG}:user:user_noor`, hop: 0, budgetEventId: "ev_1" };

let saved;
let sent;
let answer;
beforeEach(() => {
  saved = { fetch: globalThis.fetch, url: process.env.FLUE_MATE_URL, token: process.env.FLUE_MATE_TOKEN };
  process.env.FLUE_MATE_URL = "https://flue.test";
  process.env.FLUE_MATE_TOKEN = "t";
  sent = [];
  answer = () => new Response("{}", { status: 200 });
  globalThis.fetch = async (url, init) => {
    sent.push({ url: String(url), body: JSON.parse(init.body) });
    return answer();
  };
});
afterEach(() => {
  globalThis.fetch = saved.fetch;
  if (saved.url === undefined) delete process.env.FLUE_MATE_URL;
  else process.env.FLUE_MATE_URL = saved.url;
  if (saved.token === undefined) delete process.env.FLUE_MATE_TOKEN;
  else process.env.FLUE_MATE_TOKEN = saved.token;
});

const send = (w, deliveryId) => deliver._handler(w.b.action, { deliveryId });

test("Flue's answer decides: delivered, tried again, or dead at once", () => {
  expect(outcomeOf(200, "")).toEqual({ kind: "delivered" });
  // Admitted before: a resend whose seed changed since.
  expect(outcomeOf(409, "submission_conflict")).toEqual({ kind: "delivered" });
  for (const status of [408, 429, 500, 502, 503]) expect(outcomeOf(status, "").kind).toBe("retry");
  for (const status of [400, 401, 403, 404, 422]) expect(outcomeOf(status, "").kind).toBe("dead");
});

test("each failure waits longer, and there is a last try", () => {
  expect(nextAttempt(1, 0)).toBe(BACKOFF_MS[0]);
  expect(nextAttempt(BACKOFF_MS.length, 0)).toBe(BACKOFF_MS.at(-1));
  expect(nextAttempt(BACKOFF_MS.length + 1, 0)).toBeNull();
});

test("a mate whose owner was removed is not woken", async () => {
  const w = world();
  await w.ctx().db.patch("seat_noor", { status: "disabled" });
  await enqueueWake(w.ctx(), wake());
  await send(w, w.rows()[0]._id);
  expect(sent).toEqual([]);
  expect(w.rows()[0].status).toBe("dead");
});

test("a wake is a row sent at once, and the same key is the same row", async () => {
  const w = world();
  const first = await enqueueWake(w.ctx(), wake());
  const again = await enqueueWake(w.ctx(), wake());
  expect(again).toBe(first);
  expect(w.rows()).toHaveLength(1);
  expect(w.rows()[0]).toMatchObject({ status: "pending", attempts: 0, organizationId: ORG, conversationId: "mate_nora" });
  expect(w.jobs()).toEqual([{ name: DELIVER, args: { deliveryId: first } }]);
});

test("a delivered send settles the row and posts the mate's seed with the channel's context", async () => {
  const w = world();
  const id = await enqueueWake(w.ctx(), wake("k1", CHANNEL));
  await send(w, id);
  expect(sent).toHaveLength(1);
  expect(sent[0].url).toBe("https://flue.test/agents/mate/ch%3Achan_1%3Aag%3Amate_nora");
  expect(sent[0].body).toMatchObject({ idempotencyKey: "k1", kind: "signal", type: "channel.message", body: "Is John free?" });
  expect(sent[0].body.initialData.channel).toEqual(CHANNEL);
  expect(w.rows()[0]).toMatchObject({ status: "delivered", attempts: 1 });
  // A settled row is never sent again.
  await send(w, id);
  expect(sent).toHaveLength(1);
});

test("a host that is down is tried again with backoff until it answers", async () => {
  const w = world();
  const id = await enqueueWake(w.ctx(), wake());
  answer = () => new Response("bad gateway", { status: 502 });
  await send(w, id);
  expect(w.rows()[0]).toMatchObject({ status: "pending", attempts: 1, lastError: "HTTP 502 bad gateway" });
  // The retry is scheduled from the failed send.
  expect(w.jobs()).toHaveLength(2);
  globalThis.fetch = async () => {
    throw new TypeError("fetch failed");
  };
  await send(w, id);
  expect(w.rows()[0]).toMatchObject({ status: "pending", attempts: 2, lastError: "fetch failed" });
  globalThis.fetch = async (url, init) => {
    sent.push({ url: String(url), body: JSON.parse(init.body) });
    return new Response("{}", { status: 200 });
  };
  await send(w, id);
  expect(w.rows()[0]).toMatchObject({ status: "delivered", attempts: 3 });
});

test("after the last try a channel wake is dead, and the channel's audit says the mate was never told", async () => {
  const w = world();
  const id = await enqueueWake(w.ctx(), wake("k2", CHANNEL));
  answer = () => new Response("", { status: 503 });
  for (let i = 0; i <= BACKOFF_MS.length; i++) await send(w, id);
  expect(w.rows()[0]).toMatchObject({ status: "dead", attempts: BACKOFF_MS.length + 1 });
  const denied = (w.b.tables.mateChannelEvents ?? []).filter((e) => e.type === "dispatch.denied");
  expect(denied).toHaveLength(1);
  expect(denied[0].attrs).toMatchObject({ reason: "undeliverable", targetId: `casuro:${ORG}:agent:mate_nora`, budgetEventId: "ev_1" });
  expect(denied[0].senderId).toBe(CHANNEL.requesterId);
});

test("a request Flue refuses as malformed is dead on the first try", async () => {
  const w = world();
  const id = await enqueueWake(w.ctx(), wake());
  answer = () => new Response("invalid", { status: 400 });
  await send(w, id);
  expect(w.rows()[0]).toMatchObject({ status: "dead", attempts: 1 });
});

test("a send in flight holds its row: a second send at the same time does nothing", async () => {
  const w = world();
  const id = await enqueueWake(w.ctx(), wake());
  const held = await claim._handler(w.ctx(), { deliveryId: id });
  expect(held).not.toBeNull();
  await send(w, id);
  expect(sent).toHaveLength(0);
  // Settling is idempotent too: a row already settled ignores a late outcome.
  await settle._handler(w.ctx(), { deliveryId: id, outcome: "delivered" });
  await settle._handler(w.ctx(), { deliveryId: id, outcome: "dead", error: "late" });
  expect(w.rows()[0].status).toBe("delivered");
});

test("the sweep re-sends what lost its schedule, and removes settled rows after a week", async () => {
  const w = world();
  const lost = await enqueueWake(w.ctx(), wake("lost"));
  const recent = await enqueueWake(w.ctx(), wake("recent"));
  const old = await enqueueWake(w.ctx(), wake("old"));
  const now = Date.now();
  const patch = (id, value) => Object.assign(w.rows().find((r) => r._id === id), value);
  patch(lost, { nextAttemptAt: now - 5 * 60_000 });
  patch(old, { status: "delivered", createdAt: now - 8 * 24 * 60 * 60_000 });
  w.b.scheduled.length = 0;
  const result = await sweep._handler(w.ctx(), {});
  expect(result).toEqual({ resent: 1, pruned: 1 });
  expect(w.jobs()).toEqual([{ name: DELIVER, args: { deliveryId: lost } }]);
  expect(w.rows().map((r) => r._id).sort()).toEqual([lost, recent].sort());
});
