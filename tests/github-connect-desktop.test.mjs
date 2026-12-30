import { afterEach, beforeEach, expect, test } from "bun:test";
import { desktopDetour, popupPage } from "../apps/web/src/lib/mates/mcp-oauth-cookie.ts";
import { returnTo } from "../apps/web/src/lib/return-to.ts";

const BASE = "https://mates.test", at = (query) => new URL(`${BASE}/api/mates/plugins/github/connect?organizationId=o1&popup=1&install=1${query}`);
let was;
beforeEach(() => { was = process.env.NEXT_PUBLIC_BASE_APP_URL; process.env.NEXT_PUBLIC_BASE_APP_URL = BASE; });
afterEach(() => { if (was === undefined) delete process.env.NEXT_PUBLIC_BASE_APP_URL; else process.env.NEXT_PUBLIC_BASE_APP_URL = was; });

test("signed out in the browser, a connect from the Mac app goes through the sign-in and comes back to itself", () => {
  const { signIn } = desktopDetour(at("&desktop=1&person=user_1"), null), url = new URL(signIn);
  expect(url.origin + url.pathname).toBe(`${BASE}/sign-in`);
  const back = returnTo(url.searchParams);
  expect(back).toBe("/api/mates/plugins/github/connect?organizationId=o1&popup=1&install=1&desktop=1&person=user_1");
  expect(desktopDetour(new URL(back, BASE), "user_1")).toBeNull();
});

test("a browser signed in as somebody else is refused, and the web's own popup is left as it was", () => {
  expect(desktopDetour(at("&desktop=1&person=user_1"), "user_2").error).toContain("somebody else");
  expect(desktopDetour(at(""), null)).toBeNull();
  expect(desktopDetour(at("&person=user_1"), "user_2")).toBeNull();
});

test("the page a tab ends on says why in words, never a code, and nothing in it is markup", () => {
  expect(popupPage({ ok: true })).toContain("Connected. You can close this window.");
  expect(popupPage({ ok: false, error: "access_denied" })).toContain("GitHub did not connect. You can close");
  const page = popupPage({ ok: false, error: "No <b>such</b> app" });
  expect(page).toContain("GitHub did not connect. No &#60;b&#62;such&#60;/b&#62; app. You can close");
  expect(page).not.toContain("<b>");
});

test("a sign-in goes back only to a page of this site", () => {
  const of = (to) => returnTo(new URLSearchParams({ return_to: to }));
  expect(of("/apps?x=1")).toBe("/apps?x=1");
  for (const to of ["//evil.test", "/\\evil.test", "https://evil.test", "apps", ""]) expect(of(to)).toBeNull();
  expect(returnTo(null)).toBeNull();
});
