import { expect, test } from "bun:test";
import { age, handOver, indexAt, laneCards, matchesSearch, meFirst, neighbours, ranFor, rankBetween, stateLine, staysPut, stepPlace } from "../apps/web/src/lib/board-view.ts";
import { BOARD_COLUMNS } from "../apps/web/src/lib/project-board.ts";

// A project's board as the page works it out from its cards.

const noor = { kind: "user", id: "n", name: "Noor" };
const ada = { kind: "mate", id: "ada", name: "Ada" };
const grok = { kind: "outside", id: "g", name: "Grok Bot" };
const card = (id, rank, extra = {}) => ({ _id: id, title: `Card ${id}`, column: "todo", rank, creator: noor, createdAt: 0, ...extra });
const lane = [card("a", 1), card("b", 2), card("c", 3), card("d", 4)];
const ids = (cards) => cards.map((c) => c._id);
const between = ({ above, below }) => [above?._id ?? null, below?._id ?? null];

test("a lane holds its own cards by rank, and two of one rank keep one order", () => {
  const cards = [card("z", 2), card("y", 2), card("x", 1), card("w", 0, { column: "done" })];
  expect(ids(laneCards(cards, "todo"))).toEqual(["x", "y", "z"]);
  expect(ids(laneCards([...cards].reverse(), "todo"))).toEqual(["x", "y", "z"]);
});

test("a card lands between the two it was dropped between", () => {
  expect(between(neighbours(lane, lane, "x", 0))).toEqual([null, "a"]);
  expect(between(neighbours(lane, lane, "x", 2))).toEqual(["b", "c"]);
  expect(between(neighbours(lane, lane, "x", 4))).toEqual(["d", null]);
  expect(between(neighbours([], [], "x", 0))).toEqual([null, null]);
  // Within its own lane it is not its own neighbour.
  expect(between(neighbours(lane, lane, "b", 1))).toEqual(["a", "c"]);
});

test("while a search hides cards, it lands beside the one shown", () => {
  const shown = [lane[0], lane[3]];
  expect(between(neighbours(lane, shown, "x", 1))).toEqual(["a", "b"]);
  expect(between(neighbours(lane, [lane[3]], "x", 0))).toEqual(["c", "d"]);
  expect(between(neighbours(lane, [], "x", 0))).toEqual(["d", null]);
});

test("the rank drawn at once puts it there", () => {
  for (let index = 0; index <= lane.length; index++) {
    const { above, below } = neighbours(lane, lane, "x", index);
    const drawn = laneCards([...lane, card("x", rankBetween(above, below))], "todo");
    expect(drawn.findIndex((c) => c._id === "x")).toBe(index);
  }
});

test("a drop where the card already is changes nothing", () => {
  expect(staysPut(lane, lane[1], { column: "todo", index: 1 })).toBe(true);
  expect(staysPut(lane, lane[1], { column: "todo", index: 2 })).toBe(false);
  expect(staysPut(lane, lane[1], { column: "done", index: 1 })).toBe(false);
});

test("arrow keys move a picked-up card and stop at the edges", () => {
  const size = (column) => ({ todo: 3, in_progress: 1, in_review: 0, done: 5 })[column];
  const step = (column, index, key) => stepPlace({ column, index }, key, BOARD_COLUMNS, size);
  expect(step("todo", 0, "ArrowUp")).toBeNull();
  expect(step("todo", 3, "ArrowDown")).toBeNull();
  expect(step("todo", 2, "ArrowDown")).toEqual({ column: "todo", index: 3 });
  expect(step("todo", 3, "ArrowRight")).toEqual({ column: "in_progress", index: 1 });
  expect(step("todo", 0, "ArrowLeft")).toBeNull();
  expect(step("done", 0, "ArrowRight")).toBeNull();
  expect(step("todo", 0, "Tab")).toBeNull();
});

test("a pointer's place is counted from the middles of the cards", () => {
  expect(indexAt([], 50)).toBe(0);
  expect([5, 15, 25, 99].map((y) => indexAt([10, 20, 30], y))).toEqual([0, 1, 2, 3]);
});

test("a search reads the title, the notes and both names, every word of it", () => {
  const one = card("a", 1, { title: "Book the hall", notes: "Ask Weiss", assignee: grok });
  for (const words of ["", "  ", "HALL", "weiss", "noor hall", "grok"]) expect(matchesSearch(one, words)).toBe(true);
  expect(matchesSearch(one, "hall plants")).toBe(false);
});

test("a card says how the work stands only when there is something to say", () => {
  const line = (work, needsYou) => stateLine(card("a", 1, { assignee: ada, work, needsYou }));
  expect(line(undefined)).toBeNull();
  expect(line({ state: "done" })).toBeNull();
  expect(line({ state: "needs_you", question: "Which?" }, true)).toMatchObject({ tone: "waiting", detail: "Which?" });
  expect(line({ state: "waiting_ok" }, true)).toMatchObject({ tone: "waiting" });
  // Someone else's to answer.
  for (const state of ["needs_you", "waiting_ok"]) expect(line({ state })).toMatchObject({ tone: "quiet" });
  expect(line({ state: "failed", reason: "No phone" })).toMatchObject({ tone: "failed", detail: "No phone" });
  expect(line({ state: "working" })).toMatchObject({ tone: "working" });
});

test("a card is handed over once: not a person's, not one at work, again after it failed", () => {
  const mine = new Set(["ada", "g"]);
  const due = (assignee, work, column = "todo", own = mine) => handOver(card("a", 1, { assignee, work, column }), own);
  expect(due(undefined)).toBeNull();
  expect(due(noor)).toBeNull();
  expect(due(ada)).toBe("Start");
  expect(due(grok)).toBe("Send");
  expect(due(grok, { state: "working" })).toBeNull();
  expect(due(grok, { state: "failed" })).toBe("Try again");
  // Only the person who may say yes to it gets its approval.
  expect(due(grok, { state: "waiting_ok" })).toBeNull();
  expect(due(grok, { state: "waiting_ok", approvalId: "ok" })).toBe("Send");
  expect(due(ada, undefined, "done")).toBeNull();
  // Someone else's mate is theirs to start.
  expect(due(ada, undefined, "todo", new Set())).toBeNull();
  expect(due(ada, { state: "failed" }, "todo", new Set(["g"]))).toBeNull();
});

test("times are short", () => {
  expect([0, 59e3, 4 * 60e3, 3 * 3600e3, 50 * 3600e3, -5].map(age)).toEqual(["now", "now", "4m", "3h", "2d", "now"]);
  expect([-1, 247e3, 3600e3, 7500e3].map(ranFor)).toEqual(["0:00", "4:07", "1 h", "2 h 5 min"]);
});

test("the reader comes first among the people", () => {
  expect(meFirst([ada, grok, noor], "n")[0]).toBe(noor);
});
