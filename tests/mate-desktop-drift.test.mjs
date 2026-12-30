import { expect, test } from "bun:test";

// Which remembered desktop is replaced rather than resumed
// (apps/agents/flue/src/sandboxes/desktop.ts). A paused computer keeps the
// image it was created from, so a workspace older than our template kept
// resuming E2B's stock desktop, which lacks the mate's browser.
// A desktop from another template, or from this one before its last build,
// is replaced; anything that cannot be told keeps the computer.

const { desktopDrift } = await import("../apps/agents/flue/src/sandboxes/desktop.ts");
const { resolveTemplate } = await import("../apps/agents/flue/src/sandboxes/providers/e2b.ts");

const templates = [
  { templateID: "0sqe6voitmeavukx174o", buildID: "build-2", names: ["team-402a/mate-desktop"] },
  { templateID: "as5xs3594spn2l8oafwm", buildID: "build-c", names: ["team-402a/mate-desktop-next"] },
];
const ours = { image: "0sqe6voitmeavukx174o", build: "build-2" };
const stock = "k0wmnzir0zuzye6dndlw";

test("the configured template is found by alias, team/alias, alias:tag or id", () => {
  for (const configured of [
    "mate-desktop",
    "team-402a/mate-desktop",
    "mate-desktop:default",
    "0sqe6voitmeavukx174o",
  ]) {
    expect(resolveTemplate(configured, templates)).toEqual(ours);
  }
  // A prefix of another alias is not that alias.
  expect(resolveTemplate("mate-desktop-next", templates)?.image).toBe("as5xs3594spn2l8oafwm");
  expect(resolveTemplate("mate", templates)).toBeNull();
});

test("a desktop from the same template and build is kept", () => {
  expect(desktopDrift({ image: ours.image, labels: { casuroDesktopBuild: "build-2" } }, ours)).toBeNull();
});

test("a desktop from another template is replaced", () => {
  expect(desktopDrift({ image: stock, labels: {} }, ours)).toBe("image");
  // The sandbox reports an id while the configured value was an alias.
  const expected = resolveTemplate("mate-desktop", templates);
  expect(desktopDrift({ image: stock, labels: {} }, expected)).toBe("image");
  expect(desktopDrift({ image: ours.image, labels: { casuroDesktopBuild: "build-2" } }, expected)).toBeNull();
});

test("a desktop from an earlier build, or unlabelled, is replaced", () => {
  expect(desktopDrift({ image: ours.image, labels: { casuroDesktopBuild: "build-1" } }, ours)).toBe("build");
  expect(desktopDrift({ image: ours.image, labels: {} }, ours)).toBe("build");
});

test("what cannot be told keeps the computer", () => {
  // The template lookup failed, the sandbox lookup failed, or it lacks the id.
  expect(desktopDrift({ image: stock, labels: {} }, undefined)).toBeNull();
  expect(desktopDrift(undefined, ours)).toBeNull();
  expect(desktopDrift({ labels: {} }, ours)).toBeNull();
  // Created while the build could not be looked up.
  expect(desktopDrift({ image: ours.image, labels: { casuroDesktopBuild: "unknown" } }, ours)).toBeNull();
});
