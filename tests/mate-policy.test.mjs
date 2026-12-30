import { test, expect } from "bun:test";
import { audienceFor, can, defaultLevel, resolve } from "../apps/web/convex/lib/matePolicy.ts";
import { levelFor, mine, setOrgFloor, setPolicy } from "../apps/web/convex/mates/policy.ts";
import { Db } from "./phone-db.mjs";

// The sharing policy: org floor, then the
// owner's row, then the mate's override, the floor capping the choice. The
// rule is pure; the Convex functions only load and store its rows.

const ORG = "org_team";
const JOHN = "user_john";
const CAL = "mate_cal";
const HUSH = "mate_hush";

const floor = (scope, audience, level) => ({ scope, audience, level });
const own = (scope, audience, level) => ({ userId: JOHN, scope, audience, level });
const override = (mateId, scope, audience, level) => ({ userId: JOHN, mateId, scope, audience, level });
const calendar = (rows, audience = "org_member", mateId = CAL) => can({ rows, ownerId: JOHN, mateId, scope: "google-calendar", audience });

test("with nothing set, org members get the defaults and the owner gets everything", () => {
  expect(calendar([])).toBe("free_busy");
  // Every other plugin is asked about each time, so a newly connected one is never open by default.
  expect(can({ rows: [], ownerId: JOHN, mateId: CAL, scope: "gmail", audience: "org_member" })).toBe("ask_owner");
  expect(can({ rows: [], ownerId: JOHN, mateId: CAL, scope: "google-drive", audience: "org_member" })).toBe("ask_owner");
  expect(can({ rows: [], ownerId: JOHN, mateId: CAL, scope: "notion", audience: "org_member" })).toBe("ask_owner");
  for (const scope of ["calendar", "email", "files"]) {
    expect(can({ rows: [], ownerId: JOHN, mateId: CAL, scope, audience: "owner" })).toBe("full");
    expect(defaultLevel(scope, "owner")).toBe("full");
  }
});

test("the owner's row applies to all their mates, and a mate's override beats it", () => {
  const rows = [own("calendar", "org_member", "summary"), override(HUSH, "calendar", "org_member", "none")];
  expect(calendar(rows)).toBe("summary");
  expect(calendar(rows, "org_member", HUSH)).toBe("none");
  expect(calendar([override(CAL, "calendar", "org_member", "full")])).toBe("full");
});

test("the org floor beats the user's choice: floor free_busy, choice full, free_busy", () => {
  expect(calendar([floor("calendar", "org_member", "free_busy"), own("calendar", "org_member", "full")])).toBe("free_busy");
  // And a mate's override is capped the same way.
  expect(calendar([floor("calendar", "org_member", "summary"), override(CAL, "calendar", "org_member", "ask_owner")])).toBe("summary");
  // A floor caps the default too.
  expect(calendar([floor("calendar", "org_member", "none")])).toBe("none");
  // A floor never raises a choice.
  expect(calendar([floor("calendar", "org_member", "full"), own("calendar", "org_member", "none")])).toBe("none");
  // A floor of ask_owner lets every level through.
  expect(calendar([floor("calendar", "org_member", "ask_owner"), own("calendar", "org_member", "full")])).toBe("full");
  // Floors are per audience.
  expect(calendar([floor("calendar", "org_member", "none")], "owner")).toBe("full");
});

test("resolution shows each part, and ignores other people's rows and other mates' overrides", () => {
  const rows = [
    floor("calendar", "org_member", "summary"),
    own("calendar", "org_member", "full"),
    override(HUSH, "calendar", "org_member", "none"),
    { userId: "user_noor", scope: "google-calendar", audience: "org_member", level: "none" },
  ];
  expect(resolve({ rows, ownerId: JOHN, mateId: CAL, scope: "google-calendar", audience: "org_member" })).toEqual({
    floor: "summary",
    user: "full",
    override: null,
    level: "summary",
  });
  expect(resolve({ rows, ownerId: JOHN, mateId: null, scope: "google-calendar", audience: "org_member" }).override).toBeNull();
});

test("a level a scope cannot have reads as none", () => {
  expect(can({ rows: [own("email", "org_member", "free_busy")], ownerId: JOHN, mateId: CAL, scope: "gmail", audience: "org_member" })).toBe("none");
  expect(can({ rows: [floor("files", "owner", "free_busy")], ownerId: JOHN, mateId: CAL, scope: "google-drive", audience: "owner" })).toBe("none");
});

test("can writes nothing: its rows come back unchanged", () => {
  const rows = Object.freeze([Object.freeze(floor("calendar", "org_member", "free_busy")), Object.freeze(own("calendar", "org_member", "full"))]);
  expect(calendar(rows)).toBe("free_busy");
  expect(rows).toHaveLength(2);
});

test("the audience is owner only when every member is the owner or one of their mates", () => {
  const owner = { kind: "user", userId: JOHN };
  const sibling = { kind: "agent", ownerId: JOHN };
  expect(audienceFor([owner, sibling, sibling], JOHN)).toBe("owner");
  expect(audienceFor([sibling], JOHN)).toBe("owner");
  expect(audienceFor([owner, sibling, { kind: "user", userId: "user_noor" }], JOHN)).toBe("org_member");
  expect(audienceFor([owner, sibling, { kind: "agent", ownerId: "user_noor" }], JOHN)).toBe("org_member");
  expect(audienceFor([], JOHN)).toBe("org_member");
});

function context(subject = "clerk-john") {
  return {
    auth: { getUserIdentity: async () => (subject ? { subject } : null) },
    db: new Db({
      users: [
        { _id: JOHN, clerkId: "clerk-john", email: "john@acme.example" },
        { _id: "user_noor", clerkId: "clerk-noor", email: "noor@acme.example" },
        { _id: "user_admin", clerkId: "clerk-admin", email: "admin@acme.example" },
      ],
      organizations: [{ _id: ORG, name: "Team" }],
      memberships: [
        { _id: "membership_john", orgId: ORG, userId: JOHN, status: "active", role: "member" },
        { _id: "membership_noor", orgId: ORG, userId: "user_noor", status: "active", role: "member" },
        { _id: "membership_admin", orgId: ORG, userId: "user_admin", status: "active", role: "admin" },
      ],
      mates: [
        { _id: CAL, organizationId: ORG, ownerId: JOHN, name: "Cal", instructions: "" },
        { _id: HUSH, organizationId: ORG, ownerId: JOHN, name: "Hush", instructions: "" },
        { _id: "mate_ivy", organizationId: ORG, ownerId: "user_noor", name: "Ivy", instructions: "" },
      ],
      mateSharingPolicies: [],
      mateChannelEvents: [],
    }),
  };
}

const level = (ctx, mateId, scope = "calendar", audience = "org_member") => levelFor._handler(ctx, { mateId, scope, audience });

test("a user's choice is stored as made, and the floor applies when read", async () => {
  const john = context("clerk-john");
  const admin = { ...context("clerk-admin"), db: john.db };
  await setOrgFloor._handler(admin, { organizationId: ORG, scope: "google-calendar", audience: "org_member", level: "free_busy" });
  const result = await setPolicy._handler(john, { organizationId: ORG, scope: "google-calendar", audience: "org_member", level: "full" });
  expect(result).toEqual({ effective: "free_busy" });
  expect(john.db.rows.mateSharingPolicies.find((r) => r.userId === JOHN).level).toBe("full");
  expect(await level(john, CAL)).toBe("free_busy");
  // Lifting the floor lets the choice through.
  await setOrgFloor._handler(admin, { organizationId: ORG, scope: "google-calendar", audience: "org_member", level: null });
  expect(await level(john, CAL)).toBe("full");
  expect(john.db.rows.mateSharingPolicies).toHaveLength(1);
});

test("a mate override is set by its owner and cleared back to the owner's level", async () => {
  const john = context("clerk-john");
  await setPolicy._handler(john, { organizationId: ORG, scope: "google-calendar", audience: "org_member", level: "summary" });
  const result = await setPolicy._handler(john, { organizationId: ORG, mateId: HUSH, scope: "google-calendar", audience: "org_member", level: "none" });
  expect(result.effective).toBe("none");
  expect(await level(john, HUSH)).toBe("none");
  expect(await level(john, CAL)).toBe("summary");
  // Setting the same cell again updates the row rather than adding one.
  await setPolicy._handler(john, { organizationId: ORG, mateId: HUSH, scope: "google-calendar", audience: "org_member", level: "free_busy" });
  expect(john.db.rows.mateSharingPolicies).toHaveLength(2);
  await setPolicy._handler(john, { organizationId: ORG, mateId: HUSH, scope: "google-calendar", audience: "org_member", level: null });
  expect(await level(john, HUSH)).toBe("summary");
});

test("nobody sets a policy for a mate they do not own, or a level the scope cannot have", async () => {
  const john = context("clerk-john");
  await expect(
    setPolicy._handler(john, { organizationId: ORG, mateId: "mate_ivy", scope: "google-calendar", audience: "org_member", level: "full" }),
  ).rejects.toThrow(/Not authorized/);
  await expect(setPolicy._handler(john, { organizationId: ORG, scope: "gmail", audience: "org_member", level: "free_busy" })).rejects.toThrow(
    /calendar level/,
  );
  await expect(setOrgFloor._handler(john, { organizationId: ORG, scope: "google-calendar", audience: "org_member", level: "none" })).rejects.toThrow(
    /admins/,
  );
  const admin = context("clerk-admin");
  await expect(setOrgFloor._handler(admin, { organizationId: ORG, scope: "google-drive", audience: "org_member", level: "free_busy" })).rejects.toThrow(
    /calendar level/,
  );
  const stranger = context("clerk-nobody");
  await expect(setPolicy._handler(stranger, { organizationId: ORG, scope: "google-calendar", audience: "owner", level: "full" })).rejects.toThrow(
    /Not authorized/,
  );
  expect(john.db.rows.mateSharingPolicies).toHaveLength(0);
});

test("levelFor writes nothing, and a missing mate or a departed owner shares nothing", async () => {
  const john = context("clerk-john");
  const before = JSON.stringify(john.db.rows);
  expect(await level(john, CAL)).toBe("free_busy");
  expect(await level(john, CAL, "calendar", "owner")).toBe("full");
  expect(JSON.stringify(john.db.rows)).toBe(before);
  expect(await level(john, "mate_nobody")).toBe("none");
  john.db.rows.memberships[0].status = "inactive";
  expect(await level(john, CAL, "calendar", "owner")).toBe("none");
});

test("a person's policies list every scope and audience, with floor, choice and what applies", async () => {
  const john = context("clerk-john");
  const admin = { ...context("clerk-admin"), db: john.db };
  await setOrgFloor._handler(admin, { organizationId: ORG, scope: "google-calendar", audience: "org_member", level: "free_busy" });
  await setPolicy._handler(john, { organizationId: ORG, scope: "google-calendar", audience: "org_member", level: "full" });
  await setPolicy._handler(john, { organizationId: ORG, mateId: HUSH, scope: "google-calendar", audience: "org_member", level: "none" });
  const view = await mine._handler(john, { organizationId: ORG });
  // The scopes are the plugins John connected or set a level for: the calendar alone here.
  expect(view.scopes).toEqual(["google-calendar"]);
  expect(view.entries).toHaveLength(2);
  expect(view.entries.find((e) => e.scope === "google-calendar" && e.audience === "org_member")).toEqual({
    scope: "google-calendar",
    audience: "org_member",
    floor: "free_busy",
    choice: "full",
    effective: "free_busy",
  });
  expect(view.entries.find((e) => e.scope === "google-calendar" && e.audience === "owner")).toMatchObject({ choice: null, effective: "full" });
  expect(view.mates.map((m) => m.name).sort()).toEqual(["Cal", "Hush"]);
  const hush = view.mates.find((m) => m.mateId === HUSH).entries.find((e) => e.scope === "google-calendar" && e.audience === "org_member");
  expect(hush).toMatchObject({ choice: "none", effective: "none" });
  const cal = view.mates.find((m) => m.mateId === CAL).entries.find((e) => e.scope === "google-calendar" && e.audience === "org_member");
  expect(cal).toMatchObject({ choice: null, effective: "free_busy" });
  expect(await mine._handler(context("clerk-nobody"), { organizationId: ORG })).toBeNull();
});
