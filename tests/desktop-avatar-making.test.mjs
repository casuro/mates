import { expect, test } from "bun:test";
import { picturesOf } from "../apps/desktop/src/avatars.ts";

// What the Mac app draws of an avatar while it is still being made.

const making = (states) => ({ avatarId: "a1", status: "making", drafts: [], states: { standing: { status: "making" }, laptop: { status: "making" }, phone: { status: "making" }, ...states } });

test("there is nothing to draw before it stands", () => {
  expect(picturesOf(making({ laptop: { status: "ready", url: "l" } }))).toBeNull();
});

test("a state that is not made yet, or failed, is drawn standing", () => {
  expect(picturesOf(making({ standing: { status: "ready", url: "s" }, phone: { status: "failed", error: "No." } }))).toEqual({ id: "a1", standing: "s", laptop: "s", phone: "s" });
});

test("a state that is made again keeps its picture until then", () => {
  expect(picturesOf(making({ standing: { status: "ready", url: "s" }, laptop: { status: "making", url: "l" }, phone: { status: "ready", url: "p" } }))).toEqual({ id: "a1", standing: "s", laptop: "l", phone: "p" });
});
