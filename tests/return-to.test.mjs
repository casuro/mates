import { expect, test } from "bun:test";
import { returnTo } from "../apps/web/src/lib/return-to.ts";

const to = (path) => returnTo(new URLSearchParams(path === undefined ? {} : { return_to: path }));

test("a sign-in goes back to a page of this site", () => {
  for (const path of ["/", "/apps/one?tab=code&x=%2F%2Fa.com#top", "/a//b"]) expect(to(path)).toBe(path);
  expect(to("/a/../b")).toBe("/b");
});

test("and never to another site, however it is written", () => {
  expect(returnTo(null)).toBeNull();
  const bad = [undefined, "", "apps", "https://evil.com", "//evil.com", "/\\evil.com", "\\\\evil.com", "/\t/evil.com", "/\n/evil.com", "/\r\\evil.com", "\t//evil.com", " //evil.com", "/.//evil.com", "/a/..//evil.com", "/\t.//evil.com", "javascript:alert(1)", "//"];
  for (const path of bad) expect(to(path)).toBeNull();
});
