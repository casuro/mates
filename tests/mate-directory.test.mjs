import { test, expect, beforeAll, afterAll } from "bun:test";
import {
  discoveryLocked,
  find,
  findForAgent,
  getCard,
  getCardForAgent,
  normalizeCard,
  people,
  setCard,
  setDiscoverable,
  setOrgDiscoveryOwnerOnly,
} from "../apps/web/convex/mates/directory.ts";
import { LIMITS, agentPrincipal } from "../apps/web/convex/lib/mateChannels.ts";
import { Db } from "./phone-db.mjs";

// The directory: who can find whose mates,
// what a card shows, and that a mate's lookups are audited and rate limited.

const ORG = "org_team";
const OTHER_ORG = "org_other";

const skill = (id, tags, description) => ({ id, name: id[0].toUpperCase() + id.slice(1), tags, ...(description ? { description } : {}) });

function context(subject = "clerk-noor") {
  return {
    auth: { getUserIdentity: async () => (subject ? { subject } : null) },
    db: new Db({
      users: [
        { _id: "user_noor", clerkId: "clerk-noor", email: "noor@acme.example", firstName: "Noor", lastName: "Reed" },
        { _id: "user_john", clerkId: "clerk-john", email: "john.doe@acme.example", firstName: "John", lastName: "Doe" },
        { _id: "user_sam", clerkId: "clerk-sam", email: "sam@acme.example", firstName: "Sam", lastName: "Gone" },
        { _id: "user_admin", clerkId: "clerk-admin", email: "admin@acme.example", firstName: "Ada", lastName: "Admin" },
        { _id: "user_outsider", clerkId: "clerk-outsider", email: "o@else.com", firstName: "Otto" },
      ],
      organizations: [{ _id: ORG, name: "Team" }, { _id: OTHER_ORG, name: "Other" }],
      memberships: [
        { _id: "membership_noor", orgId: ORG, userId: "user_noor", status: "active", role: "member" },
        { _id: "membership_john", orgId: ORG, userId: "user_john", status: "active", role: "member" },
        { _id: "membership_sam", orgId: ORG, userId: "user_sam", status: "inactive", role: "member" },
        { _id: "membership_admin", orgId: ORG, userId: "user_admin", status: "active", role: "admin" },
        { _id: "membership_outsider", orgId: OTHER_ORG, userId: "user_outsider", status: "active", role: "member" },
      ],
      mates: [
        // Noor's two mates: siblings, both hidden.
        { _id: "mate_ivy", organizationId: ORG, ownerId: "user_noor", name: "Ivy", instructions: "" },
        {
          _id: "mate_ned",
          organizationId: ORG,
          ownerId: "user_noor",
          name: "Ned",
          instructions: "",
          description: "Noor's notes",
          skills: [skill("notes", ["notes"], "Keeps Noor's notes")],
        },
        // John's: one findable calendar mate, one hidden.
        {
          _id: "mate_cal",
          organizationId: ORG,
          ownerId: "user_john",
          name: "Cal",
          instructions: "",
          description: "Books John's meetings",
          skills: [skill("calendar", ["calendar", "scheduling"], "Reads John's calendar")],
          discoverable: "org",
        },
        { _id: "mate_hush", organizationId: ORG, ownerId: "user_john", name: "Hush", instructions: "", skills: [skill("calendar", ["calendar"])] },
        // A findable mate whose owner has left, and one in another org.
        { _id: "mate_left", organizationId: ORG, ownerId: "user_sam", name: "Left", instructions: "", discoverable: "org" },
        { _id: "mate_far", organizationId: OTHER_ORG, ownerId: "user_outsider", name: "Far", instructions: "", discoverable: "org" },
      ],
      mateChannelEvents: [],
    }),
  };
}

let savedSecret;
beforeAll(() => {
  savedSecret = process.env.FLUE_AGENT_SECRET;
  process.env.FLUE_AGENT_SECRET = "glue";
});
afterAll(() => {
  if (savedSecret === undefined) delete process.env.FLUE_AGENT_SECRET;
  else process.env.FLUE_AGENT_SECRET = savedSecret;
});

const findAs = (ctx, mateId, q = {}) => findForAgent._handler(ctx, { secret: "glue", mateId, ...q });
const cardAs = (ctx, mateId, agentId) => getCardForAgent._handler(ctx, { secret: "glue", mateId, agentId });
const names = (cards) => cards.map((card) => card.name);
const events = (ctx) => ctx.db.rows.mateChannelEvents;

test("a mate set to owner is not found by another owner's mate or by that owner", async () => {
  const ctx = context("clerk-noor");
  expect(names(await findAs(ctx, "mate_ivy"))).not.toContain("Hush");
  expect(names(await find._handler(ctx, { organizationId: ORG }))).not.toContain("Hush");
});

test("siblings always find each other, whatever their level, and a mate never finds itself", async () => {
  const ctx = context();
  const found = names(await findAs(ctx, "mate_ivy"));
  expect(found).toContain("Ned");
  expect(found).not.toContain("Ivy");
  // And John's hidden mate is found by John's own mate.
  expect(names(await findAs(ctx, "mate_cal"))).toContain("Hush");
});

test("a mate set to org comes back to another owner as a public card with no owner fields", async () => {
  const ctx = context();
  const [card] = await findAs(ctx, "mate_ivy", { tags: ["calendar"] });
  expect(card).toEqual({
    agentId: agentPrincipal(ORG, "mate_cal"),
    name: "Cal",
    description: "Books John's meetings",
    skills: [{ id: "calendar", name: "Calendar", tags: ["calendar", "scheduling"] }],
  });
  expect(JSON.stringify(card)).not.toContain("user_john");
  expect(JSON.stringify(card)).not.toContain("Reads John's calendar");
});

test("find filters by person (name or email, any case), tags and text", async () => {
  const ctx = context();
  expect(names(await findAs(ctx, "mate_ivy", { person: "john" }))).toEqual(["Cal"]);
  expect(names(await findAs(ctx, "mate_ivy", { person: "DOE" }))).toEqual(["Cal"]);
  expect(names(await findAs(ctx, "mate_ivy", { person: "john.doe@" }))).toEqual(["Cal"]);
  expect(names(await findAs(ctx, "mate_ivy", { person: "John Doe", tags: ["Scheduling "] }))).toEqual(["Cal"]);
  expect(names(await findAs(ctx, "mate_ivy", { person: "john", tags: ["email"] }))).toEqual([]);
  expect(names(await findAs(ctx, "mate_ivy", { text: "MEETINGS" }))).toEqual(["Cal"]);
  expect(names(await findAs(ctx, "mate_ivy", { text: "notes" }))).toEqual(["Ned"]);
  expect(names(await findAs(ctx, "mate_ivy", { person: "noor" }))).toEqual(["Ned"]);
});

test("nobody outside the org, and no mate whose owner left, is found", async () => {
  const ctx = context();
  const found = names(await findAs(ctx, "mate_ivy"));
  expect(found).not.toContain("Far");
  expect(found).not.toContain("Left");
  expect(names(await findAs(ctx, "mate_far"))).toEqual([]);
  expect(await cardAs(ctx, "mate_far", agentPrincipal(ORG, "mate_cal"))).toBeNull();
});

test("a removed member reaches nothing, as a person or through their mates", async () => {
  const ctx = context("clerk-noor");
  ctx.db.rows.memberships.find((m) => m._id === "membership_noor").status = "inactive";
  expect(await find._handler(ctx, { organizationId: ORG })).toEqual([]);
  expect(await findAs(ctx, "mate_ivy")).toEqual([]);
  expect(await cardAs(ctx, "mate_ivy", agentPrincipal(ORG, "mate_ned"))).toBeNull();
  expect(await getCard._handler(ctx, { mateId: "mate_cal" })).toBeNull();
  // A person whose membership ended finds nothing as a person either.
  const sam = context("clerk-sam");
  expect(await find._handler(sam, { organizationId: ORG })).toEqual([]);
});

test("the owner's side gets the extended card; everyone else the public one", async () => {
  const ctx = context("clerk-noor");
  const own = await getCard._handler(ctx, { mateId: "mate_ned" });
  expect(own.ownerUserId).toBe("casuro:org_team:user:user_noor");
  expect(own.ownerName).toBe("Noor Reed");
  expect(own.skills[0].description).toBe("Keeps Noor's notes");
  const sibling = await cardAs(ctx, "mate_ivy", agentPrincipal(ORG, "mate_ned"));
  expect(sibling.ownerUserId).toBe(own.ownerUserId);
  const other = await getCard._handler(ctx, { mateId: "mate_cal" });
  expect(Object.keys(other).sort()).toEqual(["agentId", "description", "name", "skills"]);
  expect(await getCard._handler(ctx, { mateId: "mate_hush" })).toBeNull();
});

test("a card a mate cannot reach answers like a missing one, and is audited as denied", async () => {
  const ctx = context();
  const hidden = await cardAs(ctx, "mate_ivy", agentPrincipal(ORG, "mate_hush"));
  const missing = await cardAs(ctx, "mate_ivy", agentPrincipal(ORG, "mate_nobody"));
  const garbage = await cardAs(ctx, "mate_ivy", "not-a-principal");
  expect(hidden).toBeNull();
  expect(missing).toBeNull();
  expect(garbage).toBeNull();
  const denied = events(ctx).filter((e) => e.type === "directory.denied");
  expect(denied).toHaveLength(3);
  for (const event of denied) {
    expect(event.channelId).toBeUndefined();
    expect(event.seq).toBe(0);
    expect(event.senderId).toBe(agentPrincipal(ORG, "mate_ivy"));
    expect(event.senderKind).toBe("agent");
    expect(event.attrs.reason).toBe("unreachable");
  }
  // The hidden and the missing event differ only in the id that was asked for.
  const strip = (event) => ({
    organizationId: event.organizationId,
    type: event.type,
    senderId: event.senderId,
    senderKind: event.senderKind,
    seq: event.seq,
    body: event.body,
    reason: event.attrs.reason,
  });
  expect(strip(denied[0])).toEqual(strip(denied[1]));
  expect(denied.map((e) => e.attrs.targetId)).toEqual([
    agentPrincipal(ORG, "mate_hush"),
    agentPrincipal(ORG, "mate_nobody"),
    "not-a-principal",
  ]);
});

test("every lookup by a mate is an audit event outside any channel", async () => {
  const ctx = context();
  await findAs(ctx, "mate_ivy", { person: "John", tags: ["calendar"] });
  await cardAs(ctx, "mate_ivy", agentPrincipal(ORG, "mate_cal"));
  const [search, card] = events(ctx);
  expect(search).toMatchObject({ type: "directory.find", seq: 0, organizationId: ORG, senderKind: "agent" });
  expect(search.channelId).toBeUndefined();
  expect(JSON.parse(search.body)).toEqual({ tags: ["calendar"], person: "john", text: "" });
  expect(card).toMatchObject({ type: "directory.find", attrs: { targetId: agentPrincipal(ORG, "mate_cal") } });
});

test("a mate's lookups are limited per hour; the hour rolls on", async () => {
  const ctx = context();
  for (let i = 0; i < LIMITS.DISCOVERY_QUERIES_PER_AGENT_PER_HOUR - 1; i++) await findAs(ctx, "mate_ivy");
  await cardAs(ctx, "mate_ivy", agentPrincipal(ORG, "mate_hush"));
  await expect(findAs(ctx, "mate_ivy")).rejects.toThrow(/Too many directory lookups/);
  await expect(cardAs(ctx, "mate_ivy", agentPrincipal(ORG, "mate_cal"))).rejects.toThrow(/Too many directory lookups/);
  // A sibling has its own allowance.
  expect(names(await findAs(ctx, "mate_ned"))).toContain("Ivy");
  // Lookups older than an hour no longer count.
  for (const event of events(ctx)) event.createdAt -= 60 * 60 * 1000 + 1;
  expect(names(await findAs(ctx, "mate_ivy"))).toContain("Cal");
});

test("a busy mate's lookups are counted exactly, whatever else it sent that hour", async () => {
  const ctx = context();
  const ivy = agentPrincipal(ORG, "mate_ivy");
  // Far more channel traffic in the hour than the allowance, interleaved with its lookups.
  const rows = ctx.db.table("mateChannelEvents");
  const chatter = (n) => {
    for (let i = 0; i < n; i++) {
      rows.push({
        _id: `chatter_${rows.length}`,
        organizationId: ORG,
        channelId: "mateChannels:busy",
        seq: i + 1,
        type: "channel.message",
        senderId: ivy,
        senderKind: "agent",
        body: "hi",
        createdAt: Date.now(),
      });
    }
  };
  chatter(LIMITS.DISCOVERY_QUERIES_PER_AGENT_PER_HOUR * 3);
  for (let i = 0; i < LIMITS.DISCOVERY_QUERIES_PER_AGENT_PER_HOUR - 2; i++) {
    await findAs(ctx, "mate_ivy");
    chatter(2);
  }
  await cardAs(ctx, "mate_ivy", agentPrincipal(ORG, "mate_hush"));
  // One lookup left of the allowance, then none.
  expect(names(await findAs(ctx, "mate_ivy"))).toContain("Cal");
  await expect(findAs(ctx, "mate_ivy")).rejects.toThrow(/Too many directory lookups/);
});

test("only the server can look up as a mate", async () => {
  const ctx = context();
  await expect(findForAgent._handler(ctx, { secret: "wrong", mateId: "mate_ivy" })).rejects.toThrow(/Invalid server secret/);
  await expect(findAs(ctx, "mate_nobody")).rejects.toThrow(/Mate not found/);
});

test("lowering a mate to owner stops new lookups reaching it", async () => {
  const john = context("clerk-john");
  expect(names(await findAs(john, "mate_ivy"))).toContain("Cal");
  await setDiscoverable._handler(john, { mateId: "mate_cal", discoverable: "owner" });
  expect(names(await findAs(john, "mate_ivy"))).not.toContain("Cal");
  expect(await cardAs(john, "mate_ivy", agentPrincipal(ORG, "mate_cal"))).toBeNull();
  await setDiscoverable._handler(john, { mateId: "mate_cal", discoverable: "org" });
  expect(names(await findAs(john, "mate_ivy"))).toContain("Cal");
});

test("only the owner sets a mate's discoverability", async () => {
  const ctx = context("clerk-noor");
  await expect(setDiscoverable._handler(ctx, { mateId: "mate_cal", discoverable: "owner" })).rejects.toThrow(/Not authorized/);
});

test("an admin forcing owner-only hides every mate and refuses org until lifted", async () => {
  const member = context("clerk-noor");
  await expect(setOrgDiscoveryOwnerOnly._handler(member, { organizationId: ORG, ownerOnly: true })).rejects.toThrow(/admins/);

  const admin = context("clerk-admin");
  const db = admin.db;
  await setOrgDiscoveryOwnerOnly._handler(admin, { organizationId: ORG, ownerOnly: true });
  const john = { ...context("clerk-john"), db };
  const noor = { ...context("clerk-noor"), db };
  expect(names(await findAs(noor, "mate_ivy"))).toEqual(["Ned"]);
  await expect(setDiscoverable._handler(noor, { mateId: "mate_ivy", discoverable: "org" })).rejects.toThrow(/owner only/);
  // Hiding is still allowed, and the owner's own side is unaffected.
  await setDiscoverable._handler(john, { mateId: "mate_hush", discoverable: "owner" });
  expect(names(await findAs(john, "mate_cal"))).toContain("Hush");

  await setOrgDiscoveryOwnerOnly._handler(admin, { organizationId: ORG, ownerOnly: false });
  expect(db.rows.organizations[0].mateDiscoveryOwnerOnly).toBeUndefined();
  expect(names(await findAs(noor, "mate_ivy"))).toContain("Cal");
  await setDiscoverable._handler(noor, { mateId: "mate_ivy", discoverable: "org" });
});

test("the owner sets the card; it is trimmed, bounded, and tags are lowercase", async () => {
  const ctx = context("clerk-noor");
  await setCard._handler(ctx, {
    mateId: "mate_ivy",
    description: "  Plans Noor's week  ",
    skills: [{ id: "calendar", name: " Calendar ", description: " Free/busy ", tags: [" Calendar", "calendar", "SCHEDULING", " "] }],
  });
  const ivy = ctx.db.rows.mates.find((m) => m._id === "mate_ivy");
  expect(ivy.description).toBe("Plans Noor's week");
  expect(ivy.skills).toEqual([{ id: "calendar", name: "Calendar", description: "Free/busy", tags: ["calendar", "scheduling"] }]);
  await setCard._handler(ctx, { mateId: "mate_ivy", description: "" });
  expect(ivy.description).toBeUndefined();
  expect(ivy.skills).toHaveLength(1);
  await expect(setCard._handler(ctx, { mateId: "mate_cal", description: "mine now" })).rejects.toThrow(/Not authorized/);
});

test("a card with bad fields is refused with the reason", () => {
  const ok = { id: "a", name: "A", tags: [] };
  expect(() => normalizeCard({ description: "x".repeat(501) })).toThrow(/at most 500/);
  expect(() => normalizeCard({ skills: [ok, { ...ok, id: "A" }] })).toThrow(/Two skills have the id/);
  expect(() => normalizeCard({ skills: [{ ...ok, id: "has space" }] })).toThrow(/skill id/);
  expect(() => normalizeCard({ skills: [{ ...ok, id: "" }] })).toThrow(/skill id/);
  expect(() => normalizeCard({ skills: [{ ...ok, name: "  " }] })).toThrow(/name/);
  expect(() => normalizeCard({ skills: [{ ...ok, tags: ["x".repeat(33)] }] })).toThrow(/tag is at most/);
  expect(() => normalizeCard({ skills: [{ ...ok, tags: Array.from({ length: 11 }, (_, i) => `t${i}`) }] })).toThrow(/at most 10 tags/);
  expect(() => normalizeCard({ skills: Array.from({ length: 21 }, (_, i) => ({ ...ok, id: `s${i}` })) })).toThrow(/at most 20 skills/);
});

test("people lists the other active members of the org, by name, and nobody to an outsider", async () => {
  const names = (await people._handler(context("clerk-noor"), { organizationId: ORG })).map((p) => p.name);
  // Not Noor himself, not Sam (inactive), not Otto (another org).
  expect(names).toEqual(["Ada Admin", "John Doe"]);
  const john = (await people._handler(context("clerk-noor"), { organizationId: ORG })).find((p) => p.name === "John Doe");
  expect(john).toEqual({ principalId: "casuro:org_team:user:user_john", name: "John Doe", email: "john.doe@acme.example" });
  expect(await people._handler(context("clerk-outsider"), { organizationId: ORG })).toEqual([]);
});

test("discoveryLocked says whether an admin made every mate owner-only, to members only", async () => {
  const noor = context("clerk-noor");
  expect(await discoveryLocked._handler(noor, { organizationId: ORG })).toBe(false);
  noor.db.rows.organizations.find((o) => o._id === ORG).mateDiscoveryOwnerOnly = true;
  expect(await discoveryLocked._handler(noor, { organizationId: ORG })).toBe(true);
  const outsider = context("clerk-outsider");
  outsider.db.rows.organizations.find((o) => o._id === ORG).mateDiscoveryOwnerOnly = true;
  expect(await discoveryLocked._handler(outsider, { organizationId: ORG })).toBe(false);
});
