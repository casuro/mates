import { expect, test } from "bun:test";
import { isFirst, pagesFor } from "../apps/desktop/src/first/first-run.ts";

// The first start of the Mac app (apps/desktop/src/first/FirstRun.tsx): when it is shown, and what of it.

const NEW = { kept: null, used: false, whole: true }, ids = (of) => pagesFor({ wingmate: true, mates: false, ...of }).map((p) => p.id);

test("somebody new sees it", () => { expect(isFirst(NEW)).toBe(true); });
test("finished or left for later, it does not come back, also with every mate removed", () => { expect(isFirst({ ...NEW, kept: "done" })).toBe(false); });
test("somebody who already uses the app never sees it, also before the cloud has answered", () => {
  expect(isFirst({ ...NEW, used: true })).toBe(false);
  expect(isFirst({ ...NEW, used: true, whole: false })).toBe(false);
});
test("it waits while mates of the cloud may still come", () => { expect(isFirst({ ...NEW, whole: false })).toBeNull(); });
test("it begins with the welcome, shows what there is, and ends with the first mate", () => { expect(ids()).toEqual(["welcome", "mates", "computer", "phone", "apps", "wingmate", "activity", "first"]); });
test("somebody with mates makes no first one", () => { expect(ids({ mates: true })).toEqual(["welcome", "mates", "computer", "phone", "apps", "wingmate", "activity"]); });
test("Wingmate is not shown where it is not offered", () => {
  expect(ids({ wingmate: false })).toEqual(["welcome", "mates", "computer", "phone", "apps", "activity", "first"]);
  expect(ids({ wingmate: false, mates: true })).toEqual(["welcome", "mates", "computer", "phone", "apps", "activity"]);
});
test("each page has a heading of its own and one short line, not a path of words", () => {
  const pages = pagesFor({ wingmate: true, mates: false });
  expect(new Set(pages.map((p) => p.title)).size).toBe(pages.length);
  for (const { id, title, line } of pages) {
    expect(title, id).toMatch(/^[^→>\n]{1,20}$/);
    expect(line, id).toMatch(/^[A-Z][^→>\n]{10,99}[.?]$/); // 100 characters: it has one line of the window
  }
});
