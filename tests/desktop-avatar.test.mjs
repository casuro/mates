import { expect, test } from "bun:test";
import { drawn } from "../apps/desktop/src/faces.ts";

// Which picture stands for a mate: its own avatar, and its character when that cannot be loaded.

const avatar = { id: "a1", standing: "own-standing", laptop: "own-laptop", phone: "own-phone" };

test("a mate without an avatar is drawn as its character, in every state", () => {
  for (const none of [undefined, null]) {
    expect(drawn({ face: "koala", avatar: none }, "standing")).toBe("./faces/koala.png");
    expect(drawn({ face: "koala:blue", avatar: none }, "laptop")).toBe("./faces/koala-laptop.webp");
    expect(drawn({ face: "koala", avatar: none }, "phone")).toBe("./faces/koala-phone.webp");
  }
});

test("its own avatar is drawn in the state that is asked for", () => {
  for (const at of ["standing", "laptop", "phone"]) expect(drawn({ face: "koala", avatar }, at)).toBe(`own-${at}`);
});

test("a state that cannot be loaded shows it standing, then its character in that state", () => {
  expect(drawn({ face: "koala", avatar }, "phone", ["own-phone"])).toBe("own-standing");
  expect(drawn({ face: "koala", avatar }, "phone", ["own-phone", "own-standing"])).toBe("./faces/koala-phone.webp");
  expect(drawn({ face: "koala", avatar }, "standing", ["own-standing"])).toBe("./faces/koala.png");
});

test("a picture made anew is drawn, though the one before could not be", () => {
  expect(drawn({ face: "koala", avatar: { ...avatar, phone: "own-phone-2" } }, "phone", ["own-phone", "own-standing"])).toBe("own-phone-2");
});

test("an empty address counts as none", () => {
  expect(drawn({ face: "koala", avatar: { ...avatar, laptop: "" } }, "laptop")).toBe("own-standing");
});
