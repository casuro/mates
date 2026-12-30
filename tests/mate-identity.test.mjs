import { afterAll, beforeAll, expect, test } from "bun:test";
import { homeForAgent, identityForAgent, setIdentityForAgent } from "../apps/web/convex/mates/workspace.ts";
import { followOwnerClock } from "../apps/web/convex/mates/index.ts";
import { backend } from "./events-reads-db.mjs";

// One browser identity per owner: what the browser engine keeps between launches
// (sandboxes/browser-engine.ts), stored with a record of the screen and
// Firefox it was made for and the owner's timezone and languages.

const { recordOf } = await import("../apps/agents/flue/src/sandboxes/browser.ts");

const SECRET = "test-secret";
let saved;
beforeAll(() => {
  saved = process.env.FLUE_AGENT_SECRET;
  process.env.FLUE_AGENT_SECRET = SECRET;
});
afterAll(() => {
  if (saved === undefined) delete process.env.FLUE_AGENT_SECRET;
  else process.env.FLUE_AGENT_SECRET = saved;
});

const ORG = "org1";
const OWNER = "user1";

function world(mate = {}) {
  const db = backend(
    {
      organizations: [{ _id: ORG, name: "Acme", kind: "organization" }],
      users: [{ _id: OWNER, clerkId: "clerk1", email: "owner@example.com" }],
      memberships: [{ orgId: ORG, userId: OWNER, status: "active", role: "owner" }],
      mates: [{ _id: "mate1", organizationId: ORG, ownerId: OWNER, name: "Toby", instructions: "", ...mate }],
      mateWorkspaces: [{ organizationId: ORG, userId: OWNER, status: "off", updatedAt: 1 }],
    },
    { identity: { subject: "clerk1", email: "owner@example.com" } },
  );
  return { db, ctx: () => db.execution() };
}

const CONFIG = JSON.stringify({
  "navigator.userAgent": "Mozilla/5.0 (X11; Linux x86_64; rv:156.0) Gecko/20100101 Firefox/156.0",
  "screen.width": 1440,
  "screen.height": 900,
  "webGl:renderer": "Intel(R) HD Graphics, or similar",
  fonts: ["Arial", "DejaVu Sans"],
});

test("the record is made of the identity itself and the owner's home", () => {
  const home = { timezone: "Europe/Berlin", locale: "de-DE", acceptLanguage: "de-DE,de,en", recorded: false };
  expect(recordOf(CONFIG, home)).toEqual({
    screen: "1440x900",
    timezone: "Europe/Berlin",
    locale: "de-DE",
    acceptLanguage: "de-DE,de,en",
    engineMajor: "156",
  });
});

test("until the identity is recorded, the home is the owner's browser's, else the defaults", async () => {
  const bare = world();
  expect(await homeForAgent._handler(bare.ctx(), { mateId: "mate1", secret: SECRET })).toEqual({
    timezone: "America/Los_Angeles",
    locale: "en-US",
    acceptLanguage: "en-US,en",
    recorded: false,
  });
  const { ctx } = world({ timezone: "Europe/Berlin" });
  await followOwnerClock._handler(ctx(), {
    mateId: "mate1",
    timezone: "Europe/Berlin",
    locale: "de-DE",
    acceptLanguage: "de-DE,de",
  });
  expect(await homeForAgent._handler(ctx(), { mateId: "mate1", secret: SECRET })).toEqual({
    timezone: "Europe/Berlin",
    locale: "de-DE",
    acceptLanguage: "de-DE,de",
    recorded: false,
  });
  // Not a language tag: not written.
  expect(
    await followOwnerClock._handler(ctx(), { mateId: "mate1", timezone: "Europe/Berlin", locale: "<script>" }),
  ).toBe(false);
});

test("the identity and its record are written once, and an old identity gets its record", async () => {
  const { db, ctx } = world({ timezone: "Europe/Berlin", locale: "de-DE", acceptLanguage: "de-DE,de" });
  const home = { screen: "1440x900", timezone: "Europe/Berlin", locale: "de-DE", acceptLanguage: "de-DE,de", engineMajor: "156" };
  await setIdentityForAgent._handler(ctx(), { mateId: "mate1", secret: SECRET, identity: CONFIG, home });
  // A second computer that generated its own at the same moment loses.
  await setIdentityForAgent._handler(ctx(), {
    mateId: "mate1",
    secret: SECRET,
    identity: '{"other": true}',
    home: { ...home, screen: "1280x768" },
  });
  expect(await identityForAgent._handler(ctx(), { mateId: "mate1", secret: SECRET })).toBe(CONFIG);
  expect(await homeForAgent._handler(ctx(), { mateId: "mate1", secret: SECRET })).toEqual({ ...home, recorded: true });
  expect(db.tables.mateWorkspaces[0].browserHome.defaulted).toBe(false);

  // An identity stored before the record existed is completed, once.
  const old = world();
  old.db.tables.mateWorkspaces[0].browserIdentity = CONFIG;
  await setIdentityForAgent._handler(old.ctx(), { mateId: "mate1", secret: SECRET, identity: CONFIG, home });
  expect(old.db.tables.mateWorkspaces[0].browserHome).toMatchObject({ ...home, defaulted: true });
  // Recorded on the defaults: what the owner's browser reports later counts.
  await followOwnerClock._handler(old.ctx(), { mateId: "mate1", timezone: "Asia/Kolkata", locale: "en-IN" });
  expect(await homeForAgent._handler(old.ctx(), { mateId: "mate1", secret: SECRET })).toEqual({
    ...home,
    timezone: "Asia/Kolkata",
    locale: "en-IN",
    acceptLanguage: "en-IN",
    recorded: true,
  });
  await expect(
    setIdentityForAgent._handler(old.ctx(), { mateId: "mate1", secret: SECRET, identity: CONFIG, home: { ...home, locale: "x y" } }),
  ).rejects.toThrow(/language/);
});
