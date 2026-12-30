import { expect, test } from "bun:test";
import { createFirstStep } from "../apps/desktop/electron/cloud/first-step.cjs";

// The stand-in an edition replaces when it asks something of somebody new (EDITIONS.md).
test("nothing more is asked of somebody new", () => {
  const step = createFirstStep({ api: () => { throw new Error("asked"); }, watch: () => { throw new Error("asked"); }, changed() {} });
  step.begin();
  expect([step.of("Out of credits"), step.say("Out of credits"), step.say(null)]).toEqual([null, "Out of credits", null]);
});
