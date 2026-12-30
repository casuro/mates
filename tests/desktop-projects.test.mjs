import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createCloud } from "../apps/desktop/electron/cloud/index.cjs";
import { byKey, canStart, found, lanesOf, listed, placeIn, sentWords, startAt } from "../apps/desktop/src/projects/order.ts";
import { SERVER, standIn, until } from "./desktop-cloud-server.mjs";

setDefaultTimeout(30_000);
const ada = { kind: "user", id: "u1", name: "Ada Lee" }, grok = { kind: "outside", id: "g1", name: "Grok Bot", agentKind: "grok_bot" };
const card = (id, column, rank, more = {}) => ({ _id: id, projectId: "p1", title: id, column, rank, creator: ada, createdAt: 1, updatedAt: 1, ...more });
const ids = (list) => list.map((c) => c._id);

describe("where cards stand", () => {
  const cards = [card("b", "todo", 2), card("a", "todo", 1), card("c", "todo", 3), card("x", "done", 1)], lanes = lanesOf(cards);

  test("by lane and in order, one order for two of the same rank, and a move shown before the server has it", () => {
    expect(ids(lanes.todo)).toEqual(["a", "b", "c"]);
    expect(ids(lanesOf([card("z", "todo", 1), card("y", "todo", 1)]).todo)).toEqual(["y", "z"]);
    const moved = lanesOf(cards, new Map([["a", { column: "done", rank: 5 }]]));
    expect([ids(moved.todo), ids(moved.done)]).toEqual([["b", "c"], ["x", "a"]]);
  });

  test("a place is named by the cards around it, never by the card itself", () => {
    expect(placeIn(lanes.todo, cards[1], "todo", 0)).toBeNull();
    expect(placeIn(lanes.todo, cards[1], "todo", 1)).toBeNull();
    expect(placeIn(lanes.todo, cards[1], "todo", 2)).toEqual({ to: { column: "todo", beforeId: "c", afterId: "b" }, move: { column: "todo", rank: 2.5 } });
    expect(placeIn(lanes.todo, cards[1], "todo", 3).to).toEqual({ column: "todo", afterId: "c" });
    expect(placeIn(lanes.done, cards[1], "done", 0).to).toEqual({ column: "done", beforeId: "x" });
    expect(placeIn([], cards[1], "in_review", 0).to).toEqual({ column: "in_review" });
  });

  test("keys take a card one place, or to the top of the lane beside it, and stop at the edges", () => {
    const go = (id, key) => { const c = cards.find((x) => x._id === id), to = byKey(lanes, c, key); return to && placeIn(lanes[to.column], c, to.column, to.at).to; };
    expect(go("b", "ArrowUp")).toEqual({ column: "todo", beforeId: "a" });
    expect(go("b", "ArrowDown")).toEqual({ column: "todo", afterId: "c" });
    expect(go("b", "ArrowRight")).toEqual({ column: "in_progress" });
    expect([go("a", "ArrowUp"), go("c", "ArrowDown"), go("a", "ArrowLeft"), go("x", "ArrowRight")]).toEqual([null, null, null, null]);
  });

  test("a search looks at titles, notes and names", () => {
    const all = [card("Bags", "todo", 1, { assignee: grok }), card("Van", "todo", 2, { notes: "for Saturday" })];
    expect([ids(found(all, "grok bags")), ids(found(all, "saturday")), found(all, "lee").length, found(all, " ").length, found(all, "nope").length]).toEqual([["Bags"], ["Van"], 2, 2, 0]);
  });

  test("a card can be started once: not a person's, nor one under way or done", () => {
    const can = (work, assignee = grok) => canStart(card("a", "todo", 1, { assignee, work }));
    expect([can(), can({ state: "failed" }), can({ state: "waiting_ok", approvalId: "ok" })]).toEqual([true, true, true]);
    expect([can(undefined, ada), can(undefined, null), can({ state: "waiting_ok" }), can({ state: "sent" }), can({ state: "working" }), can({ state: "needs_you" }), can({ state: "done" })]).toEqual(Array(7).fill(false));
  });
});

test("the default project stands first and the Inbox last, and the last one used is opened, or else the first", () => {
  const all = listed([{ _id: "inbox", inbox: true }, { _id: "b" }, { _id: "a" }, { _id: "d", isDefault: true }]);
  expect(ids(all)).toEqual(["d", "b", "a", "inbox"]);
  expect([startAt(all, "a")._id, startAt(all, null)._id, startAt(all, "gone")._id, startAt([], "a")]).toEqual(["a", "d", "d", undefined]);
  expect(startAt(listed([{ _id: "inbox", inbox: true }, { _id: "b" }]), null)._id).toBe("b"); // a server without a default one
});

test("a job for Muse, which looks on its own schedule, is waited for; any other was sent", () => {
  const says = (agentKind) => sentWords(card("a", "todo", 1, { assignee: { ...grok, agentKind } }));
  expect(["muse", "grok_bot", "dots", "scout", undefined].map(says)).toEqual(["Waiting for Muse", "Sent", "Sent", "Sent", "Sent"]);
});

describe("on Mates Cloud", () => {
  const secrets = { encrypt: (t) => `locked:${Buffer.from(t).toString("base64")}`, decrypt: (kept) => Buffer.from(kept.replace("locked:", ""), "base64").toString() };
  const project = { _id: "p1", name: "Market", color: "blue", visibility: "team", createdBy: ada, createdAt: 1, counts: { todo: 1, in_progress: 0, in_review: 0, done: 0 }, needsYou: 0 };
  let dir, s, cloud, boards, notices;
  const make = () => createCloud({ dir, secrets, server: SERVER, clients: s.clients, fetch: s.fetch, settle: 10, locale: "en-GB", openLink: (url) => s.opened.push(url), notify: (n) => notices.push(n), on: { board: (id, cards) => boards.push([id, cards]) } });
  const signIn = async () => { cloud.start(); const done = cloud.signIn(); await until(() => s.opened.length, "the browser"); cloud.openUrl(s.back()); await done; await until(() => cloud.state().link === "ready" && cloud.state().account.admin !== undefined, "the mates"); };
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "mates-projects-")); s = standIn(); boards = []; notices = [];
    s.db["mates/projects:list"] = { projects: [project] };
    s.db["mates/board:list"] = { cards: [card("k1", "todo", 1, { assignee: { kind: "mate", id: "m1", name: "Mia", character: "koala" } })] };
    s.db["mates/board:people"] = { users: [{ ...ada, imageUrl: "https://img.test/a.png" }], mates: [{ kind: "mate", id: "m1", name: "Mia", character: "koala" }, { kind: "mate", id: "m9", name: "Omar's", character: "koala" }], outside: [grok] };
    cloud = make();
  });
  afterEach(async () => { await cloud.close(); fs.rmSync(dir, { recursive: true, force: true }); });

  test("there are none signed out, nor on a server from before them, which still gives its mates", async () => {
    expect(cloud.state().projects).toBeNull();
    s.refuse = { "mates/projects:list": new Error("[CONVEX Q(mates/projects:list)] Could not find public function for 'mates/projects:list'") };
    await signIn();
    expect(cloud.state().projects).toBeNull();
    expect(cloud.state().mates.map((m) => m.name)).toEqual(["Mia", "Max"]);
  });

  test("a card someone gave me is told once, also when it came while the app was closed", async () => {
    const gave = (id, at) => ({ _id: id, projectId: "p1", title: `Card ${id}`, by: { kind: "user", id: "u2", name: "Omar" }, at });
    s.db["mates/board:givenToMe"] = { cards: [gave("k1", 5)] };
    await signIn();
    await until(() => cloud.state().projects);
    expect(notices).toEqual([]); // old news
    await cloud.close();
    s.db["mates/board:givenToMe"] = { cards: [gave("k2", 6), gave("k1", 5)] };
    cloud = make(); cloud.start();
    await until(() => notices.length, "the card");
    expect(notices).toEqual([{ kind: "card", card: { projectId: "p1", cardId: "k2" }, title: "Omar gave you a card", body: "Card k2" }]);
    s.tell("mates/board:givenToMe");
    expect(notices.length).toBe(1);
  });

  test("the list and an open board follow the server, until the board is left", async () => {
    await signIn();
    expect((await until(() => cloud.state().projects)).map((p) => p.name)).toEqual(["Market"]);
    expect(ids(await cloud.projects.board("p1"))).toEqual(["k1"]);
    s.set("mates/board:list", { cards: [card("k1", "in_progress", 1), card("k2", "todo", 1)] });
    expect(ids((await until(() => boards.find(([, c]) => c.length === 2)))[1])).toEqual(["k1", "k2"]);
    await cloud.projects.leave("p1");
    const heard = boards.length;
    s.set("mates/board:list", { cards: [] });
    expect(boards.length).toBe(heard);
    s.set("mates/projects:list", { projects: [] });
    expect(cloud.state().projects).toEqual([]);
  });

  test("the default project is asked for where none is, once, and never of a server that says nothing of one", async () => {
    const made = () => s.called("mates/board:ensureDefault");
    s.does = async (name) => { if (name === "mates/board:ensureDefault") s.set("mates/projects:list", { projects: [{ ...project, _id: "d", name: "Default", isDefault: true }] }); return "d"; };
    s.db["mates/projects:list"] = { projects: [{ ...project, isDefault: false }] };
    await signIn();
    await until(() => cloud.state().projects?.[0].isDefault, "the default project");
    s.tell("mates/projects:list");
    expect(made()).toEqual([{ organizationId: "org1" }]);
    s.set("mates/projects:list", { projects: [project] });
    expect(made()).toHaveLength(1);
  });

  test("a server that cannot make a default project is no trouble: its list stays as it is", async () => {
    s.db["mates/projects:list"] = { projects: [] };
    s.does = async () => { throw new Error("Could not find public function for 'mates/board:ensureDefault'"); };
    await signIn();
    await until(() => s.called("mates/board:ensureDefault").length, "the question");
    expect(cloud.state().projects).toEqual([]);
  });

  test("people's pictures are text by the time the window has them", async () => {
    await signIn();
    const { users, outside, own } = await cloud.projects.people();
    expect(users[0].imageUrl).toStartWith("data:image/png;base64,");
    expect(outside).toEqual([grok]);
    expect(own).toEqual(["m1", "g1"]); // not a teammate's mate, which only its owner may start
  });

  test("a change says only what was changed, and a refusal is the server's own sentence", async () => {
    await signIn();
    s.does = async (name) => (/:create$/.test(name) ? "new" : undefined);
    expect(await cloud.projects.create({ name: " Spring  market ", visibility: "me" })).toBe("new");
    await cloud.projects.addCard({ projectId: "p1", title: "Bags", column: "todo", assignee: grok });
    await cloud.projects.changeCard("k1", { assignee: null });
    await cloud.projects.changeCard("k1", { notes: "" });
    await cloud.projects.moveCard("k1", { column: "done", beforeId: "k2" });
    expect(s.called("mates/projects:create")).toEqual([{ organizationId: "org1", name: "Spring market", visibility: "me" }]);
    expect(s.called("mates/board:create")).toEqual([{ projectId: "p1", title: "Bags", column: "todo", assignee: { kind: "outside", id: "g1" } }]);
    expect(s.called("mates/board:update")).toEqual([{ cardId: "k1", assignee: null }, { cardId: "k1", notes: "" }]);
    expect(s.called("mates/board:move")).toEqual([{ cardId: "k1", column: "done", beforeId: "k2" }]);
    s.does = async () => { throw Object.assign(new Error("[CONVEX M] Server Error"), { data: "This card is gone." }); };
    await expect(cloud.projects.moveCard("k1", { column: "done" })).rejects.toThrow("This card is gone.");
  });

  test("starting one that waits for a yes answers that, and any other starts it", async () => {
    s.db["mates/board:list"] = { cards: [card("k1", "todo", 1), card("k2", "todo", 2, { assignee: grok, needsYou: true, work: { state: "waiting_ok", approvalId: "ok1" } })] };
    await signIn();
    await cloud.projects.board("p1");
    await cloud.projects.startCard("k2");
    await cloud.projects.startCard("k1");
    expect(s.called("mates/approvals:decide")).toEqual([{ approvalId: "ok1", decision: "approved" }]);
    expect(s.called("mates/board:start")).toEqual([{ cardId: "k1" }]);
  });

  test("a board opened before is there at once after a restart, out of reach too", async () => {
    await signIn();
    await cloud.projects.board("p1");
    await until(() => fs.readdirSync(dir, { recursive: true }).some((f) => /p1\.json$/.test(String(f))), "the kept board");
    await cloud.close();
    s.reach(false);
    cloud = make(); cloud.start();
    expect(cloud.state().projects.map((p) => p.name)).toEqual(["Market"]);
    expect(ids(await cloud.projects.board("p1"))).toEqual(["k1"]);
  });
});
