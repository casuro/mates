import { expect, test } from "bun:test";
import {
  SETTINGS_PAGES,
  canOpenSettingsPage,
  movedSettingsPath,
  settingsNavigation,
  settingsPageForPath,
} from "../apps/web/src/lib/settings-pages.ts";
import { OWN_SERVER } from "../apps/web/src/lib/edition-settings.ts";

// Settings: one list of pages decides the
// navigation, who may open what, and where old Admin addresses go.

const titles = (viewer) => settingsNavigation(viewer).map((g) => [g.label, g.pages.map((p) => p.title)]);

test("a member sees their own pages and the workspace's, and no Admin group", () => {
  expect(titles({ isAdmin: false })).toEqual([
    ["Workspace", ["Usage", "Models", "Skills", "Agents", ...(OWN_SERVER ? ["iPhone app"] : [])]],
  ]);
});

test("an admin also sees Admin", () => {
  const groups = titles({ isAdmin: true });
  expect(groups.map(([label]) => label)).toEqual(["Workspace", "Admin"]);
  expect(groups[1][1]).toEqual([
    OWN_SERVER ? "Server" : "Organization", "Members", "Sign-in", "Mates", "Org usage", "API keys",
  ]);
});

test("a member cannot open an Admin page", () => {
  const def = (id) => SETTINGS_PAGES.find((p) => p.id === id);
  expect(canOpenSettingsPage(def("organization"), { isAdmin: false })).toBe(false);
  expect(canOpenSettingsPage(def("organization"), { isAdmin: true })).toBe(true);
  expect(canOpenSettingsPage(def("models"), { isAdmin: false })).toBe(true);
  expect(canOpenSettingsPage(def("api-keys"), { isAdmin: false })).toBe(false);
});

test("a path names its page, and nothing else does", () => {
  expect(settingsPageForPath("/settings/usage")?.id).toBe("usage");
  expect(settingsPageForPath("/settings/org-usage")?.id).toBe("org-usage");
  expect(canOpenSettingsPage(settingsPageForPath("/settings/usage"), { isAdmin: false })).toBe(true);
  expect(canOpenSettingsPage(settingsPageForPath("/settings/org-usage"), { isAdmin: false })).toBe(false);
  expect(settingsPageForPath("/settings/nothing")).toBeNull();
});

test("every old address goes to the page it became", () => {
  expect(movedSettingsPath("/admin/general")).toBe("/settings/organization");
  expect(movedSettingsPath("/admin/general", "office")).toBe("/settings/members");
  expect(movedSettingsPath("/admin/general", "branding")).toBe("/settings/organization");
  expect(movedSettingsPath("/admin/general", "skills")).toBe("/settings/skills");
  expect(movedSettingsPath("/admin/general", "unknown")).toBe("/settings/organization");
  expect(movedSettingsPath("/admin/ai-models")).toBe("/settings/models");
  expect(movedSettingsPath("/ai-models")).toBe("/settings/models");
  expect(movedSettingsPath("/settings")).toBe("/settings/usage");
  expect(movedSettingsPath("/admin/usage")).toBe("/settings/org-usage");
  // Branding and Teams and offices went with the job board.
  expect(movedSettingsPath("/settings/branding")).toBe("/settings/organization");
  expect(movedSettingsPath("/settings/teams")).toBe("/settings/organization");
  // Every target is a page that exists.
  for (const from of ["/admin", "/admin/general", "/admin/usage", "/admin/api-keys", "/admin/mates", "/admin/branding", "/settings/branding", "/settings/teams"]) {
    expect(settingsPageForPath(movedSettingsPath(from))).not.toBeNull();
  }
});

test("what has not moved is left alone", () => {
  expect(movedSettingsPath("/")).toBeNull();
  expect(movedSettingsPath("/settings/billing")).toBeNull();
  expect(movedSettingsPath("/studio")).toBeNull();
});
