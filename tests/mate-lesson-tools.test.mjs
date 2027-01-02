import { expect, test } from "bun:test";
import { createRequire } from "node:module";
import { lessonTools } from "../apps/agents/flue/src/lesson-tools.ts";
import * as links from "../apps/web/convex/lessons/shared.ts";
import * as tools from "../apps/web/convex/mates/lessonTools.ts";
import { SECRET, withTestEnv, world } from "./mate-channel-world.mjs";

// A mate's lesson tools: the Flue tools run against the real Convex handlers
// over the in-memory database, and what they write read as the Mac app reads it.

const require = createRequire(import.meta.url);
const { readLesson, stepsOf } = require("../apps/desktop/electron/lessons.cjs");

withTestEnv();

async function setup() {
  const w = await world();
  const handler = async (ref, args) => await tools[String(ref[Symbol.for("functionName")]).split(":")[1]]._handler(w.ctx(null), args);
  const convex = { query: handler, mutation: handler, action: handler };
  const call = async (name, data = {}, mateId = "mate_nora") =>
    (await lessonTools({ convex: () => convex, secret: () => SECRET, mateId }).find((t) => t.name === name).run({ data, step: { do: (_name, fn) => fn() } })).output;
  const json = async (...args) => JSON.parse(await call(...args));
  return { w, call, json, rows: () => w.b.tables.lessons ?? [] };
}
const two = { title: "Send an invoice", description: "From nothing to sent.", about: "For a new colleague.", steps: [{ do: "Open Numbers", notes: "It is done when Numbers is in front." }, { do: "Press New Document", notes: "At the bottom left. It is done when\nthe templates show." }] };

test("the tools are those of a mate on a Mac, with the same inputs, and none starts or shares", () => {
  const { createLessonTools } = require("../apps/desktop/electron/lesson-tools.cjs");
  const mac = createLessonTools({ engine: {}, lessons: () => ({}), here: () => true }).tools;
  const cloud = lessonTools({ convex: () => ({}), secret: () => "", mateId: "m" });
  expect(cloud.map((t) => t.name)).toEqual(Object.keys(mac));
  for (const t of cloud) expect(Object.keys(t.input.entries).sort()).toEqual(Object.keys(mac[t.name].inputSchema.properties).sort());
});

test("a mate writes a lesson for its owner, and the Mac app reads it as it was written", async () => {
  const s = await setup();
  const made = await s.json("lesson_write", two);
  expect(made).toMatchObject({ title: two.title, steps: 2 });
  expect(made.shared).toBeUndefined();
  const [row] = s.rows();
  expect([row.userId, row.key, row.token]).toEqual(["user_noor", made.lesson, undefined]);
  expect(stepsOf(readLesson(row).body)).toEqual({ about: two.about, steps: [two.steps[0], { do: "Press New Document", notes: "At the bottom left. It is done when the templates show." }] });
  expect(await s.json("lesson_list")).toEqual([{ lesson: made.lesson, title: two.title, description: two.description }]);
  expect(await s.json("lesson_read", { lesson: made.lesson })).toEqual({ lesson: made.lesson, title: two.title, description: two.description, body: row.body });
  expect((await s.json("lesson_write", two)).lesson).not.toBe(made.lesson);
});

test("words that look like Markdown stay words", async () => {
  const s = await setup();
  const steps = [
    { do: "1. Type - and press Return", notes: "2. is not a step\n3. nor is this" },
    { do: "# Heading", notes: "- a point" },
    { do: "> Quote\u2028* star", notes: "```\n4. no step\n```" },
    { do: "+ plus", notes: "~~~ 5. nor this" },
    { do: "Last", notes: "" },
  ];
  const { lesson } = await s.json("lesson_write", { title: "Odd\n# title", about: "```# 1", steps });
  const row = s.rows()[0];
  expect(row.title).toBe("Odd # title");
  const read = stepsOf(row.body);
  expect(read.steps.map((x) => x.do)).toEqual(["1. Type - and press Return", "# Heading", "> Quote * star", "+ plus", "Last"]);
  expect(read.steps.slice(0, 2).map((x) => x.notes)).toEqual(["2. is not a step 3. nor is this", "- a point"]);
  // What was read and is written back gains no more marks.
  const again = row.body.match(/^2\. (.+)$/m)[1];
  await s.json("lesson_write", { title: "Odd", steps: [{ do: again, notes: "" }], lesson });
  expect(s.rows()[0].body).toBe(`1. ${again}`);
});

test("replacing one keeps its id, and one that is shared by link is the owner's alone to change", async () => {
  const s = await setup();
  const { lesson } = await s.json("lesson_write", two);
  expect((await s.json("lesson_write", { ...two, title: "Send a bill", lesson })).lesson).toBe(lesson);
  expect(s.rows()).toHaveLength(1);
  const token = (s.rows()[0].token = "t".repeat(43));
  const before = structuredClone(s.rows());
  const said = await s.call("lesson_write", { ...two, title: "Third", lesson });
  expect(said).toContain("Not done: This lesson is shared by link");
  expect(said).toContain("new one");
  expect(s.rows()).toEqual(before);
  expect((await links.read._handler(s.w.ctx(null), { secret: SECRET, token })).title).toBe("Send a bill");
  for (const told of [said, await s.call("lesson_list"), await s.call("lesson_read", { lesson })]) expect(told).not.toContain(token);
  expect(await s.call("lesson_list")).toContain('"shared":true');
  delete s.rows()[0].token; // the owner stopped it
  expect((await s.json("lesson_write", { ...two, title: "Third", lesson })).title).toBe("Third");
});

test("a step of characters nobody sees is no step", async () => {
  const s = await setup();
  expect(await s.call("lesson_write", { title: "x", steps: [{ do: "\u200b\u2060", notes: "" }] })).toContain("Each step says what to do.");
});

test("another person's lessons are not there, for reading or replacing", async () => {
  const s = await setup();
  const { lesson } = await s.json("lesson_write", two);
  expect(await s.json("lesson_list", {}, "mate_jules")).toEqual([]);
  expect(await s.call("lesson_read", { lesson }, "mate_jules")).toContain("Not done: There is no such lesson.");
  expect(await s.call("lesson_write", { ...two, title: "Mine now", lesson }, "mate_jules")).toContain("Not done: There is no such lesson.");
  expect(s.rows().map((r) => r.title)).toEqual([two.title]);
});

test("what is no lesson is refused, and nothing is written", async () => {
  const s = await setup();
  for (const [bad, why] of [
    [{ title: "x", steps: [] }, "at least one step"],
    [{ title: " ", steps: two.steps }, "title is empty"],
    [{ title: "x", steps: [{ do: " ", notes: "" }] }, "what to do"],
    [{ title: "x", steps: Array(31).fill(two.steps[0]) }, "at most 30"],
    [{ title: "x", steps: Array(30).fill({ do: "Go", notes: "n".repeat(2000) }) }, "longer than 20,000"],
    [{ ...two, lesson: "../elsewhere" }, "no such lesson"],
  ]) expect(await s.call("lesson_write", bad)).toMatch(new RegExp(`^Not done: .*${why}`));
  expect(s.rows()).toEqual([]);
});

test("the wrong secret, or an owner who left, gets nothing", async () => {
  const s = await setup();
  const args = { secret: "wrong", mateId: "mate_nora" };
  for (const [fn, more] of [[tools.list, {}], [tools.read, { lesson: "x" }], [tools.write, two]]) await expect(fn._handler(s.w.ctx(null), { ...args, ...more })).rejects.toThrow();
  s.w.b.tables.memberships.find((m) => m.userId === "user_noor").status = "removed";
  expect(await s.call("lesson_list")).toContain("no longer in the organization");
  expect(await s.call("lesson_write", two)).toContain("no longer in the organization");
  expect(s.rows()).toEqual([]);
});
