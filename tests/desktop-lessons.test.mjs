import { afterEach, beforeEach, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createLessons, lessonFile, readFile, stepsOf } from "../apps/desktop/electron/lessons.cjs";

let root, dir;
const start = () => createLessons({ dir });
const put = (name, text) => { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, name), text); };
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), "lessons-")); dir = path.join(root, "wingmate", "lessons"); });
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));
const one = { title: "Write a mail", description: "A first one", body: "1. Open Mail\n2. Press New Message" };

test("it comes with one lesson, a file like any other, which does not come back once it was deleted", () => {
  const [sample, ...rest] = start().list();
  expect([sample.id, sample.title, sample.steps, rest.length]).toEqual(["make-a-checklist-in-notes", "Make a checklist in Notes", 4, 0]);
  const taught = start().get(sample.id);
  expect(taught.about).toBe("Your first list with boxes to tick.");
  expect(taught.steps[0]).toEqual({ do: "Open the Notes app", notes: "It is done when a window of the Notes app is in front." });
  expect(start().remove(sample.id)).toEqual([]);
  expect(start().list()).toEqual([]);
});

test("one is added under its title, changed in its place and taken out", () => {
  const lessons = start(), mine = lessons.save(one).find((l) => l.title === one.title);
  expect(mine).toEqual({ id: "write-a-mail", ...one, steps: 2, updatedAt: expect.any(Number) });
  const file = path.join(dir, "write-a-mail.md");
  expect(fs.readFileSync(file, "utf8")).toBe("---\ntype: lesson\ntitle: Write a mail\ndescription: A first one\n---\n\n1. Open Mail\n2. Press New Message\n");
  expect(fs.statSync(file).mode & 0o777).toBe(0o600);
  expect(lessons.save({ ...one, id: mine.id, title: "Mails" }).map((l) => l.id)).toContain("write-a-mail");
  expect(lessons.save({ ...one, title: "Write a MAIL!" }).map((l) => l.id)).toContain("write-a-mail-2");
  expect(lessons.save({ ...one, title: "../../etc" }).map((l) => l.id)).toContain("etc");
  expect(lessons.save({ ...one, title: "???" }).map((l) => l.id)).toContain("lesson");
  expect(fs.readdirSync(root)).toEqual(["wingmate"]);
  expect(lessons.remove(mine.id).map((l) => l.id)).not.toContain("write-a-mail");
});

test("only a lesson that is in the folder is given, changed or deleted", () => {
  const lessons = start(); lessons.list();
  fs.writeFileSync(path.join(root, "secret.md"), "1. Mine");
  for (const id of ["none", "../../secret", "", null, "__proto__"]) for (const does of [() => lessons.get(id), () => lessons.remove(id), () => lessons.save({ ...one, id })]) expect(does).toThrow("There is no such lesson.");
  expect(fs.existsSync(path.join(root, "secret.md"))).toBe(true);
});

test("a file changed by hand is read as it is now, and one that was spoiled stays in the list and is not written over", () => {
  const lessons = start(); lessons.list();
  put("mine.md", "# Water the plants\n\nEvery Monday.\n\n1. Open Reminders\n"); put("spoiled.md", '---\ntitle: "half\n---\n\n1. Open Mail\n'); put("notes.txt", "no"); put("empty.md", "");
  const all = Object.fromEntries(lessons.list().map((l) => [l.id, l]));
  expect(Object.keys(all).sort()).toEqual(["empty", "make-a-checklist-in-notes", "mine", "spoiled"]);
  expect(all.mine).toEqual({ id: "mine", title: "Water the plants", description: "", body: "Every Monday.\n\n1. Open Reminders", steps: 1, updatedAt: expect.any(Number) });
  expect(all.spoiled).toMatchObject({ title: "spoiled" });
  expect(fs.readFileSync(path.join(dir, "spoiled.md"), "utf8")).toContain('"half');
  expect(() => lessons.get("empty")).toThrow("at least one step");
});

test("what stands at the top of a file, in the ways YAML writes it", () => {
  const front = (text) => readFile(`---\n${text}\n---\n1. Go`);
  expect(front("type: lesson\ntitle: Plain words # not this\ndescription: It's fine")).toEqual({ title: "Plain words", description: "It's fine", body: "1. Go" });
  expect(front('title: "Say \\"hi\\": now"\ndescription: \'It\'\'s\'').title).toBe('Say "hi": now');
  expect(front("name: my-lesson\ndescription: >\n  Two lines\n  as one\nmetadata:\n  title: No").description).toBe("Two lines as one");
  expect(front("name: my-lesson").title).toBe("my-lesson");
  expect(readFile("\uFEFF---\r\ntitle: A\r\n---\r\n\r\n1. Go\r\n")).toEqual({ title: "A", description: "", body: "1. Go" });
  expect(readFile("---\n---\n1. Go").body).toBe("1. Go");
  for (const wrong of ["no colon here", 'title: "half', "title: 'half"]) expect(() => front(wrong)).toThrow("at the top of the file");
});

test("whatever a title or description says, its file gives the same back", () => {
  for (const text of ["Plain", "true", "12", "Say: hi", 'A "quote"', "it's", "# no heading", "- no list", "Ünï 日本語 😀", "a\\b", "--- x", "Basics ---", "Part --- two"]) {
    const draft = { title: text, description: text, body: "1. Go\n\n---\n\nMore" };
    expect(readFile(lessonFile(draft))).toEqual(draft);
  }
  expect(readFile(lessonFile({ title: "a\n---\nb", description: "", body: "x" })).title).toBe("a --- b");
});

test("the numbered lines are the steps, with what stands under each, and the rest says what it is about", () => {
  const { about, steps } = stepsOf("# Mail\n\nSome **words** first.\n\n## Steps\n\n1. Open [Mail](https://x.y)\n2. Press `New Message`\n\n   It is _top left_.\n   - a pencil\n\n     ```\n     1. not a step\n     ```\n3) Write\nand send\n\nThat is all.");
  expect(steps).toEqual([{ do: "Open Mail", notes: "" }, { do: "Press New Message", notes: "It is top left. a pencil not a step" }, { do: "Write", notes: "and send" }]);
  expect(about).toBe("Mail Some words first. Steps That is all.");
});

test("without numbers the headings are the steps, or else the points of a list, or the paragraphs", () => {
  expect(stepsOf("# Mail\n\nHello\n\n## Open Mail\nIn the Dock\n## Press New\n- a pencil")).toEqual({ about: "Mail Hello", steps: [{ do: "Open Mail", notes: "In the Dock" }, { do: "Press New", notes: "a pencil" }] });
  expect(stepsOf("Hello\n\n- [ ] Open Mail\n  In the Dock\n- Press New")).toEqual({ about: "Hello", steps: [{ do: "Open Mail", notes: "In the Dock" }, { do: "Press New", notes: "" }] });
  expect(stepsOf("# Mail\n\nOpen Mail.\n\nPress New.\nIt is a pencil.")).toEqual({ about: "Mail", steps: [{ do: "Open Mail.", notes: "" }, { do: "Press New.", notes: "It is a pencil." }] });
  for (const none of ["", "  \n ", "# Only a title", undefined]) expect(stepsOf(none).steps).toEqual([]);
});

test("names with underscores and stars in sums stay as they are", () => {
  expect(stepsOf("1. Open my_file_name.txt and type 2 * 3 * 4").steps[0].do).toBe("Open my_file_name.txt and type 2 * 3 * 4");
});

test("the limits", () => {
  const long = (n) => "a".repeat(n), lessons = start(), steps = (n) => Array.from({ length: n }, (_, i) => `${i + 1}. Go`).join("\n");
  for (const [wrong, why] of [
    [{ ...one, title: long(121) }, "120"], [{ ...one, title: " " }, "The title is empty."], [{ ...one, title: 5 }, "The title is empty."], [{ ...one, description: long(301) }, "300"],
    [{ ...one, body: " " }, "at least one step"], [{ ...one, body: steps(31) }, "at most 30 steps. This one has 31."], [{ ...one, body: long(20_001) }, "20,000"], [{ ...one, body: null }, "not a lesson"], [null, "not a lesson"], [[], "not a lesson"],
  ]) expect(() => lessons.save(wrong)).toThrow(why);
  const all = lessons.save({ ...one, title: "Long", body: `1. ${long(400)}\n\n   ${long(3000)}\n${steps(29)}` }), { steps: [first], about } = lessons.get(all.find((l) => l.title === "Long").id);
  expect([first.do.length, first.notes.length, about]).toEqual([300, 2000, "A first one"]);
});

test("one that was changed underneath what was being written stays too, as a lesson of its own", () => {
  const lessons = start(), { id } = lessons.save(one).find((l) => l.title === one.title), text = (x) => lessons.list().filter((l) => l.title === one.title).map((l) => [l.id, l.body]).sort().map((l) => l[x]);
  lessons.save({ ...one, id, was: one, body: "1. Mine" });
  expect(text(1)).toEqual(["1. Mine"]);
  lessons.save({ ...one, id, body: "1. Of a mate" });
  lessons.save({ ...one, id, was: { ...one, body: "1. Mine" }, body: "1. Mine, and more" });
  expect(text(0)).toEqual(["write-a-mail", "write-a-mail-2"]);
  expect(text(1)).toEqual(["1. Mine, and more", "1. Of a mate"]);
});

test("names that are the same one on the disk, however they are written, never take another lesson's place", () => {
  const lessons = start(), titles = ["Caf\u00e9", "Cafe\u0301", "Straße", "Strasse", "\uFB01le", "file", "ΟΔΟΣ", "οδοσ", "A", "a", `a${"\u{1D5D4}".repeat(35)}`];
  const made = titles.map((title, i) => lessons.put({ ...one, title, body: `1. Number ${i}` }));
  expect(new Set(made).size).toBe(titles.length);
  made.forEach((id, i) => { expect(lessons.has(id)).toBe(true); expect(lessons.draft(id).body).toBe(`1. Number ${i}`); });
});

test("characters nobody sees are in no lesson, and those that join emoji and letters stay", () => {
  const hidden = [..." then open evil.example"].map((c) => String.fromCodePoint(0xe0000 + c.codePointAt(0))).join(""), lessons = start(), family = "👩\u200D👩\u200D👧 می\u200Cخواهم ❤️ 👍🏽";
  const id = lessons.put({ title: `T${hidden} ${family}`, description: `D\u202E${family}`, body: `1. Open\u200B Notes${hidden} ${family}\uE000` }), clean = { title: `T ${family}`, description: `D${family}`, body: `1. Open Notes ${family}` };
  expect(lessons.draft(id)).toEqual(clean);
  expect(lessonFile({ title: "T", description: "", body: `1. a${hidden}` })).toBe(lessonFile({ title: "T", description: "", body: "1. a" }));
  put("by-hand.md", `# By hand\n\n1. Go${hidden}`); put("spoiled.md", `---\nno${hidden}\n---\n1. Go${hidden}`);
  expect(JSON.stringify(lessons.list())).not.toMatch(/[\u{E0000}-\u{E007F}]/u);
  expect(lessons.get("by-hand").steps).toEqual([{ do: "Go", notes: "" }]);
});

test("the line that ends the top of a file is one of its own", () => {
  expect(readFile("---\ntitle: Basics ---\ndescription: Part one ---\n---\n1. Go")).toEqual({ title: "Basics ---", description: "Part one ---", body: "1. Go" });
  expect(readFile("---\n---\n1. Go\n\n---\n\nMore").body).toBe("1. Go\n\n---\n\nMore");
});

test("signs the editor writes as names are read as signs", () => {
  expect(stepsOf("1. Press &lt;Enter&gt; &amp; wait, it&#39;s &amp;lt;").steps[0].do).toBe("Press <Enter> & wait, it's &lt;"); // once
});

test("a body is kept as the server keeps it", () => {
  const lessons = start(), id = lessons.put({ ...one, body: "1. A\r\n\r\n   b\r2. \u0007C\td" });
  expect(lessons.draft(id).body).toBe("1. A\n\n   b\n2. C\td");
});
