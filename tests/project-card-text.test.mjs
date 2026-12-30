import { expect, test } from "bun:test";
import { ConvexError } from "../apps/web/node_modules/convex/dist/esm/values/index.js";
import { textToSave } from "../apps/web/src/components/projects/card-sheet.tsx";
import { said } from "../apps/web/src/components/projects/said.ts";

// What leaving a card's title or notes sends, and
// what a refused change says.

test("leaving a field sends only what was changed", () => {
  expect(textToSave(undefined, "Old", true)).toBeNull();
  expect(textToSave(" Old ", "Old", true)).toBeNull();
  expect(textToSave(" New ", "Old", true)).toBe("New");
});

test("a title is never emptied, and notes may be", () => {
  expect(textToSave("  ", "Old", true)).toBeNull();
  expect(textToSave("  ", "Old", false)).toBe("");
});

test("a refusal says the server's sentence", () => {
  expect(said(new ConvexError("This project is archived."), "x")).toBe("This project is archived.");
  // Anything else is a fault, not a sentence for a person.
  expect(said(new Error("[CONVEX M(a:b)] Server Error"), "Could not save")).toBe("Could not save");
});
