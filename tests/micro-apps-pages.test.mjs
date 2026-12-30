import { expect, test } from "bun:test";
import {
  appAddress,
  canPublish,
  dataModelChanges,
  errorMessage,
  handoffRedirect,
  normalizeSecretName,
  parseSpace,
  previewAddress,
  safeReturnUrl,
  secretNameProblem,
  shortSha,
  suggestAppName,
} from "../apps/web/src/components/apps/logic.ts";

// The Apps pages' own rules (apps/web/src/components/apps/logic.ts). The
// handoff page must never send a visitor, or a one-time code, to a host
// other than the app's own:
// a live sign-in returns only to the app's
// host, a preview sign-in only to its preview host.

const DOMAIN = "mates-apps.example";

test("an app's address is https on its own subdomain, or nothing without a domain", () => {
  expect(appAddress("lunch", DOMAIN)).toBe("https://lunch.mates-apps.example");
  expect(appAddress("lunch", "")).toBeNull();
});

test("return is kept only when it is https on exactly the app's host", () => {
  expect(safeReturnUrl("https://lunch.mates-apps.example/orders?x=1", "lunch", DOMAIN)).toBe(
    "https://lunch.mates-apps.example/orders?x=1",
  );
  expect(safeReturnUrl("https://LUNCH.mates-apps.example/", "lunch", DOMAIN)).toBe("https://lunch.mates-apps.example/");
  for (const bad of [
    "http://lunch.mates-apps.example/",
    "https://other.mates-apps.example/",
    "https://lunch.mates-apps.example.evil.com/",
    "https://evil.com/?https://lunch.mates-apps.example/",
    "https://user:pw@lunch.mates-apps.example/",
    "https://lunch.mates-apps.example:8443/",
    "https://x.lunch.mates-apps.example/",
    "javascript:alert(1)",
    "/orders",
    "",
    null,
  ]) {
    expect(safeReturnUrl(bad, "lunch", DOMAIN)).toBeNull();
  }
});

test("the handoff adds return to the callback and falls back to the app's root", () => {
  const callback = "https://lunch.mates-apps.example/_casuro/callback?code=abc";
  expect(handoffRedirect(callback, "https://lunch.mates-apps.example/orders", "lunch", DOMAIN)).toBe(
    `${callback}&return=${encodeURIComponent("https://lunch.mates-apps.example/orders")}`,
  );
  expect(handoffRedirect(callback, "https://evil.com/", "lunch", DOMAIN)).toBe(
    `${callback}&return=${encodeURIComponent("https://lunch.mates-apps.example/")}`,
  );
  expect(handoffRedirect(callback, null, "lunch", DOMAIN)).toBe(
    `${callback}&return=${encodeURIComponent("https://lunch.mates-apps.example/")}`,
  );
});

test("a callback on any other host is refused, so the code never leaves the app", () => {
  expect(handoffRedirect("https://evil.com/_casuro/callback?code=abc", null, "lunch", DOMAIN)).toBeNull();
  expect(handoffRedirect("http://lunch.mates-apps.example/_casuro/callback?code=abc", null, "lunch", DOMAIN)).toBeNull();
  expect(handoffRedirect("not a url", null, "lunch", DOMAIN)).toBeNull();
});

test("the preview is framed through the gateway on its own host", () => {
  expect(previewAddress("lunch", DOMAIN)).toBe("https://lunch--preview.mates-apps.example/");
  expect(previewAddress("lunch", "")).toBeNull();
});

test("the space comes from the gateway's link; a missing one is live, an unknown one is refused", () => {
  expect(parseSpace("live")).toBe("live");
  expect(parseSpace("preview")).toBe("preview");
  expect(parseSpace(null)).toBe("live");
  expect(parseSpace("")).toBe("live");
  for (const bad of ["Preview", "staging", "live "]) expect(parseSpace(bad)).toBeNull();
});

test("a preview sign-in returns only to the preview host, a live one only to the live host", () => {
  const preview = "https://lunch--preview.mates-apps.example/orders";
  const live = "https://lunch.mates-apps.example/orders";
  expect(safeReturnUrl(preview, "lunch", DOMAIN, "preview")).toBe(preview);
  expect(safeReturnUrl(live, "lunch", DOMAIN, "preview")).toBeNull();
  expect(safeReturnUrl(preview, "lunch", DOMAIN, "live")).toBeNull();
  expect(safeReturnUrl(preview, "lunch", DOMAIN)).toBeNull();
  expect(safeReturnUrl(live, "lunch", DOMAIN, "live")).toBe(live);
  for (const bad of [
    "https://lunch--preview.mates-apps.example.evil.com/",
    "https://x.lunch--preview.mates-apps.example/",
    "https://other--preview.mates-apps.example/",
    "http://lunch--preview.mates-apps.example/",
    "https://lunch--preview.mates-apps.example:444/",
  ]) {
    expect(safeReturnUrl(bad, "lunch", DOMAIN, "preview")).toBeNull();
  }
});

test("a preview handoff's callback must be on the preview host and falls back to its root", () => {
  const callback = "https://lunch--preview.mates-apps.example/_casuro/callback?code=abc";
  expect(handoffRedirect(callback, "https://lunch--preview.mates-apps.example/a", "lunch", DOMAIN, "preview")).toBe(
    `${callback}&return=${encodeURIComponent("https://lunch--preview.mates-apps.example/a")}`,
  );
  expect(handoffRedirect(callback, "https://lunch.mates-apps.example/a", "lunch", DOMAIN, "preview")).toBe(
    `${callback}&return=${encodeURIComponent("https://lunch--preview.mates-apps.example/")}`,
  );
  // a code for one space never goes to the other's host
  expect(handoffRedirect(callback, null, "lunch", DOMAIN, "live")).toBeNull();
  expect(handoffRedirect("https://lunch.mates-apps.example/_casuro/callback?code=abc", null, "lunch", DOMAIN, "preview")).toBeNull();
  expect(handoffRedirect(callback, null, "lunch", "", "preview")).toBeNull();
});

test("secret names follow the platform's rule and leave its own names alone", () => {
  expect(secretNameProblem("STRIPE_SECRET_KEY")).toBeNull();
  expect(secretNameProblem("A")).toBeNull();
  expect(secretNameProblem("")).not.toBeNull();
  expect(secretNameProblem("1KEY")).not.toBeNull();
  expect(secretNameProblem("_KEY")).not.toBeNull();
  expect(secretNameProblem("KEY-NAME")).not.toBeNull();
  expect(secretNameProblem("A".repeat(65))).not.toBeNull();
  expect(secretNameProblem("A".repeat(64))).toBeNull();
  expect(secretNameProblem("DATABASE_URL")).toBe("Mates sets this one itself.");
  expect(secretNameProblem("CASURO_ANYTHING")).toBe("Mates sets this one itself.");
  expect(secretNameProblem("S3_BUCKET")).toBe("Mates sets this one itself.");
});

test("a typed name becomes the stored name", () => {
  expect(normalizeSecretName(" stripe secret-key ")).toBe("STRIPE_SECRET_KEY");
});

test("there is something to publish once the builder has saved a version", () => {
  expect(canPublish(null)).toBe(false);
  expect(canPublish({})).toBe(false);
  expect(canPublish({ headCommit: "abc" })).toBe(true);
});

test("an update changes the data model only when the live version recorded a different one", () => {
  expect(dataModelChanges("Signups: name, email.", "Signups: name, email.")).toBe(false);
  expect(dataModelChanges("Signups: name, email.", "  Signups: name, email.\n")).toBe(false);
  expect(dataModelChanges("Signups: name, email.", "Signups: name, email, company.")).toBe(true);
  // Nothing published yet, or a live version from before versions recorded one.
  expect(dataModelChanges(null, "Signups.")).toBe(false);
  expect(dataModelChanges(undefined, "Signups.")).toBe(false);
  expect(dataModelChanges("Signups.", null)).toBe(false);
});

test("a description suggests a name the person can keep or change", () => {
  expect(suggestAppName("An app to track lunch orders for the team every Friday")).toBe("Track lunch orders");
  expect(suggestAppName("I need a waitlist for our product launch. People sign up with an email.")).toBe("Waitlist for our product launch");
  expect(suggestAppName("Build me a booking page for my studio")).toBe("Booking page for my studio");
  expect(suggestAppName("team directory")).toBe("Team directory");
  expect(suggestAppName("   ")).toBe("");
  expect(suggestAppName("!!!")).toBe("");
});

test("errors read as a sentence and commits as git shows them", () => {
  expect(errorMessage({ data: "Apps is not enabled" }, "x")).toBe("Apps is not enabled");
  expect(errorMessage(new Error("[CONVEX M(microApps:apps.create)] Uncaught Error: Name is taken"), "x")).toBe(
    "Name is taken",
  );
  expect(errorMessage(42, "fallback")).toBe("fallback");
  expect(shortSha("0123456789abcdef")).toBe("0123456");
});

test("the Apps page shows the few apps last worked on, newest first", async () => {
  const { recentApps } = await import("../apps/web/src/components/apps/logic.ts");
  const apps = [
    { _id: "a", updatedAt: 10 },
    { _id: "b", updatedAt: 40 },
    { _id: "c", updatedAt: 30 },
    { _id: "d", updatedAt: 20 },
  ];
  expect(recentApps(apps, 3).map((a) => a._id)).toEqual(["b", "c", "d"]);
  expect(recentApps(apps.slice(0, 2), 3).map((a) => a._id)).toEqual(["b", "a"]);
  // The list it was given keeps its order: the sidebar draws from the same one.
  expect(apps.map((a) => a._id)).toEqual(["a", "b", "c", "d"]);
});

import { barPath } from "../apps/web/src/components/apps/logic.ts";

test("the preview bar's path shortens ids and leaves the query off, so a deep page stays short", () => {
  expect(barPath("")).toBe("");
  expect(barPath("/careers/sous-chef")).toBe("/careers/sous-chef");
  expect(barPath("/admin/jobs/c761dc08-9c59-4ab7-b4f5-8d2b48788eaa/pipeline")).toBe("/admin/jobs/c761dc08…/pipeline");
  expect(barPath("/admin/jobs?tab=all")).toBe("/admin/jobs");
  // A readable slug stays whole; the bar's width cuts it if it must.
  expect(barPath("/careers/guest-experience-host")).toBe("/careers/guest-experience-host");
  expect(barPath("/admin/applicants/k57abc123def456ghi789jkl")).toBe("/admin/applicants/k57abc12…");
});
