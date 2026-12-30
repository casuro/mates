import { expect, test } from "bun:test";
import { validateAgentLook } from "../apps/web/convex/lib/agentLooks.ts";

// A look is stored by id and checked on the way in, so a hand-made request
// cannot put an arbitrary string where the app expects a known one. What
// looks could be before there were only animals is still taken.

test("a look names only colours, materials and shapes the mascot knows", () => {
  expect(() => validateAgentLook({ color: "rose", texture: "fur", shape: "nuage" })).not.toThrow();
  expect(() => validateAgentLook({})).not.toThrow();
  expect(() => validateAgentLook({ color: "chartreuse" })).toThrow("Unknown colour: chartreuse");
  expect(() => validateAgentLook({ texture: "velvet" }, "the builder")).toThrow(
    "Unknown material for the builder: velvet",
  );
  expect(() => validateAgentLook({ shape: "star" })).toThrow("Unknown shape: star");
});
