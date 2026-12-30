import { expect, test } from "bun:test";
import { creditsOf, USD_PER_CREDIT } from "../apps/agents/flue/src/credits.ts";
import { MICROS_PER_CREDIT } from "../apps/web/convex/billing/creditUnit.ts";

test("a credit is the same amount on the agent server as in the web app", () => {
  expect(Math.round(USD_PER_CREDIT * 1_000_000)).toBe(MICROS_PER_CREDIT);
  expect(creditsOf(USD_PER_CREDIT * 7)).toBe("7");
  expect(creditsOf(USD_PER_CREDIT / 2)).toBe("<1");
});
