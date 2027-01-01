import { expect, test } from "bun:test";
import { beingWorkedOn, boardSections, firstColumn, notesWithheld, peopleIn, projectsToMoveTo, textToSave, waitingCount } from "../apps/mobile/src/lib/projects.ts";

// A project on the phone: which column it opens on, what it lists, and what each card allows.

const NOOR = { kind: "user", id: "noor", name: "Noor" };
const card = (over) => ({ _id: "a", projectId: "p", title: "Find a venue", column: "todo", rank: 0, creator: NOOR, createdAt: 0, updatedAt: 0, ...over });
const project = (over) => ({ _id: "p", name: "Launch", visibility: "team", isDefault: false, needsYou: 0, ...over });

test("a board opens where something waits, else on the first column with a card", () => {
  expect(firstColumn([])).toBe("todo");
  expect(firstColumn([card({ column: "done" }), card({ column: "in_progress" })])).toBe("in_progress");
  expect(firstColumn([card({}), card({ column: "in_review", needsYou: true })])).toBe("in_review");
});

test("one column is listed in order, and a search looks through all of them", () => {
  const cards = [card({ _id: "b", rank: 2 }), card({ _id: "a", rank: 1 }), card({ _id: "c", column: "done", title: "Venue paid" })];
  expect(boardSections(cards, "todo", "").map((s) => [s.column, s.data.map((c) => c._id)])).toEqual([["todo", ["a", "b"]]]);
  expect(boardSections(cards, "todo", "venue").map((s) => s.column)).toEqual(["todo", "done"]);
  expect(boardSections(cards, "in_review", "")).toEqual([{ column: "in_review", data: [] }]);
  expect(boardSections(cards, "todo", "nothing")).toEqual([]);
});

test("a private project's cards go to no other person", () => {
  const people = { users: [NOOR, { ...NOOR, id: "adam" }], mates: [{ kind: "mate", id: "m", name: "Nora" }], outside: [] };
  expect(peopleIn(people, project({ visibility: "me" }), "noor")).toEqual({ ...people, users: [NOOR] });
  expect(peopleIn(people, project({}), "noor")).toBe(people);
});

test("only the default project and an Inbox let a card go, the team's to the team's", () => {
  const first = project({ _id: "d", isDefault: true });
  const inbox = project({ _id: "i", inbox: true, visibility: "me" });
  const mine = project({ _id: "m", visibility: "me" });
  const all = [first, project({}), mine, inbox];
  expect(projectsToMoveTo(all, project({}))).toEqual([]);
  expect(projectsToMoveTo(all, first).map((p) => p._id)).toEqual(["p"]);
  expect(projectsToMoveTo(all, inbox).map((p) => p._id)).toEqual(["d", "p", "m"]);
});

test("a card being worked on stays with who does it", () => {
  expect(beingWorkedOn(card({}))).toBe(false);
  expect(beingWorkedOn(card({ work: { state: "waiting_ok" } }))).toBe(true);
  expect(beingWorkedOn(card({ work: { state: "failed" } }))).toBe(false);
});

test("notes from someone else's chat are not shown as empty", () => {
  const mate = { kind: "mate", id: "m", name: "Nora" };
  expect(notesWithheld(card({ creator: mate, work: { state: "working" } }))).toBe(true);
  expect(notesWithheld(card({ creator: mate, work: { state: "working", chat: { mateId: "m" } } }))).toBe(false);
  expect(notesWithheld(card({}))).toBe(false);
});

test("leaving a field sends only what changed, and never an empty title", () => {
  expect(textToSave(undefined, "a", true)).toBeNull();
  expect(textToSave(" a ", "a", true)).toBeNull();
  expect(textToSave("", "a", true)).toBeNull();
  expect(textToSave("", "a", false)).toBe("");
  expect(textToSave("b ", "a", true)).toBe("b");
});

test("what waits is counted over every project", () => {
  expect(waitingCount([])).toBe("");
  expect(waitingCount([project({ needsYou: 2 }), project({ needsYou: 1 })])).toBe("3");
  expect(waitingCount([project({ needsYou: 150 })])).toBe("99+");
});
