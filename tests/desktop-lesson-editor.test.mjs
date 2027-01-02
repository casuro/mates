import { expect, test } from "bun:test";
import { bodyOf, keepsAll, tidy } from "../apps/desktop/src/lessons/markdown";
import { createLessons, lessonFile, SAMPLE } from "../apps/desktop/electron/lessons.cjs";

// What the page of a lesson may open as a document. The browser reads HTML in its own way, so e2e/run.mjs looks at that too.

test("a lesson of which the document view would lose something is known", () => {
  for (const lost of ["| Key | Does |\n|---|---|\n| A | B |", "1. Fill this\n\n   | a | b |\n   |---|---|\n   | 1 | 2 |", "1. ![the button](https://x.y/a.png) is blue", "![](a.png)", "- [ ] tick me", "- [x] ticked", "[a][r]\n\n[r]: https://u.v", "foot[^1]\n\n[^1]: note", "Press <kbd>K</kbd>", "Go <!-- mine -->", "<!-- mine -->"]) expect([lost, keepsAll(`1. Go\n\n${lost}`)]).toEqual([lost, false]);
});
test("and all that it knows, however it is written, opens as one", () => {
  for (const kept of ["", "Plain **b** _i_ *j* `c` ~~s~~ ***bi***", "1. a\n1. b\n\n   note\n3) c", "- a\n  - b\n* c\n+ d", "Title\n===\n\nSub\n---\n\n***", 'see https://x.y/a_b and <https://z.z/q> and [n](https://a.b "t") a@b.cd www.x.de', "a & b &amp; c < d > e \\* f [x] (y)", "```js\n1. x\n\n  <b>\n```\n\n~~~\nq\n~~~", "> q\n> 1. r", "a  \nb\\\nc", "1. a\n\n   ```\n   code\n   ```\n2. b", "2 * 3 * 4 my_file_name", "5. five\n6. six", "Press `<kbd>` or &lt;Enter&gt;", "1. Press ⌘ and 👩‍💻\n\n   ( | )", bodyOf(SAMPLE)]) expect([kept, keepsAll(kept)]).toEqual([kept, true]);
});
test("the text of a file is found below its top", () => {
  const lesson = { title: "Basics ---", description: "x", body: "1. Go\n\n---\n\nMore" };
  expect(bodyOf(lessonFile(lesson)).trim()).toBe(lesson.body);
  expect(createLessons({ dir: "/nowhere" }).read(lessonFile(lesson)).body).toBe(lesson.body);
  expect(bodyOf("1. Go")).toBe("1. Go");
});
test("signs that need no escaping are kept as they were typed", () => {
  expect(tidy("1. Salt &amp; pepper, 1 &lt; 2 &gt; 0\n2. Press &lt;Enter&gt; &amp;copy; `&amp;`\n&gt; no quote\n3. ")).toBe("1. Salt & pepper, 1 < 2 > 0\n2. Press &lt;Enter> &amp;copy; `&amp;`\n&gt; no quote");
  for (const text of ["1. Salt & pepper, 1 < 2 > 0", "1. Press &lt;Enter> now"]) expect([text, keepsAll(text)]).toEqual([text, true]);
});
