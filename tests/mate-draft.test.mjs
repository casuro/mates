import { expect, test } from "bun:test";
import { readMateFile, writeMateFile } from "../apps/web/src/lib/mate-file.ts";
import { draftOf, emptyEntry, finished, finishedOrNull, PARTS, summaryOf, switched, withEntries } from "../apps/web/src/lib/mate-draft.ts";

// The card a mate is shared from: what it shows of the file, and the file it makes.

const TEXT = `---
type: mate
name: Nova
description: Helps with statistics.
face: koala
voice: marin
picture: own
---

Helps first-year students.

## What it knows
- The exam is on 12 June
- The course uses R

## Routines
- Weekly plan: every Monday at 08:00
  Make a plan.

## Lessons
### Read a chart
> What the axes say.

1. Look at the axes

## Apps
- [Questions](https://practice.example.com/)
`;
const now = draftOf(TEXT);

test("a file comes back as it was, without the colour an older one has", () => {
  expect(finished(now)).toBe(TEXT);
  expect(finished(draftOf(TEXT.replace("voice:", "color: violet\nvoice:")))).toBe(TEXT);
  expect(PARTS.map((part) => summaryOf(now, part))).toEqual(["The exam is on 12 June, The course uses R", "Weekly plan", "Read a chart", "Questions"]);
});

test("a part is left out and comes back with what is in it", () => {
  const without = switched(now, "routines");
  expect(summaryOf(without, "routines")).toBe("Not shared");
  expect(finished(without)).toBe(writeMateFile({ ...readMateFile(TEXT), routines: [] }));
  expect(finished(switched(without, "routines"))).toBe(TEXT);
});

test("what the mate has and its copy leaves out waits there, switched off", () => {
  const copy = finished(switched(switched(now, "knows"), "apps")), draft = draftOf(copy, TEXT);
  expect(draft.off).toEqual(["knows", "apps"]);
  expect(finished(draft)).toBe(copy);
  expect(finished(switched(switched(draft, "knows"), "apps"))).toBe(TEXT);
});

test("entries are changed, added and taken out, and an empty one is none", () => {
  const more = withEntries(now, "routines", [{ name: "Check in", when: "weekdays at 6:30 pm", task: "Ask how it goes." }, emptyEntry("routines")]);
  expect(readMateFile(finished(more)).routines).toEqual([{ name: "Check in", when: { every: "weekday", at: "18:30" }, task: "Ask how it goes." }]);
  expect(finished(withEntries(now, "knows", [...now.parts.knows, { text: " " }]))).toBe(TEXT);
  expect(summaryOf(withEntries(now, "knows", []), "knows")).toBe("None");
});

test("what cannot be shared is said in words, and a file that is too long can still be opened", () => {
  for (const [draft, why] of [
    [{ ...now, name: " " }, "no name"],
    [{ ...now, job: "" }, "under Job"],
    [withEntries(now, "routines", [{ name: "Plan", when: "sometimes", task: "x" }]), 'When does "Plan" run?'],
    [withEntries(now, "routines", [{ name: "", when: "every day at 9:00", task: "x" }]), "A routine has no name."],
    [withEntries(now, "lessons", [{ title: "", description: "", body: "1. x" }]), "A lesson has no title."],
    [withEntries(now, "apps", [{ name: "Shop", url: "http://shop.example.com" }]), 'The address of "Shop"'],
    [withEntries(now, "apps", [{ name: "", url: "https://shop.example.com" }]), "An app has no name."],
  ]) {
    expect(() => finished(draft)).toThrow(why);
    expect(finishedOrNull(draft)).toBeNull();
  }
  const long = draftOf(TEXT.replace("Helps first-year students.", "x".repeat(5000)));
  expect(() => finished(long)).toThrow("At most 4,000 fit.");
  expect(finished({ ...long, job: "Helps first-year students." })).toBe(TEXT);
});
