import { test, expect, beforeAll, afterAll } from "bun:test";
import { adminChannels, adminLog, adminMates, adminSettings, ownerLog } from "../apps/web/convex/mates/channelAudit.ts";
import { dataScopes } from "../apps/web/convex/lib/mateChannels.ts";
import { appendEvent, createForAgent, invite, join, create, post } from "../apps/web/convex/mates/channels.ts";
import { getCardForAgent } from "../apps/web/convex/mates/directory.ts";
import { setOrgDiscoveryOwnerOnly } from "../apps/web/convex/mates/directory.ts";
import { setOrgFloor } from "../apps/web/convex/mates/policy.ts";
import { agentPrincipal, userPrincipal } from "../apps/web/convex/lib/mateChannels.ts";
import { READ_LIMIT, backend } from "./events-reads-db.mjs";

// The audit views: an
// owner's view of what their mates did, an admin's view of the org, both
// read a page at a time against an in-memory Convex that limits reads the
// way Convex does.

const ORG = "org_acme";
const PREFIX = { users: "user_", mates: "mate_", organizations: "org_", mateChannels: "mateChannels:" };
const user = (id) => userPrincipal(ORG, `user_${id}`);
const agent = (id) => agentPrincipal(ORG, `mate_${id}`);
const as = (id) => ({ id: agent(id), kind: "agent" });
const person = (id) => ({ id: user(id), kind: "user" });

function world() {
  const b = backend({
    organizations: [{ _id: ORG, name: "Acme" }],
    users: ["noor", "john", "sara", "admin"].map((id) => ({
      _id: `user_${id}`,
      clerkId: `clerk-${id}`,
      firstName: id[0].toUpperCase() + id.slice(1),
      email: `${id}@acme.test`,
    })),
    memberships: [
      ...["noor", "john", "sara"].map((id) => ({ _id: `memberships:${id}`, orgId: ORG, userId: `user_${id}`, role: "member", status: "active" })),
      { _id: "memberships:admin", orgId: ORG, userId: "user_admin", role: "admin", status: "active" },
    ],
    mates: [
      { _id: "mate_nora", organizationId: ORG, ownerId: "user_noor", name: "Nora", instructions: "" },
      { _id: "mate_jules", organizationId: ORG, ownerId: "user_john", name: "Jules", instructions: "", discoverable: "org" },
      { _id: "mate_jim", organizationId: ORG, ownerId: "user_john", name: "Jim", instructions: "" },
      { _id: "mate_sage", organizationId: ORG, ownerId: "user_sara", name: "Sage", instructions: "" },
    ],
  });
  const ctx = (clerk) => {
    const execution = b.execution();
    return {
      ...execution,
      auth: { getUserIdentity: async () => (clerk ? { subject: `clerk-${clerk}` } : null) },
      db: {
        ...execution.db,
        normalizeId: (table, id) => (typeof id === "string" && id.startsWith(PREFIX[table] ?? `${table}:`) ? id : null),
      },
    };
  };
  return { b, ctx };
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

const openAs = (w, mateId, opts) =>
  createForAgent._handler(w.ctx(null), { secret: "glue", mateId: `mate_${mateId}`, type: "direct", purpose: "Find a time", members: [], ...opts });

/**
 * The John scenario, as the log holds it: Noor's Nora opens a direct
 * channel with John's Jules, Jules shares free/busy with Nora, asks John
 * for titles, John approves, Jules shares a summary, Nora reports back.
 * Sara's Sage is refused a card for Jim, which is hidden.
 */
async function scenario(w) {
  const opened = await openAs(w, "nora", { members: [agent("jules")], originConversationId: "mate_nora" });
  const channelId = opened.channelId;
  const db = w.ctx(null);
  await appendEvent(db, channelId, as("jules"), {
    type: "channel.share",
    body: "Calendar for 2026-10-28 (America/Denver)",
    attrs: { scope: "google-calendar", level: "free_busy", targetId: agent("nora") },
  });
  await appendEvent(db, channelId, as("jules"), {
    type: "channel.approval",
    body: "Titles of tomorrow's meetings",
    attrs: { scope: "google-calendar", level: "summary", targetId: agent("nora"), reason: "requested" },
  });
  await appendEvent(db, channelId, person("john"), {
    type: "channel.approval",
    attrs: { scope: "google-calendar", level: "summary", targetId: agent("nora"), reason: "approved" },
  });
  await appendEvent(db, channelId, as("jules"), {
    type: "channel.share",
    body: "Calendar for 2026-10-28 (America/Denver)",
    attrs: { scope: "google-calendar", level: "summary", targetId: agent("nora") },
  });
  await post._handler(w.ctx("john"), { channelId, body: "Thanks Jules" });
  await appendEvent(db, channelId, as("nora"), { type: "channel.report", body: "John is free 2-3pm" });
  await getCardForAgent._handler(w.ctx(null), { secret: "glue", mateId: "mate_sage", agentId: agent("jim") });
  return channelId;
}

const owner = (w, who, args = {}) => ownerLog._handler(w.ctx(who), { organizationId: ORG, ...args });
const admin = (w, args = {}) => adminLog._handler(w.ctx("admin"), { organizationId: ORG, ...args });

/** Every page from the first to the last, with the reads each one took. */
async function walk(read) {
  const pages = [];
  let cursor;
  for (let i = 0; i < 500; i++) {
    const page = await read(cursor);
    pages.push(page);
    if (!page.cursor) return pages;
    cursor = page.cursor;
  }
  throw new Error("the walk never ended");
}

// --- The owner's view ---

test("an owner sees what their mate shared, at what level and with whom, and their own answer", async () => {
  const w = world();
  await scenario(w);
  const john = await owner(w, "john");
  expect(john.mates.map((m) => m.name).sort()).toEqual(["Jim", "Jules"]);
  const shares = john.entries.filter((e) => e.kind === "share");
  expect(shares.map((e) => e.level)).toEqual(["summary", "free_busy"]);
  for (const share of shares) {
    expect(share).toMatchObject({
      type: "channel.share",
      scope: "google-calendar",
      sender: { id: agent("jules"), kind: "agent", name: "Jules", ownerName: "John" },
      target: { id: agent("nora"), kind: "agent", name: "Nora", ownerName: "Noor" },
      channel: { type: "direct", name: null },
    });
    // A direct channel is named after who else is in it: John is the reader.
    expect(new Set(share.channel.others)).toEqual(new Set(["Nora", "Jules", "Noor"]));
  }
  const approvals = john.entries.filter((e) => e.kind === "approval");
  expect(approvals.map((e) => [e.sender.name, e.reason])).toEqual([
    ["John", "approved"],
    ["Jules", "requested"],
  ]);
  // Messages live in the channel, not in the audit view, and nothing of Noor's mate is here.
  expect(john.entries.some((e) => e.type === "channel.message")).toBe(false);
  expect(john.entries.some((e) => e.sender.id === agent("nora"))).toBe(false);
  // Newest first.
  const times = john.entries.map((e) => e.at);
  expect([...times].sort((a, b) => b - a)).toEqual(times);
});

test("each owner sees their own mates' reports, opens and refusals, and nobody else's", async () => {
  const w = world();
  await scenario(w);
  const noor = await owner(w, "noor");
  expect(noor.entries.find((e) => e.kind === "report")).toMatchObject({ sender: { name: "Nora" }, body: "John is free 2-3pm" });
  expect(noor.entries.some((e) => e.kind === "membership" && e.target?.id === agent("jules"))).toBe(true);
  expect(noor.entries.some((e) => e.sender.id === agent("jules"))).toBe(false);
  const sara = await owner(w, "sara");
  expect(sara.entries).toHaveLength(1);
  expect(sara.entries[0]).toMatchObject({
    type: "directory.denied",
    kind: "refusal",
    channel: null,
    sender: { name: "Sage" },
    target: { id: agent("jim"), name: "Jim" },
    reason: "unreachable",
  });
});

test("an owner filters by mate and kind; another person's mate is refused; a non-member gets null", async () => {
  const w = world();
  await scenario(w);
  const jules = await owner(w, "john", { mateId: "mate_jules", kinds: ["share"] });
  expect(jules.entries.map((e) => e.type)).toEqual(["channel.share", "channel.share"]);
  // John's answer names no mate, so a one-mate view leaves it out.
  const julesApprovals = await owner(w, "john", { mateId: "mate_jules", kinds: ["approval"] });
  expect(julesApprovals.entries.map((e) => e.reason)).toEqual(["requested"]);
  expect((await owner(w, "john", { mateId: "mate_jim" })).entries).toEqual([]);
  // Asking for messages gets none: they are not an owner's kind.
  expect((await owner(w, "john", { kinds: ["message"] })).entries).toEqual([]);
  await expect(owner(w, "john", { mateId: "mate_nora" })).rejects.toThrow("Not authorized");
  expect(await ownerLog._handler(w.ctx("stranger"), { organizationId: ORG })).toBeNull();
});

test("an owner's view pages through several mates' streams once each, newest first, within the read limit", async () => {
  const w = world();
  // John's two mates and John himself write interleaved, several rows sharing each millisecond.
  const senders = [agent("jules"), agent("jim"), user("john")];
  for (let i = 0; i < 900; i++) {
    const senderId = senders[i % 3];
    w.b.add("mateChannelEvents", {
      organizationId: ORG,
      seq: 0,
      type: senderId === user("john") ? (i % 2 ? "channel.approval" : "channel.message") : i % 5 ? "channel.share" : "directory.find",
      senderId,
      senderKind: senderId === user("john") ? "user" : "agent",
      attrs: { reason: "approved" },
      createdAt: 1_000 + Math.floor(i / 4),
    });
  }
  const expected = w.b.tables.mateChannelEvents
    .filter((e) => e.senderId !== user("john") || e.type === "channel.approval")
    .sort((a, b) => b.createdAt - a.createdAt || b._creationTime - a._creationTime)
    .map((e) => e._id);
  const pages = await walk((cursor) => owner(w, "john", { cursor, limit: 50 }));
  const seen = pages.flatMap((p) => p.entries.map((e) => e.id));
  expect(seen).toEqual(expected);
  expect(pages.length).toBeGreaterThanOrEqual(Math.ceil(expected.length / 50));
});

// --- The admin's view ---

test("only an org admin reads the org's log, channels and settings", async () => {
  const w = world();
  await scenario(w);
  for (const fn of [adminLog, adminChannels, adminSettings, adminMates]) {
    await expect(fn._handler(w.ctx("john"), { organizationId: ORG })).rejects.toThrow("Only organization admins");
    await expect(fn._handler(w.ctx(null), { organizationId: ORG })).rejects.toThrow();
  }
});

test("an admin sees every event in the org, inside channels and out, and filters by channel, mate and kind", async () => {
  const w = world();
  const channelId = await scenario(w);
  const all = await admin(w, { limit: 50 });
  expect(all.entries).toHaveLength(w.b.tables.mateChannelEvents.length);
  expect(all.cursor).toBeNull();
  expect(all.entries.some((e) => e.type === "channel.message" && e.body === "Thanks Jules")).toBe(true);
  expect(all.entries.some((e) => e.type === "directory.denied" && e.channel === null)).toBe(true);

  const inChannel = await admin(w, { channelId, limit: 50 });
  expect(inChannel.entries.every((e) => e.channel?.id === channelId)).toBe(true);
  expect(inChannel.entries.length).toBe(all.entries.length - 1);

  const fromJules = await admin(w, { mateId: "mate_jules" });
  expect(fromJules.entries.every((e) => e.sender.id === agent("jules"))).toBe(true);
  expect(fromJules.entries.map((e) => e.kind)).toEqual(["share", "approval", "share"]);

  const refusals = await admin(w, { kinds: ["refusal"] });
  expect(refusals.entries.map((e) => e.type)).toEqual(["directory.denied"]);
  const sharesHere = await admin(w, { channelId, mateId: "mate_jules", kinds: ["share"] });
  expect(sharesHere.entries.map((e) => e.level)).toEqual(["summary", "free_busy"]);

  await expect(admin(w, { mateId: "mate_unknown" })).rejects.toThrow("Mate not found");
  await expect(admin(w, { channelId: "mateChannels:none" })).rejects.toThrow("Channel not found");
});

test("an admin's log pages through a long org stream once each, and a rare kind comes back in short pages, never over the read limit", async () => {
  const w = world();
  const total = 3 * READ_LIMIT;
  for (let i = 0; i < total; i++) {
    w.b.add("mateChannelEvents", {
      organizationId: ORG,
      seq: 0,
      type: i % 97 === 0 ? "dispatch.denied" : "directory.find",
      senderId: agent(i % 2 ? "jules" : "nora"),
      senderKind: "agent",
      createdAt: 5_000 + Math.floor(i / 3),
    });
  }
  const newestFirst = [...w.b.tables.mateChannelEvents].sort((a, b) => b.createdAt - a.createdAt || b._creationTime - a._creationTime);

  const pages = await walk((cursor) => admin(w, { cursor, limit: 50 }));
  expect(pages.flatMap((p) => p.entries.map((e) => e.id))).toEqual(newestFirst.map((e) => e._id));

  const rare = await walk((cursor) => admin(w, { cursor, kinds: ["refusal"] }));
  expect(rare.flatMap((p) => p.entries.map((e) => e.id))).toEqual(newestFirst.filter((e) => e.type === "dispatch.denied").map((e) => e._id));
  // A page stops reading at its scan budget, full or not.
  expect(rare.some((p) => p.entries.length < 25 && p.cursor)).toBe(true);
});

test("an admin lists every channel, private and direct included, with who opened it, who pays and who is in it", async () => {
  const w = world();
  const direct = await scenario(w);
  const pub = await create._handler(w.ctx("sara"), { organizationId: ORG, type: "public", name: "General", members: [] });
  await join._handler(w.ctx("john"), { channelId: pub.channelId });
  const priv = await create._handler(w.ctx("noor"), { organizationId: ORG, type: "private", name: "Secret", members: [] });
  await invite._handler(w.ctx("noor"), { channelId: priv.channelId, principalId: agent("nora") });

  const { channels, cursor } = await adminChannels._handler(w.ctx("admin"), { organizationId: ORG });
  expect(cursor).toBeNull();
  expect(channels.map((c) => c.name)).toEqual(["secret", "general", null]);
  expect(channels.find((c) => c.channelId === direct)).toMatchObject({
    type: "direct",
    createdBy: { name: "Nora", ownerName: "Noor" },
    chargeTo: { name: "Noor" },
    members: 4,
    agents: 2,
  });
  // The admin is not in it, so it is named after everyone who is; a named channel is not.
  expect(new Set(channels.find((c) => c.channelId === direct).others)).toEqual(new Set(["Nora", "Jules", "Noor", "John"]));
  expect(channels.find((c) => c.channelId === pub.channelId)).toMatchObject({ type: "public", members: 2, agents: 0, others: [] });

  const onlyPrivate = await adminChannels._handler(w.ctx("admin"), { organizationId: ORG, type: "private" });
  expect(onlyPrivate.channels.map((c) => c.name)).toEqual(["secret"]);

  const pages = await walk((c) => adminChannels._handler(w.ctx("admin"), { organizationId: ORG, cursor: c, limit: 1 }));
  expect(pages.flatMap((p) => p.channels.map((c) => c.name))).toEqual(["secret", "general", null]);
});

test("an admin's settings show the owner-only switch and the floor in every cell, as setOrgFloor left them", async () => {
  const w = world();
  const settings = () => adminSettings._handler(w.ctx("admin"), { organizationId: ORG });
  const before = await settings();
  expect(before.ownerOnly).toBe(false);
  // One cell per plugin that can be shared, per audience.
  expect(before.floors.length).toBe(dataScopes().length * 2);
  expect(before.floors.find((f) => f.scope === "gmail" && f.audience === "org_member")).toMatchObject({ floor: null, default: "ask_owner" });
  expect(before.floors.find((f) => f.scope === "google-calendar" && f.audience === "org_member")).toEqual({
    scope: "google-calendar",
    audience: "org_member",
    floor: null,
    default: "free_busy",
  });

  await setOrgDiscoveryOwnerOnly._handler(w.ctx("admin"), { organizationId: ORG, ownerOnly: true });
  await setOrgFloor._handler(w.ctx("admin"), { organizationId: ORG, scope: "google-calendar", audience: "org_member", level: "free_busy" });
  await setOrgFloor._handler(w.ctx("admin"), { organizationId: ORG, scope: "gmail", audience: "owner", level: "none" });
  // A person's own row is not a floor.
  w.b.add("mateSharingPolicies", { organizationId: ORG, userId: "user_john", scope: "google-drive", audience: "org_member", level: "full", updatedAt: 1 });

  const after = await settings();
  expect(after.ownerOnly).toBe(true);
  const floor = (scope, audience) => after.floors.find((f) => f.scope === scope && f.audience === audience).floor;
  expect(floor("google-calendar", "org_member")).toBe("free_busy");
  expect(floor("gmail", "owner")).toBe("none");
  expect(floor("notion", "org_member")).toBeNull();

  await setOrgFloor._handler(w.ctx("admin"), { organizationId: ORG, scope: "google-calendar", audience: "org_member", level: null });
  expect((await settings()).floors.find((f) => f.scope === "google-calendar" && f.audience === "org_member").floor).toBeNull();
});

test("an admin's mate filter lists every mate in the org with its owner", async () => {
  const w = world();
  const mates = await adminMates._handler(w.ctx("admin"), { organizationId: ORG });
  expect(mates.map((m) => [m.name, m.ownerName, m.discoverable]).sort()).toEqual([
    ["Jim", "John", "owner"],
    ["Jules", "John", "org"],
    ["Nora", "Noor", "owner"],
    ["Sage", "Sara", "owner"],
  ]);
});

// --- Identity and audit ---

test("every share, invite, join, approval and denial is exactly one event naming principal, target, scope and level", async () => {
  const w = world();
  const channelId = await scenario(w);
  // Noor watches as an observer; posting makes him a participant, who may invite.
  await post._handler(w.ctx("noor"), { channelId, body: "Adding Sara" });
  await invite._handler(w.ctx("noor"), { channelId, principalId: user("sara") });
  const { entries } = await admin(w, { limit: 50 });
  const one = (pred) => entries.filter(pred);
  expect(one((e) => e.type === "channel.share" && e.level === "free_busy")).toHaveLength(1);
  expect(one((e) => e.type === "channel.share" && e.level === "summary")).toHaveLength(1);
  expect(one((e) => e.type === "channel.approval" && e.reason === "approved")).toHaveLength(1);
  expect(one((e) => e.type === "channel.invite" && e.target?.id === user("sara"))).toHaveLength(1);
  expect(one((e) => e.type === "channel.member" && e.target?.id === user("sara"))).toHaveLength(1);
  expect(one((e) => e.type === "directory.denied")).toHaveLength(1);
  for (const share of one((e) => e.type === "channel.share")) {
    expect(share.sender.id).toBe(agent("jules"));
    expect(share.target.id).toBe(agent("nora"));
    expect(share.scope).toBe("google-calendar");
  }
});
