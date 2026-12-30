import { expect, test } from "bun:test";
import { buildTourSteps } from "../apps/web/src/components/tour/steps.tsx";
import { TourCard } from "../apps/web/src/components/tour/tour-card.tsx";

const first = (onHome) => buildTourSteps({ isAdmin: true, appsEnabled: true, executiveAssistantPath: "/mates/m", onHome })[0].steps[0];

test("on Home the tour's first button goes nowhere: the library would wait for a page that is already there", () => {
  expect(first(true).nextRoute).toBeUndefined();
});

test("from any other page it opens Home first", () => {
  expect(first(false).nextRoute).toBe("/");
});

test("a card asked for with no step, after a skip, draws nothing", () => {
  expect(TourCard({ step: undefined, currentStep: 1, totalSteps: 0 })).toBeNull();
});
