import { expect, test } from "bun:test";
import { boardTools } from "../apps/agents/flue/src/board-tools.ts";
import { openerTools } from "../apps/agents/flue/src/mate-channel.ts";
import * as tools from "../apps/web/convex/mates/boardTools.ts";
import { ORG, SECRET, withTestEnv, world } from "./mate-channel-world.mjs";

// A mate's board tools: the Flue tools run against
// the real Convex handlers over the in-memory database.

withTestEnv();

const step = { do: (_name, fn) => fn() };

async function setup() {
  const w = await world();
  const base = w.ctx;
  // Card ids arrive from the model as text.
  w.ctx = (who) => {
    const ctx = base(who);
    return { ...ctx, db: { ...ctx.db, normalizeId: (table, id) => (table.startsWith("mateBoard") || table === "mateProjects" ? (id.startsWith(`${table}:`) ? id : null) : ctx.db.normalizeId(table, id)) } };
  };
  const db = w.ctx(null).db;
  const project = (name, owner, visibility) =>
    db.insert("mateProjects", { organizationId: ORG, name, color: "blue", ...(visibility === "me" ? { privateTo: `user_${owner}` } : {}), createdBy: `user_${owner}`, counts: { todo: 0, in_progress: 0, in_review: 0, done: 0 }, createdAt: 1, activityAt: 1 });
  await project("Launch", "john", "team");
  await project("Noor's own", "noor", "me");
  await project("John's own", "john", "me");
  const handler = async (ref, args) => await tools[String(ref[Symbol.for("functionName")]).split(":")[1]]._handler(w.ctx(null), args);
  const convex = { query: handler, mutation: handler, action: handler };
  const call = async (name, data = {}, mateId = "mate_nora") =>
    (await boardTools({ convex: () => convex, secret: () => SECRET, mateId }).find((t) => t.name === name).run({ data, step })).output;
  const json = async (...args) => JSON.parse(await call(...args));
  const cards = () => w.b.tables.mateBoardCards ?? [];
  return { w, call, json, cards, handler };
}

test("a mate sees its owner's projects and the team's, and nobody else's", async () => {
  const s = await setup();
  const names = (await s.json("project_list")).map((p) => p.name);
  expect(names).toContain("Launch");
  expect(names).toContain("Noor's own");
  expect(names).not.toContain("John's own");
  const refused = await s.call("board_list", { project: "John's own" });
  expect(refused).toContain("Not done");
  expect(refused).toContain('Projects: "');
  expect(await s.call("board_add_card", { title: "Peek", project: "John's own" })).toContain("Not done");
  expect(s.cards()).toEqual([]);
});

test("a card is made by the mate, in the named project whatever the case, and starts no work", async () => {
  const s = await setup();
  const made = await s.json("board_add_card", { title: "Book the venue", notes: "40 people", assignee: "john", project: "LAUNCH" });
  expect(made.project).toBe("Launch");
  const { cards, more } = await s.json("board_list", { project: "launch" });
  expect(more).toBe(0);
  expect(cards).toHaveLength(1);
  expect(cards[0]).toMatchObject({ card: made.card, title: "Book the venue", notes: "40 people", column: "todo", by: "Nora" });
  expect(cards[0].assignee).toContain("John");
  expect(cards[0].work).toBeUndefined();
  expect(s.w.b.tables.mateWakeDeliveries ?? []).toEqual([]);
});

test("with no project it goes to the default one, which the team sees", async () => {
  const s = await setup();
  expect(await s.json("board_list")).toEqual({ project: "Default", cards: [], more: 0 });
  expect(await s.json("project_list")).not.toContainEqual(expect.objectContaining({ default: true }));
  const first = await s.json("board_add_card", { title: "One" });
  const second = await s.json("board_add_card", { title: "Two" });
  expect([first.project, second.project]).toEqual(["Default", "Default"]);
  for (const mate of ["mate_nora", "mate_jules"]) for (const named of [{}, { project: "default" }]) expect((await s.json("board_list", named, mate)).cards.map((c) => c.title).sort()).toEqual(["One", "Two"]);
  expect((await s.json("project_list"))[0]).toEqual({ name: "Default", visibility: "team", default: true });
  expect(await s.call("board_update_card", { card: first.card, column: "done" }, "mate_jules")).toBe("Done.");
  expect((await s.json("board_add_card", { title: "Three" }, "mate_jules")).project).toBe("Default");
  expect(s.w.b.tables.mateProjects.filter((p) => p.isDefault)).toHaveLength(1);
  expect(s.w.b.tables.mateProjects.filter((p) => p.inboxOf)).toEqual([]);
});

test("a refused assignee makes no card", async () => {
  const s = await setup();
  expect(await s.call("board_add_card", { title: "One", assignee: "Zebedee" })).toContain('called "Zebedee"');
  expect(s.cards()).toEqual([]);
});

test("a name shared by several is refused; a full name wins over a first name; me is the mate", () => {
  const who = (kind, id, name) => ({ kind, id, name });
  const people = { users: [who("user", "u1", "Sam Lee"), who("user", "u2", "Sam Poe")], mates: [who("mate", "m1", "Nora")], outside: [who("outside", "o1", "Grok")] };
  expect(tools.assigneeNamed(people, "m1", "sam lee")).toEqual({ kind: "user", id: "u1" });
  expect(tools.assigneeNamed(people, "m1", "me")).toEqual({ kind: "mate", id: "m1" });
  expect(tools.assigneeNamed(people, "m1", "GROK")).toEqual({ kind: "outside", id: "o1" });
  expect(() => tools.assigneeNamed(people, "m1", "Sam")).toThrow("Sam Poe");
});

test("a card moves and its notes change; a result is only for the mate's own", async () => {
  const s = await setup();
  const { card } = await s.json("board_add_card", { title: "Book", assignee: "John", project: "Launch" });
  expect(await s.call("board_update_card", { card, column: "in_progress", notes: "Called them" })).toBe("Done.");
  expect((await s.json("board_list", { project: "Launch", column: "in_progress" })).cards[0]).toMatchObject({ card, notes: "Called them" });
  expect((await s.json("board_list", { project: "Launch", column: "todo" })).cards).toEqual([]);
  expect(await s.call("board_update_card", { card, column: "done", result: "x" })).toContain("Not done");
  expect(await s.call("board_update_card", { card })).toContain("Say what to change");
  expect(await s.call("board_update_card", { card: "nonsense", column: "done" })).toContain("Not done");
});

test("the wrong secret, or an owner who left, gets nothing", async () => {
  const s = await setup();
  await expect(tools.projects._handler(s.w.ctx(null), { secret: "wrong", mateId: "mate_nora" })).rejects.toThrow();
  s.w.b.tables.memberships.find((m) => m.userId === "user_noor").status = "removed";
  expect(await s.call("project_list")).toContain("no longer in the organization");
  expect(await s.call("board_add_card", { title: "One" })).toContain("no longer in the organization");
});

test("ask_outside_agent passes a project and a card on, and neither when left out", async () => {
  const calls = [];
  const convex = { mutation: async (_ref, args) => (calls.push(args), { ok: true, approvalId: "a1", agent: "Grok", woken: true }) };
  const ask = openerTools({ convex: () => convex, secret: () => SECRET, mateId: "mate_nora", budget: () => undefined, outsideAgents: [{ name: "Grok", woken: true }] }).find((t) => t.name === "ask_outside_agent");
  await ask.run({ data: { agent: "Grok", task: "Go" }, step });
  await ask.run({ data: { agent: "Grok", task: "Go", project: "Launch", card: "c1" }, step });
  expect(calls[0]).toEqual({ secret: SECRET, mateId: "mate_nora", agent: "Grok", task: "Go" });
  expect(calls[1]).toMatchObject({ project: "Launch", card: "c1" });
});

test("a mate closes its own card; the team sees that it is done, only its owner what came of it", async () => {
  const s = await setup();
  const { card } = await s.json("board_add_card", { title: "Find venues", assignee: "me", project: "Launch" });
  const seen = async (mateId) => (await s.json("board_list", { project: "Launch" }, mateId)).cards[0];
  expect(await s.call("board_update_card", { card, column: "in_review", result: "Which city?" })).toBe("Done.");
  expect(await seen("mate_nora")).toMatchObject({ column: "in_review", work: "needs_you", question: "Which city?" });
  expect(await s.call("board_update_card", { card, column: "done", result: "Three in Denver" }, "mate_jules")).toContain("Not done");
  expect(await s.call("board_update_card", { card, column: "done", result: "Three in Denver" })).toBe("Done.");
  expect(await seen("mate_nora")).toMatchObject({ assignee: "Nora", column: "done", work: "done", result: "Three in Denver" });
  const team = await seen("mate_jules");
  expect(team).toMatchObject({ column: "done", work: "done" });
  expect(JSON.stringify(team)).not.toContain("Denver");
});
