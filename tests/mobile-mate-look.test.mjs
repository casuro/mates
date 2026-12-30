import { expect, test } from "bun:test";
import { MASCOT_CHARACTERS } from "../apps/web/convex/lib/agentLooks.ts";
import { animalFor, MATE_CHARACTERS, mateCharacter } from "../apps/mobile/src/lib/mate-look.ts";

// Every mate on the phone is one of the server's four animals. One saved
// with an old round shape, or none, is always the same animal, the one the
// web and the Mac app show for it.

test("the phone knows the server's animals, in the server's order", () => {
  expect(MATE_CHARACTERS).toEqual(MASCOT_CHARACTERS);
});

test("a mate that was given an animal is that animal", () => {
  for (const { id } of MATE_CHARACTERS) expect(mateCharacter("any id", id)).toBe(id);
});

test("an old shape, a drawn one, an unknown one or none shows the animal the id picks", () => {
  // The sum of the id's character codes, counted through the animals.
  expect(["d", "e", "f", "g", "ab", "k57abc"].map(animalFor)).toEqual(["penguin", "koala", "elephant", "red-panda", "red-panda", "koala"]);
  for (const shape of ["cercle", "galet", "goutte", "custom:1.00", "dragon", "", null, undefined]) expect(mateCharacter("ab", shape)).toBe("red-panda");
});

test("a mate in a channel is the same animal as in the list", () => {
  expect(mateCharacter("casuro:org1:agent:ab")).toBe(mateCharacter("ab"));
});
