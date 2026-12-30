import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { backend } from "./micro-apps-db.mjs";

// The account's list of apps (microApps/apps.ts list): what it always
// returned, plus whose each app is and where a live one opens, which the
// iPhone app's Apps screen reads.

const saved = { orgs: process.env.MICRO_APPS_ORGS, domain: process.env.APPS_DOMAIN };
const restore = (name, value) => {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
};

let apps;
beforeAll(async () => {
  apps = await import("../apps/web/convex/microApps/apps.ts");
});
afterAll(() => {
  restore("MICRO_APPS_ORGS", saved.orgs);
  restore("APPS_DOMAIN", saved.domain);
});

const ORG = "organizations:team";
const app = (slug, createdBy, extra = {}) => ({
  _id: `microApps:${slug}`,
  organizationId: ORG,
  createdBy,
  name: slug.toUpperCase(),
  slug,
  status: "draft",
  visibility: "private",
  tokenHash: "hash",
  updatedAt: 5,
  ...extra,
});

let b;
beforeEach(() => {
  process.env.MICRO_APPS_ORGS = ORG;
  process.env.APPS_DOMAIN = "mates-apps.example";
  b = backend({
    organizations: [{ _id: ORG, name: "Team" }],
    users: [
      { _id: "users:ann", clerkId: "c-ann", email: "ann@team.test" },
      { _id: "users:ben", clerkId: "c-ben", email: "ben@team.test" },
    ],
    memberships: [
      { orgId: ORG, userId: "users:ann", role: "owner", status: "active" },
      { orgId: ORG, userId: "users:ben", role: "admin", status: "active" },
    ],
    microAppReleases: [{ _id: "microAppReleases:r3", appId: "microApps:live", number: 3 }],
    microAppSessions: [
      { _id: "microAppSessions:built", headCommit: "a".repeat(40) },
      { _id: "microAppSessions:bare" },
    ],
    microApps: [
      app("draft", "users:ann", { sessionId: "microAppSessions:bare", cover: { url: "https://files/starter.png" } }),
      app("live", "users:ann", {
        status: "live",
        visibility: "public",
        liveReleaseId: "microAppReleases:r3",
        sessionId: "microAppSessions:built",
        cover: { url: "https://files/live.png" },
      }),
      app("paused", "users:ann", { status: "paused", liveReleaseId: "microAppReleases:r3" }),
      app("bens", "users:ben", { status: "live" }),
      app("gone", "users:ann", { status: "deleted" }),
    ],
  });
});

const listAs = async (who) => await b.call(apps.list, { organizationId: ORG }, who);
const pick = (rows, field) => Object.fromEntries(rows.map((row) => [row.slug, row[field]]));

test("mine is true only for the apps the caller created, whatever their role", async () => {
  expect(pick(await listAs("c-ann"), "mine")).toEqual({ draft: true, live: true, paused: true, bens: false });
  expect(pick(await listAs("c-ben"), "mine")).toEqual({ draft: false, live: false, paused: false, bens: true });
});

test("url is the app's own address while it is live, else null", async () => {
  expect(pick(await listAs("c-ann"), "url")).toEqual({
    draft: null,
    live: "https://live.mates-apps.example",
    paused: null,
    bens: "https://bens.mates-apps.example",
  });
  delete process.env.APPS_DOMAIN;
  expect(pick(await listAs("c-ann"), "url").live).toBeNull();
});

test("everything else is as it was: the whole account's apps, newest first, with the same fields", async () => {
  const before = (await listAs("c-ann")).map((row) => {
    const rest = { ...row };
    delete rest.mine;
    delete rest.url;
    return rest;
  });
  const row = (slug, extra = {}) => ({
    _id: `microApps:${slug}`,
    name: slug.toUpperCase(),
    slug,
    status: "draft",
    visibility: "private",
    updatedAt: 5,
    liveReleaseNumber: null,
    coverUrl: null,
    host: "dynamic",
    clientId: null,
    ...extra,
  });
  expect(before).toEqual([
    row("bens", { status: "live" }),
    row("paused", { status: "paused", liveReleaseNumber: 3 }),
    row("live", { status: "live", visibility: "public", liveReleaseNumber: 3, coverUrl: "https://files/live.png" }),
    row("draft"),
  ]);
});
