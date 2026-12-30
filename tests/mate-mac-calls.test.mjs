import { afterEach, beforeEach, expect, setSystemTime, test } from "bun:test";
import { beat, callForAgent, endForAgent, finish, readForAgent, sweep, take, waiting } from "../apps/web/convex/mates/macCalls.ts";
import { remove } from "../apps/web/convex/mates/index.ts";
import { backend } from "./micro-apps-db.mjs";

// The steps a mate takes on its owner's Mac, as Convex keeps them
// (convex/mates/macCalls.ts): who may see, take and finish one, and that
// giving up and taking never both happen.

const secret = "glue";
const realSecret = process.env.FLUE_AGENT_SECRET;
beforeEach(() => (process.env.FLUE_AGENT_SECRET = secret));
afterEach(() => {
  setSystemTime();
  if (realSecret === undefined) delete process.env.FLUE_AGENT_SECRET;
  else process.env.FLUE_AGENT_SECRET = realSecret;
});

function world() {
  const w = backend();
  const [org, elsewhere] = ["Acme", "Other"].map((name) => w.add("organizations", { name }));
  const person = (clerkId, orgId) => {
    const user = w.add("users", { clerkId, email: `${clerkId}@acme.test` });
    return { user, membership: w.add("memberships", { orgId, userId: user._id, status: "active" }) };
  };
  const owner = person("owner", org._id);
  person("colleague", org._id);
  person("stranger", elsewhere._id);
  const mate = w.add("mates", { organizationId: org._id, ownerId: owner.user._id, name: "Jack", instructions: "" });
  w.signIn("owner");
  const ask = (op = "click", args = { ref: "r1" }) => w.call(callForAgent, { secret, mateId: mate._id, macId: "mac1", op, args: JSON.stringify(args) });
  const read = (callId) => w.call(readForAgent, { secret, callId });
  const end = (callId, more = {}) => w.call(endForAgent, { secret, callId, ...more });
  const list = (macId = "mac1", as) => w.call(waiting, { macId }, as);
  return { ...w, owner, mate, ask, read, end, list };
}

test("a call is seen by the app it is for, taken once, kept alive, finished and gone once read", async () => {
  const w = world();
  const id = await w.ask("open", { url: "https://a.test" });
  expect(await w.list("mac2")).toEqual([]);
  expect(await w.list()).toEqual([{ id, mateId: w.mate._id, op: "open", args: '{"url":"https://a.test"}', status: "waiting" }]);
  expect(await w.call(take, { id, macId: "mac2" })).toBe(false);
  expect(await w.call(take, { id, macId: "mac1" })).toBe(true);
  expect(await w.call(take, { id, macId: "mac1" })).toBe(false);
  expect((await w.list())[0].status).toBe("taken");
  expect(await w.call(beat, { id })).toBe(true);
  await w.call(finish, { id, ok: true, result: "x".repeat(200_001) });
  expect(await w.list()).toEqual([]);
  const done = await w.read(id);
  expect(done.status).toBe("done");
  expect(done.result).toHaveLength(200_000);
  await w.end(id);
  expect(w.rows("mateMacCalls")).toEqual([]);
});

test("nobody but the owner sees, takes, beats or finishes it: not a colleague, another organization, a signed-out app or a removed member", async () => {
  const w = world();
  const id = await w.ask();
  const refused = async (as) => {
    expect(await w.list("mac1", as)).toEqual([]);
    expect(await w.call(take, { id, macId: "mac1" }, as)).toBe(false);
    expect(await w.call(beat, { id }, as)).toBe(false);
    await w.call(finish, { id, ok: true, result: "forged" }, as);
  };
  for (const as of ["colleague", "stranger", null]) await refused(as);
  expect((await w.read(id)).status).toBe("waiting");
  await w.call(take, { id, macId: "mac1" });
  for (const as of ["colleague", "stranger", null]) await refused(as);
  w.owner.membership.status = "removed";
  await refused("owner");
  expect(await w.read(id)).toMatchObject({ status: "taken", result: undefined });
  await expect(w.call(callForAgent, { secret: "wrong", mateId: w.mate._id, macId: "mac1", op: "open", args: "{}" })).rejects.toThrow();
  await expect(w.call(readForAgent, { secret: "wrong", callId: id })).rejects.toThrow();
  await expect(w.call(endForAgent, { secret: "wrong", callId: id })).rejects.toThrow();
});

test("given up first, it cannot be taken; taken first, giving up says so and leaves it", async () => {
  const w = world();
  const first = await w.ask();
  expect(await w.end(first, { ifWaiting: true })).toEqual({ taken: false });
  expect(await w.call(take, { id: first, macId: "mac1" })).toBe(false);
  const second = await w.ask();
  await w.call(take, { id: second, macId: "mac1" });
  expect(await w.end(second, { ifWaiting: true })).toEqual({ taken: true });
  expect(await w.call(beat, { id: second })).toBe(true);
});

test("a stop reaches the Mac that has the call, whose answer then counts for nothing", async () => {
  const w = world();
  const id = await w.ask();
  await w.call(take, { id, macId: "mac1" });
  expect(await w.end(id)).toEqual({ taken: true });
  expect(await w.list()).toMatchObject([{ id, status: "ended" }]);
  expect(await w.call(beat, { id })).toBe(false);
  await w.call(finish, { id, ok: true, result: "late" });
  expect(w.rows("mateMacCalls")).toEqual([]);
});

test("one nobody is waiting for any more is not taken, and is swept; one still worked on is kept", async () => {
  const w = world();
  const left = await w.ask();
  const long = await w.ask();
  await w.call(take, { id: long, macId: "mac1" });
  setSystemTime(new Date(Date.now() + 11_000));
  expect(await w.call(take, { id: left, macId: "mac1" })).toBe(false);
  setSystemTime(new Date(Date.now() + 10 * 60_000));
  await w.call(beat, { id: long });
  await w.call(sweep, {});
  expect(w.rows("mateMacCalls").map((r) => r._id)).toEqual([long]);
  // Beating or not, an hour is the end: the Mac is told to stop.
  setSystemTime(new Date(Date.now() + 50 * 60_000));
  await w.call(beat, { id: long });
  await w.call(sweep, {});
  expect(await w.list()).toMatchObject([{ id: long, status: "ended" }]);
  expect(await w.call(beat, { id: long })).toBe(false);
  expect(w.rows("mateMacCalls")).toEqual([]);
});

test("removing the mate ends what it had under way", async () => {
  const w = world();
  const id = await w.ask();
  await w.call(take, { id, macId: "mac1" });
  await w.call(remove, { mateId: w.mate._id });
  expect(await w.call(beat, { id })).toBe(false);
  expect(await w.read(id)).toBeNull();
  expect(await w.list()).toEqual([]);
});
