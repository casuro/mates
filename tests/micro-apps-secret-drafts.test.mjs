import { expect, test } from "bun:test";
import {
  addDraft,
  pasteIntoDraft,
  draftProblems,
  draftSaves,
  parseEnvText,
  saveSummary,
  settleDrafts,
} from "../apps/web/src/components/apps/secret-drafts.ts";

// New secrets typed on an app's Secrets page, several at once
// (apps/web/src/components/apps/secret-drafts.ts): a pasted .env becomes
// one draft per line, every draft is checked before anything is saved, and
// a Save that fails part way keeps only what was not saved.

const draft = (id, name, preview = "", live = "", existing) => ({
  id,
  name,
  values: { preview, live },
  ...(existing ? { existing } : {}),
});

test("a pasted .env becomes one entry per NAME=value line", () => {
  const text = [
    "# Stripe",
    "",
    "STRIPE_SECRET_KEY=sk_test_123",
    "export RESEND_API_KEY = re_abc ",
    'QUOTED="a value # not a comment"',
    "SINGLE='x=y'",
    "TRAILING=plain # a comment",
    "EMPTY=",
    "no equals sign here",
    "=no name",
    "WINDOWS=crlf\r",
  ].join("\n");
  expect(parseEnvText(text)).toEqual([
    { name: "STRIPE_SECRET_KEY", value: "sk_test_123" },
    { name: "RESEND_API_KEY", value: "re_abc" },
    { name: "QUOTED", value: "a value # not a comment" },
    { name: "SINGLE", value: "x=y" },
    { name: "TRAILING", value: "plain" },
    { name: "EMPTY", value: "" },
    { name: "WINDOWS", value: "crlf" },
  ]);
});

test("text with no NAME=value line is not a .env", () => {
  expect(parseEnvText("STRIPE_SECRET_KEY")).toEqual([]);
  expect(parseEnvText("# only a comment\n\n")).toEqual([]);
});

test("a value with an unmatched quote is kept as typed", () => {
  expect(parseEnvText('KEY="open')).toEqual([{ name: "KEY", value: '"open' }]);
});

test("every draft is checked: its name, a taken name, a repeat, a value", () => {
  const drafts = [
    draft("a", "stripe key", "sk"),
    draft("b", "OPENAI_API_KEY", "", "x"),
    draft("c", "STRIPE_KEY", "", "y"),
    draft("d", "CASURO_APP_TOKEN", "z"),
    draft("e", "9LIVES", "z"),
    draft("f", "NO_VALUE"),
    draft("g", "", "z"),
  ];
  expect(draftProblems(drafts, ["OPENAI_API_KEY"])).toEqual([
    null,
    "OPENAI_API_KEY is already in the list.",
    "STRIPE_KEY is in the list twice.",
    "Mates sets this one itself.",
    "Start with a capital letter.",
    "Give it a value.",
    "Give it a name.",
  ]);
});

test("a draft left from a Save that failed part way may add to its own row", () => {
  expect(draftProblems([draft("a", "STRIPE_KEY", "", "sk", true)], ["STRIPE_KEY"])).toEqual([null]);
});

test("each value of each draft is one save, under the stored name", () => {
  expect(draftSaves([draft("a", "stripe key", "p", "l"), draft("b", "RESEND", "", "r")])).toEqual([
    { id: "a", name: "STRIPE_KEY", space: "preview", value: "p" },
    { id: "a", name: "STRIPE_KEY", space: "live", value: "l" },
    { id: "b", name: "RESEND", space: "live", value: "r" },
  ]);
});

test("after a Save that failed part way, only what was not saved is left", () => {
  const drafts = [draft("a", "ONE", "p1", "l1"), draft("b", "two", "p2", "l2"), draft("c", "THREE", "p3")];
  const result = settleDrafts(drafts, [
    { id: "a", space: "preview", ok: true },
    { id: "a", space: "live", ok: true },
    { id: "b", space: "preview", ok: true },
    { id: "b", space: "live", ok: false },
    { id: "c", space: "preview", ok: false },
  ]);
  expect(result.saved).toEqual(["ONE", "TWO (preview)"]);
  expect(result.failed).toEqual(["TWO (live)", "THREE"]);
  expect(result.left).toEqual([
    { id: "b", name: "TWO", values: { preview: "", live: "l2" }, existing: true },
    { id: "c", name: "THREE", values: { preview: "p3", live: "" }, existing: false },
  ]);
});

test("a Save says what it saved and what it did not", () => {
  expect(saveSummary(["ONE"], [])).toBe("ONE saved");
  expect(saveSummary(["ONE", "TWO", "THREE"], [])).toBe("3 secrets saved");
  expect(saveSummary([], ["ONE", "TWO"])).toBe("Not saved: ONE and TWO.");
  expect(saveSummary(["ONE", "TWO (preview)"], ["TWO (live)", "THREE", "FOUR"])).toBe(
    "Saved ONE and TWO (preview). Not saved: TWO (live), THREE and FOUR.",
  );
});

test("Add secret pressed again adds another row, below the open ones", () => {
  const one = addDraft(null, "1");
  expect(one).toEqual([{ id: "1", name: "", values: { preview: "", live: "" } }]);
  const typed = [{ ...one[0], name: "FIRST", values: { preview: "p", live: "" } }];
  const two = addDraft(typed, "2");
  expect(two.map((d) => d.id)).toEqual(["1", "2"]);
  expect(two[0]).toEqual(typed[0]);
  expect(addDraft(two, "3").map((d) => d.id)).toEqual(["1", "2", "3"]);
});

test("a .env pasted into a row's name fills it and adds a row per other line", () => {
  let next = 10;
  const newId = () => String(next++);
  const drafts = [draft("a", "KEEP", "k"), draft("b", "", "", "live typed"), draft("c", "LAST", "z")];
  const pasted = parseEnvText("ONE=1\n# skip\nTWO='2'\nTHREE=");
  expect(pasteIntoDraft(drafts, "b", pasted, newId)).toEqual([
    draft("a", "KEEP", "k"),
    draft("b", "ONE", "1", "live typed"),
    draft("10", "TWO", "2"),
    draft("11", "THREE"),
    draft("c", "LAST", "z"),
  ]);
});

test("a pasted line with no value keeps what the row's Preview already had", () => {
  expect(pasteIntoDraft([draft("a", "", "typed")], "a", [{ name: "KEY", value: "" }], () => "x")).toEqual([
    draft("a", "KEY", "typed"),
  ]);
});
