import { expect, test } from "bun:test";
import {
  addReferences,
  pickedDraft,
  refusalFrom,
  refusalOf,
  unkept,
  wearable,
} from "../apps/web/src/components/mates/avatar-draft.ts";
import { AVATAR_REFERENCE_BYTES } from "../apps/web/convex/lib/avatarStyle.ts";

// What the web's Generate window (components/mates/avatar-maker.tsx) decides
// before it draws anything.

const picture = (name, more = {}) => ({ name, type: "image/png", size: 1000, ...more });

test("three pictures go along at most, and only pictures the server takes", () => {
  const two = [picture("a"), picture("b")];
  const full = addReferences(two, [picture("c"), picture("d")]);
  expect(full.files.map((f) => f.name)).toEqual(["a", "b", "c"]);
  expect(full.refused).toBe("3 pictures at most");

  const gif = addReferences([], [picture("a.gif", { type: "image/gif" }), picture("b")]);
  expect(gif.files.map((f) => f.name)).toEqual(["b"]);
  expect(gif.refused).toBe("a.gif is not a PNG, JPEG or WebP picture");

  expect(addReferences([], [picture("big", { size: AVATAR_REFERENCE_BYTES + 1 })]).files).toEqual([]);
  expect(addReferences([], [picture("edge", { size: AVATAR_REFERENCE_BYTES })]).refused).toBeNull();
});

test("the picked draft holds while it is there; otherwise the first that was drawn", () => {
  expect(pickedDraft(["a", "b", null, "d"], null)).toBe(0);
  expect(pickedDraft(["a", "b", null, "d"], 3)).toBe(3);
  expect(pickedDraft([null, "b"], 0)).toBe(1);
  expect(pickedDraft([null, null], null)).toBeNull();
  expect(pickedDraft([], 2)).toBeNull();
});

test("a state not made yet, or failed, is the standing one; nothing is worn before it stands", () => {
  const made = (states) => ({ avatarId: "x", status: "making", drafts: [], states });
  expect(wearable(null)).toBeNull();
  expect(wearable(made({ standing: { status: "making" }, laptop: null, phone: null }))).toBeNull();
  expect(
    wearable(made({ standing: { status: "ready", url: "s" }, laptop: { status: "ready", url: "l" }, phone: { status: "failed", error: "no" } })),
  ).toEqual({ avatarId: "x", standing: "s", laptop: "l", phone: "s" });
});

test("a refusal about credits leads to Billing, any other says why, and an unknown one keeps to the fallback", () => {
  expect(refusalFrom("Out of credits. Credits are managed under Settings > Billing.")).toEqual({ text: "Out of credits", billing: true });
  expect(refusalFrom("The overage spend limit is reached. Credits are managed under Settings > Billing.")).toEqual({
    text: "The overage spend limit is reached",
    billing: true,
  });
  expect(refusalOf(Object.assign(new Error("[CONVEX] Server Error"), { data: "One set at a time." }), "No")).toEqual({
    text: "One set at a time",
    billing: false,
  });
  expect(refusalOf(new Error("[CONVEX M(x)] Server Error at handler"), "No")).toEqual({ text: "No", billing: false });
});

test("everything made in the window but the kept one is dropped", () => {
  expect(unkept(new Set(["a", "b", "c"]), "b")).toEqual(["a", "c"]);
  expect(unkept(new Set(["a"]), null)).toEqual(["a"]);
  expect(unkept(new Set(), "a")).toEqual([]);
});
