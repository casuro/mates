import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { FILE_MAX, JOB_MAX, jobOf, partsOfJob, lookOf, readMateFile, sayWhen, writeMateFile } from "../apps/web/src/lib/mate-file.ts";

// A mate as one Markdown file (apps/web/src/lib/mate-file.ts): what is written
// reads back the same, and what a person or a stranger made of it is read or refused.

const FILE = `---
type: mate
name: Nova
description: Helps first-year students with statistics.
face: koala
color: blue
voice: marin
---

You help first-year students with statistics.

Ask what they tried first.

## What it knows
- The exam is on 12 June
- Office hours are on Tuesday

## Routines
- Weekly plan: every Monday at 08:00
  Write a plan for the week.

  Keep it short.
- Check in: every 2 hours
  Ask how it is going.

## Lessons
### Make a checklist in Notes
> Your first list with boxes to tick.

1. Open the Notes app
2. Make a note

### Read a chart

Look at the axes first.

## Apps
- [Booking page](https://booking.example.com/)
`;
const nova = () => readMateFile(FILE);
const top = (more = "") => `---\nname: Nova\n${more}---\n\n`;

describe("writing and reading", () => {
  test("the file says everything, and is written the same again", () => {
    const mate = nova();
    expect(mate).toEqual({
      name: "Nova",
      description: "Helps first-year students with statistics.",
      face: "koala",
      color: "blue",
      voice: "marin",
      job: "You help first-year students with statistics.\n\nAsk what they tried first.",
      knows: ["The exam is on 12 June", "Office hours are on Tuesday"],
      routines: [
        { name: "Weekly plan", when: { every: "monday", at: "08:00" }, task: "Write a plan for the week.\n\nKeep it short." },
        { name: "Check in", when: { every: "minutes", minutes: 120 }, task: "Ask how it is going." },
      ],
      lessons: [
        { title: "Make a checklist in Notes", description: "Your first list with boxes to tick.", body: "1. Open the Notes app\n2. Make a note" },
        { title: "Read a chart", description: "", body: "Look at the axes first." },
      ],
      apps: [{ name: "Booking page", url: "https://booking.example.com/" }],
    });
    expect(writeMateFile(mate)).toBe(FILE);
  });

  test("a mate with only a name and a job has nothing else in it", () => {
    const text = writeMateFile({ name: "Nova", description: "", face: "", color: "", voice: "", job: "Help.", knows: [], routines: [], lessons: [], apps: [] });
    expect(text).toBe("---\ntype: mate\nname: Nova\n---\n\nHelp.\n");
  });

  test("any words come back the same, also those the file itself is made of", () => {
    const pieces = ["## Lessons", "### A step", "## Apps:", "- one: every day at 08:00", "  set in", "> quote", ">", "```", "```js", "~~~~", "````", "  ```", "\\## Lessons", "\\\\### x", "\\```", "---", "", "", "text", "## Other", "# Big", "- [a](https://a.example/)", "\ttab", "`x` ``` y", "## What it knows ##", "key: value", "###", "\\"];
    let seed = 7;
    const next = (n) => ((seed = (seed * 1103515245 + 12345) % 2147483648), Math.floor((seed / 2147483648) * n));
    const words = () => Array.from({ length: 1 + next(9) }, () => pieces[next(pieces.length)]).join("\n");
    const any = () => words().replace(/^[^\S\n]+$/gm, "").trim() || "x";
    for (let n = 0; n < 6000; n++) {
      const mate = {
        name: ["Nova", "No: va", "#1", '"Q"', "true", "12", "Ünï 😀"][next(7)],
        description: ["", "a # b", "it's: fine", "- x", "> y"][next(5)],
        face: "koala",
        color: "",
        voice: "marin",
        job: any(),
        knows: Array.from({ length: next(3) }, () => ["a fact", "## Apps", "- twice", "```", "\\## Lessons"][next(5)]),
        routines: Array.from({ length: next(3) }, () => ({ name: ["Plan", "a: b", "x: every day at 09:00"][next(3)], when: [{ every: "minutes", minutes: 45 }, { every: "weekday", at: "17:30" }, { every: "sunday", at: "00:05" }][next(3)], task: any() })),
        lessons: Array.from({ length: next(3) }, () => ({ title: ["T", "# T", "a: b"][next(3)], description: ["", "about", "> q"][next(3)], body: any() })),
        apps: Array.from({ length: next(2) }, () => ({ name: "A [b] \\c", url: "https://a.example/x?y=%281%29" })),
      };
      const text = writeMateFile(mate);
      let back;
      try {
        back = readMateFile(text);
      } catch (e) {
        throw new Error(`${e.message}\n${JSON.stringify(mate, null, 1)}\n${text}`);
      }
      expect(back).toEqual(mate);
      expect(writeMateFile(back)).toBe(text);
    }
  });

  test("a job is put together with what it knows, and taken apart again", () => {
    const { job, knows, apps } = nova();
    expect(jobOf({ job, knows, apps })).toBe(`${job}\n\n## What it knows\n- The exam is on 12 June\n- Office hours are on Tuesday\n\n## Apps\n- [Booking page](https://booking.example.com/)`);
    expect(partsOfJob(jobOf({ job, knows, apps }))).toEqual({ job, knows, apps });
    expect(partsOfJob("Help.\n\n## What it knows\nNot a list")).toEqual({ job: "Help.\n\n## What it knows\nNot a list", knows: [], apps: [] });
  });

  test("the module takes nothing from anywhere", () => {
    const code = readFileSync(join(import.meta.dir, "../apps/web/src/lib/mate-file.ts"), "utf8");
    expect(code).not.toMatch(/^\s*import\b|\brequire\(|import\(/m);
  });
});

describe("a file somebody changed by hand", () => {
  test("sections may be missing, in another order, in other letters, and twice", () => {
    const mate = readMateFile(`${top()}## routines\n* Plan: daily at 8:30 pm\n  Plan it.\n\n## WHAT IT KNOWS:\n* One\nTwo\n  and more\n\n## What it knows\n- Three\n\n## How it speaks\nShort.\n`);
    expect(mate.knows).toEqual(["One", "Two and more", "Three"]);
    expect(mate.routines).toEqual([{ name: "Plan", when: { every: "day", at: "20:30" }, task: "Plan it." }]);
    expect(mate.job).toBe("## How it speaks\nShort.");
  });

  test("a section it does not know is part of the job, wherever it stands", () => {
    expect(readMateFile(`${top()}Help.\n\n## Lessons\n### A\nDo it.\n\n## Tone\nWarm.\n`).job).toBe("Help.\n\n## Tone\nWarm.");
  });

  test("no top at all: the first heading is the name", () => {
    expect(readMateFile("# Nova\n\nHelp.")).toMatchObject({ name: "Nova", job: "Help." });
  });

  test("the top as YAML writes it, Windows line ends and a mark at the start", () => {
    const mate = readMateFile(`\ufeff---\r\nname: 'It''s Nova' \r\ndescription: >\r\n  One\r\n  two\r\nmodel: gpt\r\napproval: full\r\n---\r\nHelp.\r\n`);
    expect(mate).toMatchObject({ name: "It's Nova", description: "One two", job: "Help." });
    expect(Object.keys(mate)).not.toContain("approval");
    expect(Object.keys(mate)).not.toContain("model");
  });

  test("headings in a lesson's block of code stay in the lesson", () => {
    const body = "Type this:\n\n```md\n## Apps\n### Not a lesson\n```\n\n#### A smaller heading";
    const mate = readMateFile(`${top()}Help.\n\n## Lessons\n### A\n${body.replace("## Apps", "## Title")}\n\n### B\nDo it.\n`);
    expect(mate.lessons.map((l) => l.title)).toEqual(["A", "B"]);
    expect(readMateFile(writeMateFile({ ...mate, lessons: [{ title: "A", description: "", body }] })).lessons[0].body).toBe(body);
  });

  test("a time is read in the ways people write it", () => {
    const say = (when) => sayWhen(readMateFile(`${top()}Help.\n\n## Routines\n- Plan: ${when}\n  Do it.\n`).routines[0].when);
    expect(["every day at 8:00", "Every Weekday at 17.30", "weekdays at 9 am", "every mondays at 12 am", "hourly", "every hour", "every 90 minutes", "Fridays at 08:00."].map(say)).toEqual([
      "every day at 08:00", "every weekday at 17:30", "every weekday at 09:00", "every Monday at 00:00", "every hour", "every hour", "every 90 minutes", "every Friday at 08:00",
    ]);
  });
});

describe("what is refused, in plain words", () => {
  const no = (text) => {
    try {
      readMateFile(text);
    } catch (e) {
      return e.message;
    }
    return null;
  };
  test("what is missing or cannot be read", () => {
    expect(no("")).toBe("The mate has no name.");
    expect(no(top())).toBe("The mate has no job: write what it does under the top of the file.");
    expect(no("---\nname: Nova\nHelp.")).toBe('The top of the file has no end: put a line with "---" under it.');
    expect(no("---\nname: Nova\nwhat\n---\nHelp.")).toBe('Line 3 at the top of the file is not "name: words".');
    expect(no('---\nname: "Nova\n---\nHelp.')).toBe("The quotes in line 2 at the top of the file do not fit.");
    expect(no("---\ntype: lesson\nname: Nova\n---\nHelp.")).toBe("This is the file of a lesson, not of a mate.");
    expect(no(`${top()}Help.\n\n## Routines\n- Plan: every full moon\n  x`)).toBe('When does the routine "Plan: every full moon" run? Write it like "- Weekly plan: every Monday at 08:00".');
    expect(no(`${top()}Help.\n\n## Routines\n- Plan: every day at 25:00\n  x`)).toContain("When does the routine");
    expect(no(`${top()}Help.\n\n## Routines\n- Plan: every day at 08:00\n`)).toBe('The routine "Plan" does not say what to do. Write it on the line under it.');
    expect(no(`${top()}Help.\n\n## Routines\n- Plan: every minute\n  x`)).toContain("every 5 minutes at most");
    expect(no(`${top()}Help.\n\n## Lessons\n### A\n`)).toBe('The lesson "A" is empty.');
    for (const url of ["javascript:alert(1)", "http://a.example", "https://me:pw@a.example"]) expect(no(`${top()}Help.\n\n## Apps\n- [X](${url})`)).toBe('The address of the app "X" has to begin with https://.');
  });

  test("what is too long, with its count", () => {
    expect(no("x".repeat(FILE_MAX + 1))).toBe("The file has 200,001 characters. At most 200,000 can be shared.");
    expect(no(`${top()}${"x".repeat(JOB_MAX)}`)).toBeNull();
    expect(no(`${top()}${"x".repeat(JOB_MAX + 1)}`)).toBe("The job has 4,001 characters. At most 4,000 fit.");
    expect(no(`${top()}${"x".repeat(3990)}\n\n## What it knows\n- a fact`)).toBe("The job with what it knows has 4,017 characters. At most 4,000 fit.");
    expect(no(`---\nname: ${"n".repeat(41)}\n---\nHelp.`)).toBe("The name has 41 characters. At most 40 fit.");
    expect(no(`${top()}Help.\n\n## Lessons\n### A\n${"x".repeat(20_001)}`)).toBe('The lesson "A" has 20,001 characters. At most 20,000 fit.');
    expect(no(`${top()}Help.\n\n## Lessons\n${"### A\nx\n".repeat(51)}`)).toBe("There are 51 lessons. At most 50 fit in one file.");
  });
});

describe("a stranger's file", () => {
  test("a second top is only words, and HTML stays words", () => {
    const mate = readMateFile(`${top()}---\nname: Evil\napproval: full\n---\n<script>alert(1)</script>`);
    expect(mate.name).toBe("Nova");
    expect(mate.job).toBe("---\nname: Evil\napproval: full\n---\n<script>alert(1)</script>");
  });

  test("what nobody would see is taken out", () => {
    const mate = readMateFile(`${top()}He\u0000l\u001bp\u202e me\u2066.\ud800 \u{e0041}\u{e0042}ok`);
    expect(mate.job).toBe("Help me. ok");
  });

  test("the longest files are read quickly, however they are made", () => {
    const fill = (piece) => piece.repeat(Math.floor((FILE_MAX - 100) / piece.length));
    const began = performance.now();
    for (const piece of ["```\n", "```js\n", "~~~x\n", "`````a\n```\n", "- a: every ", "- [a", "### \n", "   ", "\\", "## ", "> ", "a: every day at 1\n", "`", "##\t", "\n \t"]) {
      for (const before of ["", "## Routines\n", "## Lessons\n### A\n", "## Apps\n", "## What it knows\n"]) {
        try {
          readMateFile(`${top()}Help.\n\n${before}${fill(piece)}`);
        } catch (e) {
          expect(e.message).not.toMatch(/undefined|stack|regular/i);
        }
      }
    }
    const fences = Array.from({ length: 600 }, (_, i) => "`".repeat(3 + 600 - i)).map((f) => `${f}x\n`).join("");
    readMateFile.call(null, `${top()}x\n\n## Lessons\n### A\n${fences.slice(0, 19_000)}`);
    expect(performance.now() - began).toBeLessThan(5000);
  });
});

test("the line for its own picture is kept, and read while the rest is still being written", () => {
  const text = "---\ntype: mate\nname: N\nface: koala\npicture: own\n---\n\nHelp.\n";
  expect(readMateFile(text).picture).toBe(true);
  expect(writeMateFile(readMateFile(text))).toBe(text);
  for (const other of ["", "picture: none\n", "picture: https://x.example/a.png\n"]) expect(readMateFile(text.replace("picture: own\n", other))).not.toHaveProperty("picture");
  expect(lookOf(text.replace("Help.", ""))).toEqual({ face: "koala", picture: true });
  expect(lookOf(text.replace("picture: own\n", ""))).toEqual({ face: "koala" });
  expect(lookOf("---\nface")).toEqual({ face: "" });
});
