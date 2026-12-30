import { expect, test } from "bun:test";
import { selectedAccountId, BILLING_PATH, accountOptionalPath } from "../apps/web/src/lib/account-selection.ts";

test("account selection uses only the server-validated cookie account", () => {
  expect(selectedAccountId({ _id: "organization_456" })).toBe("organization_456");
  expect(selectedAccountId(null)).toBeNull();
  expect(BILLING_PATH).toBe("/settings/billing");
});

test("an app's sign-in page needs no selected account", () => {
  expect(accountOptionalPath("/apps/open/notes")).toBe(true);
  expect(accountOptionalPath("/auth/organization")).toBe(true);
  expect(accountOptionalPath("/apps")).toBe(false);
});
