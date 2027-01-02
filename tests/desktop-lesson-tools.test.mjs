import { afterEach, beforeEach, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createLessonTools } from "../apps/desktop/electron/lesson-tools.cjs";
import { createLessons } from "../apps/desktop/electron/lessons.cjs";
import { systemPrompt } from "../apps/desktop/electron/prompt.cjs";
import { createTools } from "../apps/desktop/electron/tools.cjs";

// What a mate on this Mac does with the lessons of its owner.
let root, lessons, tools, asked, answer, mode, there, changes, steps;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "mates-lesson-tools-"));
  lessons = createLessons({ dir: path.join(root, "lessons") });
  asked = []; answer = { answer: "yes" }; mode = "ask"; there = true; changes = 0; steps = [];
  const engine = { approval: () => mode, step: (_id, s) => steps.push(s.text), ask: async (_id, what) => { asked.push(what); return answer; } };
  const own = createLessonTools({ engine, lessons: () => lessons, here: () => there, changed: () => changes++ });
  tools = createTools({ engine, store: {}, browser: { tools: [] }, lessons: own });
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));
const use = async (name, args = {}, signal) => JSON.parse((await tools.call("m1", name, args, signal))[0].text);
const two = { title: "Send an invoice", description: "From nothing to sent.", about: "For a new colleague.", steps: [{ do: "Open Numbers", notes: "It is done when Numbers is in front." }, { do: "Press New Document", notes: "At the bottom left. It is done when\nthe templates show." }] };

test("a mate writes a lesson, and it is taught as it was written", async () => {
  const made = await use("lesson_write", two);
  expect(lessons.get(made.lesson)).toEqual({ title: two.title, about: "From nothing to sent. For a new colleague.", steps: [two.steps[0], { do: "Press New Document", notes: "At the bottom left. It is done when the templates show." }] });
  expect([asked.length, changes, steps]).toEqual([0, 1, ["Wrote a lesson: Send an invoice"]]);
  expect((await use("lesson_list")).map((l) => l.title)).toContain("Send an invoice");
  expect((await use("lesson_read", { lesson: made.lesson })).steps).toHaveLength(2);
});
test("a second one with the same title is a new one", async () => {
  const a = await use("lesson_write", two), b = await use("lesson_write", two);
  expect(a.lesson).not.toBe(b.lesson);
});
test("words that look like Markdown stay words", async () => {
  const { lesson } = await use("lesson_write", { title: "Odd", about: "# 1", steps: [{ do: "1. Type - and press Return", notes: "2. is not a step\n3. nor is this" }, { do: "# Heading", notes: "- a point" }] });
  expect(lessons.get(lesson).steps).toEqual([{ do: "1. Type - and press Return", notes: "2. is not a step 3. nor is this" }, { do: "# Heading", notes: "- a point" }]);
});
test("words that begin like a block of code lose no step", async () => {
  for (const mark of ["```", "~~~"]) {
    const { lesson } = await use("lesson_write", { title: "Code", about: `${mark} first`, steps: [{ do: "Open Terminal", notes: `${mark} then this` }, { do: "Press Return", notes: "It is done when a line shows." }] });
    expect(lessons.get(lesson).steps.map((x) => x.do)).toEqual(["Open Terminal", "Press Return"]);
  }
});
test("one that is there is changed only with a yes", async () => {
  const { lesson } = await use("lesson_write", two), next = { ...two, lesson, title: "Send a bill" };
  answer = { answer: "no", text: "Keep it" };
  expect((await tools.call("m1", "lesson_write", next))[0].text).toContain("Keep it");
  expect([lessons.get(lesson).title, asked[0].title]).toEqual(["Send an invoice", 'Change the lesson "Send an invoice"']);
  answer = { answer: "yes" };
  expect((await use("lesson_write", next)).lesson).toBe(lesson);
  expect(lessons.get(lesson).title).toBe("Send a bill");
  mode = "edits";
  await use("lesson_write", { ...two, lesson });
  expect([asked.length, lessons.get(lesson).title]).toEqual([2, "Send an invoice"]);
});
test("what the person wrote while they were asked stays, as a lesson of its own", async () => {
  const { lesson } = await use("lesson_write", two), mine = { title: "Send an invoice", description: "", body: "1. Mine" };
  answer = { get answer() { lessons.put({ ...mine, id: lesson }); return "yes"; } };
  await use("lesson_write", { ...two, lesson, title: "Send a bill" });
  expect(lessons.get(lesson).title).toBe("Send a bill");
  expect(lessons.list().filter((l) => l.body === mine.body)).toHaveLength(1);
});
test("what is no lesson is refused, and nothing is written", async () => {
  const before = lessons.list().length, over = new AbortController();
  over.abort();
  for (const bad of [{ title: "x", steps: [] }, { title: "", steps: two.steps }, { title: "x", steps: [{ do: " " }] }, { ...two, lesson: "../elsewhere" }, { ...two, steps: Array(31).fill(two.steps[0]) }]) await expect(use("lesson_write", bad)).rejects.toThrow();
  await expect(use("lesson_write", two, over.signal)).rejects.toThrow("over");
  expect(lessons.list()).toHaveLength(before);
});
test("without a Wingmate there are no such tools, and nothing is said of them", async () => {
  const names = () => tools.list("m1").map((t) => t.name).filter((n) => n.startsWith("lesson_")), told = (on) => systemPrompt({ mate: { name: "Ada" }, notes: "", routines: [], lessons: on, now: 0 }).includes("- Lessons:");
  expect([names().length, told(true)]).toEqual([3, true]);
  there = false;
  expect([names().length, told(false)]).toEqual([0, false]);
  await expect(use("lesson_list")).rejects.toThrow("no tool");
});
