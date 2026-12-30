import { expect, test } from "bun:test";
import { onboardingAction } from "../apps/web/src/lib/account-onboarding.ts";

const input = {
  pathname: "/",
  emailReason: "ok",
  selectedAccountValid: false,
  hasAccount: false,
  switchedOff: false,
  invited: false,
};

test("a newcomer with no organization is given one, whatever their mail provider", () => {
  expect(onboardingAction(input)).toBe("create");
  expect(onboardingAction({ ...input, emailReason: "free" })).toBe("create");
});

test("existing accounts keep their current access", () => {
  expect(onboardingAction({ ...input, selectedAccountValid: true })).toBe("continue");
  expect(onboardingAction({ ...input, hasAccount: true })).toBe("continue");
});

test("somebody whose every seat is switched off is told so, not shown an empty page or given an organization", () => {
  expect(onboardingAction({ ...input, switchedOff: true })).toBe("off");
  // An invitation elsewhere is still theirs to take, and its own page is left alone.
  expect(onboardingAction({ ...input, switchedOff: true, invited: true })).toBe("invited");
  expect(onboardingAction({ ...input, switchedOff: true, pathname: "/auth/organization" })).toBe("continue");
});

test("onboarding leaves the organization and invitation routes alone", () => {
  for (const pathname of ["/auth/organization", "/auth/invitation/token"]) {
    expect(onboardingAction({ ...input, pathname })).toBe("continue");
  }
});

test("invalid and disposable addresses are never given an organization", () => {
  expect(onboardingAction({ ...input, emailReason: "invalid" })).toBe("refuse");
  expect(onboardingAction({ ...input, emailReason: "disposable" })).toBe("refuse");
});

test("somebody invited is asked before anything is made for them, whatever their address", () => {
  expect(onboardingAction({ ...input, invited: true })).toBe("invited");
  expect(onboardingAction({ ...input, invited: true, emailReason: "disposable" })).toBe("invited");
  // Who belongs somewhere already goes on there, and the invitation's own page is left alone.
  expect(onboardingAction({ ...input, invited: true, hasAccount: true })).toBe("continue");
  expect(onboardingAction({ ...input, invited: true, pathname: "/auth/invitation/token" })).toBe("continue");
});
