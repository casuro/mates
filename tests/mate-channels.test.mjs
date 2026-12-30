import { shapeOf } from "../apps/web/convex/lib/agentLooks.ts";
import { test, expect, beforeAll, afterAll } from "bun:test";
import {
  appendEvent,
  appendMessage,
  create,
  createForAgent,
  inviteMember,
  invite,
  join,
  leave,
  list,
  members,
  post,
  read,
  remove,
  removeMember,
  setMuted,
  update,
} from "../apps/web/convex/mates/channels.ts";
import { parseMentions, readWindow, removeRefusal } from "../apps/web/convex/lib/mateRooms.ts";
import { LIMITS, agentPrincipal, userPrincipal } from "../apps/web/convex/lib/mateChannels.ts";
import { backend } from "./events-reads-db.mjs";

// The room service:
// handlers run against an in-memory Convex that orders by index
// and limits reads the way Convex does.

// Ids without a colon, as Convex's are: a principal id is colon-separated.
const ORG = "org_acme";
const PREFIX = { users: "user_", mates: "mate_", organizations: "org_" };
const user = (id) => userPrincipal(ORG, `user_${id}`);
const agent = (id) => agentPrincipal(ORG, `mate_${id}`);

function world() {
  const b = backend({
    organizations: [{ _id: ORG, name: "Acme" }],
    users: ["noor", "john", "sara", "ada", "admin"].map((id) => ({
      _id: `user_${id}`,
      clerkId: `clerk-${id}`,
      firstName: id[0].toUpperCase() + id.slice(1),
      email: `${id}@acme.test`,
    })),
    memberships: [
      ...["noor", "john", "sara", "ada"].map((id) => ({ _id: `memberships:${id}`, orgId: ORG, userId: `user_${id}`, role: "member", status: "active" })),
      { _id: "memberships:admin", orgId: ORG, userId: "user_admin", role: "admin", status: "active" },
    ],
    mates: [
      { _id: "mate_nora", organizationId: ORG, ownerId: "user_noor", name: "Nora", instructions: "" },
      { _id: "mate_nell", organizationId: ORG, ownerId: "user_noor", name: "Nell", instructions: "" },
      { _id: "mate_jules", organizationId: ORG, ownerId: "user_john", name: "Jules", instructions: "", discoverable: "org" },
      // Sara's mate is hers alone.
      { _id: "mate_sage", organizationId: ORG, ownerId: "user_sara", name: "Sage", instructions: "" },
    ],
  });
  const ctx = (clerk) => {
    const execution = b.execution();
    return {
      ...execution,
      auth: { getUserIdentity: async () => (clerk ? { subject: `clerk-${clerk}` } : null) },
      db: { ...execution.db, normalizeId: (table, id) => (typeof id === "string" && id.startsWith(PREFIX[table]) ? id : null) },
    };
  };
  const events = (channelId) => (b.tables.mateChannelEvents ?? []).filter((e) => e.channelId === channelId).sort((a, c) => a.seq - c.seq);
  const member = (channelId, principalId) =>
    (b.tables.mateChannelMembers ?? []).find((m) => m.channelId === channelId && m.principalId === principalId) ?? null;
  return { b, ctx, events, member };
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

const open = (w, who, opts) => create._handler(w.ctx(who), { organizationId: ORG, members: [], ...opts });
const openForAgent = (w, mateId, opts) =>
  createForAgent._handler(w.ctx(null), { secret: "glue", mateId: `mate_${mateId}`, type: "private", purpose: "Find a time", members: [], ...opts });

// --- Channels ---

test("a private channel is absent from a non-member's list; a public one is listed to everyone", async () => {
  const w = world();
  const secret = await open(w, "noor", { type: "private", name: "Plans", members: [user("john")] });
  const town = await open(w, "noor", { type: "public", name: "Town square" });
  expect(secret.ok && town.ok).toBe(true);

  const forSara = await list._handler(w.ctx("sara"), { organizationId: ORG });
  expect(forSara.map((c) => c._id)).toEqual([town.channelId]);
  expect(forSara[0].member).toBeNull();
  const forJohn = await list._handler(w.ctx("john"), { organizationId: ORG });
  expect(new Set(forJohn.map((c) => c._id))).toEqual(new Set([secret.channelId, town.channelId]));
  expect(forJohn.find((c) => c._id === secret.channelId).member.power).toBe(10);
  // Not a member of the org: nothing at all.
  expect(await list._handler(w.ctx("nobody"), { organizationId: ORG })).toEqual([]);
});

test("anyone in the org joins a public channel as a participant", async () => {
  const w = world();
  const town = await open(w, "noor", { type: "public", name: "Town square" });
  expect(w.member(town.channelId, user("noor")).power).toBe(100);
  await join._handler(w.ctx("sara"), { channelId: town.channelId });
  expect(w.member(town.channelId, user("sara")).power).toBe(10);
  const last = w.events(town.channelId).at(-1);
  expect(last).toMatchObject({ type: "channel.member", senderId: user("sara"), senderKind: "user", attrs: { targetId: user("sara"), reason: "join" } });
  // A private channel cannot be joined, and is not found for an outsider.
  const secret = await open(w, "noor", { type: "private", name: "Plans" });
  await expect(join._handler(w.ctx("sara"), { channelId: secret.channelId })).rejects.toThrow("Channel not found");
});

test("a public channel needs a name, and a direct one names who it is with", async () => {
  const w = world();
  await expect(open(w, "noor", { type: "public" })).rejects.toThrow("Give the channel a name");
  await expect(open(w, "noor", { type: "direct" })).rejects.toThrow("Name who the direct channel is with");
});

test("an agent that opened a private channel holds power 10, and its remove is rejected", async () => {
  const w = world();
  const opened = await openForAgent(w, "nora", { type: "private", name: "Lunch", members: [agent("jules"), user("sara")] });
  expect(opened.ok).toBe(true);
  expect(w.member(opened.channelId, agent("nora")).power).toBe(10);
  expect(w.member(opened.channelId, user("sara")).power).toBe(10);
  await expect(removeMember(w.ctx(null), { id: agent("nora"), kind: "agent" }, opened.channelId, user("sara"))).rejects.toThrow(
    "Mates cannot remove members",
  );
  // Least of all the owners watching it.
  await expect(removeMember(w.ctx(null), { id: agent("nora"), kind: "agent" }, opened.channelId, user("john"))).rejects.toThrow(
    "Mates cannot remove members",
  );
  expect(w.member(opened.channelId, user("sara"))).not.toBeNull();
});

test("an agent's direct channel adds both owners as observers and records the 1:1 conversation", async () => {
  const w = world();
  const opened = await openForAgent(w, "nora", { type: "direct", members: [agent("jules")], originConversationId: "mate_nora" });
  expect(opened).toMatchObject({ ok: true, addressed: [agent("jules")] });
  const channel = await w.ctx(null).db.get(opened.channelId);
  expect(channel).toMatchObject({
    type: "direct",
    originConversationId: "mate_nora",
    createdBy: agent("nora"),
    chargeTo: user("noor"),
  });
  expect(channel.name).toBeUndefined();
  expect(w.member(opened.channelId, user("noor")).power).toBe(0);
  expect(w.member(opened.channelId, user("john")).power).toBe(0);
  expect(w.member(opened.channelId, agent("jules")).power).toBe(10);
  // Every membership change is an event, sent by the agent that opened it.
  const joins = w.events(opened.channelId).filter((e) => e.type === "channel.member");
  expect(joins.map((e) => e.attrs.targetId)).toEqual([agent("nora"), agent("jules"), user("noor"), user("john")]);
  expect(joins.every((e) => e.senderId === agent("nora") && e.senderKind === "agent")).toBe(true);
  // A wake for a direct message goes to the other agent, never to the sender.
  const said = await appendMessage(w.ctx(null), opened.channelId, { id: agent("jules"), kind: "agent" }, "Free at 3pm", { hop: 1, budgetEventId: "e1" });
  expect(said).toMatchObject({ human: false, hop: 1, budgetEventId: "e1", addressed: [agent("nora")] });
});

test("in a direct channel a message that mentions members wakes only the agents it mentions", async () => {
  const w = world();
  const opened = await openForAgent(w, "nora", { type: "direct", members: [agent("jules"), agent("nell")] });
  const toJules = await post._handler(w.ctx("noor"), { channelId: opened.channelId, body: "@Jules just you, please" });
  expect(toJules.addressed).toEqual([agent("jules")]);
  // Mentioning only a person wakes no agent.
  const toJohn = await post._handler(w.ctx("noor"), { channelId: opened.channelId, body: "@john have a look" });
  expect(toJohn.mentions).toEqual([user("john")]);
  expect(toJohn.addressed).toEqual([]);
  // A mate naming only itself is a message that mentions no one else.
  const self = await appendMessage(w.ctx(null), opened.channelId, { id: agent("jules"), kind: "agent" }, "@Jules here, free at 3pm", { hop: 1, budgetEventId: "e1" });
  expect(new Set(self.addressed)).toEqual(new Set([agent("nora"), agent("nell")]));
});

test("a member reads from their join on: a share at seq 5 is hidden from someone who joined at seq 8", async () => {
  const w = world();
  const town = await open(w, "noor", { type: "public", name: "Town square" }); // seq 1
  for (const body of ["two", "three", "four"]) await post._handler(w.ctx("noor"), { channelId: town.channelId, body });
  const share = await appendEvent(w.ctx(null), town.channelId, { id: agent("nora"), kind: "agent" }, {
    type: "channel.share",
    attrs: { scope: "google-calendar", level: "free_busy", targetId: user("noor") },
  });
  expect(share.seq).toBe(5);
  for (const body of ["six", "seven"]) await post._handler(w.ctx("noor"), { channelId: town.channelId, body });
  await join._handler(w.ctx("sara"), { channelId: town.channelId });
  expect(w.member(town.channelId, user("sara")).historyFromSeq).toBe(8);

  const page = await read._handler(w.ctx("sara"), { channelId: town.channelId });
  expect(page.events.map((e) => e.seq)).toEqual([8]);
  // Asking for older events changes nothing.
  expect((await read._handler(w.ctx("sara"), { channelId: town.channelId, after: 0 })).events.map((e) => e.seq)).toEqual([8]);
  // The creator, from seq 1, sees it all, a page at a time.
  const first = await read._handler(w.ctx("noor"), { channelId: town.channelId, limit: 3 });
  expect(first.events.map((e) => e.seq)).toEqual([1, 2, 3]);
  const next = await read._handler(w.ctx("noor"), { channelId: town.channelId, after: first.lastSeq, limit: 3 });
  expect(next.events.map((e) => e.seq)).toEqual([4, 5, 6]);
});

test("newest reads the latest page, still from the member's join, and says whether more lies before it", async () => {
  const w = world();
  const town = await open(w, "noor", { type: "public", name: "Town square" }); // seq 1
  for (const body of ["two", "three", "four", "five"]) await post._handler(w.ctx("noor"), { channelId: town.channelId, body });
  await join._handler(w.ctx("sara"), { channelId: town.channelId }); // seq 6
  for (const body of ["seven", "eight"]) await post._handler(w.ctx("noor"), { channelId: town.channelId, body });

  const tail = await read._handler(w.ctx("noor"), { channelId: town.channelId, newest: true, limit: 3 });
  expect(tail.events.map((e) => e.seq)).toEqual([6, 7, 8]);
  expect(tail).toMatchObject({ lastSeq: 8, earlier: true });
  const all = await read._handler(w.ctx("noor"), { channelId: town.channelId, newest: true, limit: 50 });
  expect(all.events.map((e) => e.seq)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  expect(all.earlier).toBe(false);
  // Sara joined at seq 6: the latest page never reaches below it.
  const hers = await read._handler(w.ctx("sara"), { channelId: town.channelId, newest: true, limit: 50 });
  expect(hers.events.map((e) => e.seq)).toEqual([6, 7, 8]);
  expect(hers.earlier).toBe(false);
  // Without it, a page still runs oldest first, and says nothing of earlier.
  const first = await read._handler(w.ctx("noor"), { channelId: town.channelId, limit: 3 });
  expect(first.events.map((e) => e.seq)).toEqual([1, 2, 3]);
  expect(first.earlier).toBeUndefined();
});

test("members and a public channel's row carry each member's face: a mate's look, a person's picture", async () => {
  const w = world();
  Object.assign(w.b.tables.mates.find((m) => m._id === "mate_jules"), { color: "#3a7", texture: "glass", shape: "koala" });
  Object.assign(w.b.tables.users.find((u) => u._id === "user_john"), { imageUrl: "https://img.test/john.png" });
  const opened = await openForAgent(w, "nora", { type: "direct", members: [agent("jules")] });
  const rows = await members._handler(w.ctx("john"), { channelId: opened.channelId });
  expect(rows.find((m) => m.principalId === agent("jules"))).toMatchObject({ name: "Jules", look: { color: "#3a7", texture: "glass", shape: "koala" } });
  expect(rows.find((m) => m.principalId === agent("nora"))).toMatchObject({ name: "Nora", look: { shape: shapeOf({ _id: "mate_nora" }) } });
  expect(rows.find((m) => m.principalId === user("john"))).toMatchObject({ name: "John", imageUrl: "https://img.test/john.png" });
  expect(rows.find((m) => m.principalId === user("noor")).imageUrl).toBeUndefined();

  const town = await open(w, "noor", { type: "public", name: "Town square" });
  for (const who of ["john", "sara", "ada"]) await join._handler(w.ctx(who), { channelId: town.channelId });
  const listed = await list._handler(w.ctx("sara"), { organizationId: ORG });
  const row = listed.find((c) => c._id === town.channelId);
  // At most three faces, in join order.
  expect(row.faces.map((f) => f.principalId)).toEqual([user("noor"), user("john"), user("sara")]);
  expect(row.faces[1]).toMatchObject({ kind: "user", name: "John", imageUrl: "https://img.test/john.png" });
  expect(listed.find((c) => c._id === opened.channelId)?.faces ?? []).toEqual([]);
});

test("members marks the reader, and a direct channel lists who else is in it", async () => {
  const w = world();
  const opened = await openForAgent(w, "nora", { type: "direct", members: [agent("jules")] });
  const forNoor = await members._handler(w.ctx("noor"), { channelId: opened.channelId });
  expect(forNoor.filter((m) => m.you).map((m) => m.principalId)).toEqual([user("noor")]);
  // A mate says whose it is, to the reader: Noor's own, John's for Noor.
  expect(forNoor.find((m) => m.principalId === agent("nora"))).toMatchObject({ ownerName: "Noor", ownerIsYou: true });
  expect(forNoor.find((m) => m.principalId === agent("jules"))).toMatchObject({ ownerName: "John", ownerIsYou: false });
  expect(forNoor.find((m) => m.principalId === user("noor")).ownerName).toBeUndefined();
  const forJohn = await members._handler(w.ctx("john"), { channelId: opened.channelId });
  expect(forJohn.find((m) => m.principalId === agent("jules")).ownerIsYou).toBe(true);
  const listed = (await list._handler(w.ctx("noor"), { organizationId: ORG })).find((c) => c._id === opened.channelId);
  expect(new Set(listed.others)).toEqual(new Set(["Nora", "Jules", "John"]));
  expect(listed.member.power).toBe(0);
  const town = await open(w, "noor", { type: "public", name: "Town square" });
  expect((await list._handler(w.ctx("noor"), { organizationId: ORG })).find((c) => c._id === town.channelId).others).toEqual([]);
});

test("an observer who posts becomes a participant, and the message starts a new budget at hop 0", async () => {
  const w = world();
  const opened = await openForAgent(w, "nora", { type: "direct", members: [agent("jules")] });
  const said = await post._handler(w.ctx("john"), { channelId: opened.channelId, body: "Jules, keep it short" });
  expect(w.member(opened.channelId, user("john")).power).toBe(10);
  expect(said).toMatchObject({ human: true, hop: 0, budgetEventId: said.eventId, sender: { id: user("john"), kind: "user" } });
  // Direct, and no one mentioned: every agent is addressed.
  expect(new Set(said.addressed)).toEqual(new Set([agent("nora"), agent("jules")]));
  const [promotion, message] = w.events(opened.channelId).slice(-2);
  expect(promotion).toMatchObject({ type: "channel.member", attrs: { targetId: user("john"), reason: "power:10" } });
  expect(message).toMatchObject({ type: "channel.message", body: "Jules, keep it short", attrs: { hop: 0 } });
});

test("mentions are members, and only mentioned agents are addressed outside a direct channel", async () => {
  const w = world();
  const room = await open(w, "noor", { type: "private", name: "Plans", members: [agent("nora"), agent("jules"), user("john")] });
  const said = await post._handler(w.ctx("noor"), { channelId: room.channelId, body: "@Jules can you check, and @john too? @Sage not here" });
  expect(new Set(said.mentions)).toEqual(new Set([agent("jules"), user("john")]));
  expect(said.addressed).toEqual([agent("jules")]);
  expect(w.events(room.channelId).at(-1).attrs.mentions).toEqual(said.mentions);
  const quiet = await post._handler(w.ctx("noor"), { channelId: room.channelId, body: "no one in particular" });
  expect(quiet.addressed).toEqual([]);
});

test("an agent cannot invite; a user can, and the mate's owner comes in as an observer", async () => {
  const w = world();
  const room = await open(w, "noor", { type: "private", name: "Plans", members: [agent("nora")] });
  await expect(inviteMember(w.ctx(null), { id: agent("nora"), kind: "agent" }, room.channelId, user("sara"))).rejects.toThrow("Mates cannot invite");
  expect(await invite._handler(w.ctx("noor"), { channelId: room.channelId, principalId: agent("jules") })).toEqual({ ok: true });
  expect(w.member(room.channelId, agent("jules")).power).toBe(10);
  expect(w.member(room.channelId, user("john")).power).toBe(0);
  const types = w.events(room.channelId).slice(-3).map((e) => [e.type, e.attrs.targetId]);
  expect(types).toEqual([
    ["channel.invite", agent("jules")],
    ["channel.member", agent("jules")],
    ["channel.member", user("john")],
  ]);
  // An observer has no invite power until they post.
  await expect(invite._handler(w.ctx("john"), { channelId: room.channelId, principalId: user("sara") })).rejects.toThrow("Post in the channel first");
});

test("a rejected invite writes directory.denied with no channelId", async () => {
  const w = world();
  const room = await open(w, "noor", { type: "private", name: "Plans" });
  const refused = await invite._handler(w.ctx("noor"), { channelId: room.channelId, principalId: agent("sage") });
  expect(refused.ok).toBe(false);
  const denied = w.b.tables.mateChannelEvents.filter((e) => e.type === "directory.denied");
  expect(denied).toHaveLength(1);
  expect(denied[0]).toMatchObject({ seq: 0, senderId: user("noor"), attrs: { targetId: agent("sage"), reason: "invite" } });
  expect(denied[0].channelId).toBeUndefined();
  expect(w.member(room.channelId, agent("sage"))).toBeNull();
});

test("an agent is limited to 10 new channels a day", async () => {
  const w = world();
  for (let i = 0; i < LIMITS.CHANNELS_CREATED_PER_AGENT_PER_DAY; i++) {
    expect((await openForAgent(w, "nora", { type: "direct", members: [agent("jules")] })).ok).toBe(true);
  }
  await expect(openForAgent(w, "nora", { type: "direct", members: [agent("jules")] })).rejects.toThrow("Rate limit");
  // A day later the count starts again.
  for (const c of w.b.tables.mateChannels) c.createdAt -= 25 * 60 * 60 * 1000;
  expect((await openForAgent(w, "nora", { type: "direct", members: [agent("jules")] })).ok).toBe(true);
});

test("an agent is in at most 20 channels at once", async () => {
  const w = world();
  for (let i = 0; i < LIMITS.OPEN_CHANNELS_PER_AGENT; i++) {
    w.b.add("mateChannelMembers", {
      organizationId: ORG,
      channelId: `mateChannels:old${i}`,
      principalId: agent("nora"),
      kind: "agent",
      mateId: "mate_nora",
      power: 10,
      joinedAt: 0,
      historyFromSeq: 1,
    });
  }
  await expect(openForAgent(w, "nora", { type: "direct", members: [agent("jules")] })).rejects.toThrow("20 channels");
});

/** Put a mate in as many channels as it may be in at once. */
function fillChannels(w, mateId) {
  for (let i = 0; i < LIMITS.OPEN_CHANNELS_PER_AGENT; i++) {
    w.b.add("mateChannelMembers", {
      organizationId: ORG,
      channelId: `mateChannels:full${i}`,
      principalId: agent(mateId),
      kind: "agent",
      mateId: `mate_${mateId}`,
      power: 10,
      joinedAt: 0,
      historyFromSeq: 1,
    });
  }
}

test("a mate at the open cap cannot be invited into another channel", async () => {
  const w = world();
  const room = await open(w, "noor", { type: "private", name: "Plans" });
  fillChannels(w, "jules");
  await expect(invite._handler(w.ctx("noor"), { channelId: room.channelId, principalId: agent("jules") })).rejects.toThrow(
    "Limit: Jules is in 20 channels",
  );
  expect(w.member(room.channelId, agent("jules"))).toBeNull();
  expect(w.events(room.channelId).some((e) => e.type === "channel.invite")).toBe(false);
  // One under the cap, the invite goes through.
  w.b.tables.mateChannelMembers = w.b.tables.mateChannelMembers.filter((m) => m.channelId !== "mateChannels:full0");
  expect((await invite._handler(w.ctx("noor"), { channelId: room.channelId, principalId: agent("jules") })).ok).toBe(true);
});

test("a mate at the open cap cannot be named in a new channel, by a user or by a mate", async () => {
  const w = world();
  fillChannels(w, "jules");
  await expect(open(w, "noor", { type: "private", name: "Plans", members: [agent("jules")] })).rejects.toThrow(
    "Limit: Jules is in 20 channels",
  );
  await expect(openForAgent(w, "nora", { type: "direct", members: [agent("jules")] })).rejects.toThrow("Limit: Jules is in 20 channels");
  expect(w.b.tables.mateChannels ?? []).toHaveLength(0);
  expect(w.b.tables.mateChannelMembers.filter((m) => m.principalId !== agent("jules"))).toHaveLength(0);
});

test("an agent cannot open a public channel", async () => {
  const w = world();
  await expect(openForAgent(w, "nora", { type: "public", name: "Everyone" })).rejects.toThrow("Mates cannot open public channels");
  expect(w.b.tables.mateChannels ?? []).toHaveLength(0);
});

test("an unreachable member fails the whole open, audited without a channel and without saying whether it exists", async () => {
  const w = world();
  const hidden = await openForAgent(w, "nora", { type: "direct", members: [agent("jules"), agent("sage")] });
  const missing = await openForAgent(w, "nora", { type: "direct", members: [agentPrincipal(ORG, "mate_ghost")] });
  const elsewhere = await openForAgent(w, "nora", { type: "direct", members: [agentPrincipal("org_other", "mate_jules")] });
  for (const refused of [hidden, missing, elsewhere]) expect(refused.ok).toBe(false);
  expect(hidden.reason.replace(agent("sage"), "X")).toBe(missing.reason.replace(agentPrincipal(ORG, "mate_ghost"), "X"));
  expect(w.b.tables.mateChannels ?? []).toHaveLength(0);
  expect(w.b.tables.mateChannelMembers ?? []).toHaveLength(0);
  const denied = w.b.tables.mateChannelEvents;
  expect(denied.map((e) => e.type)).toEqual(["directory.denied", "directory.denied", "directory.denied"]);
  expect(denied.every((e) => e.channelId === undefined && e.senderId === agent("nora") && e.senderKind === "agent")).toBe(true);
  // A sibling is always reachable, whatever its level.
  expect((await openForAgent(w, "nora", { type: "direct", members: [agent("nell")] })).ok).toBe(true);
});

test("a user opening a channel is held to the same reach rules", async () => {
  const w = world();
  expect((await open(w, "noor", { type: "private", name: "Plans", members: [agent("sage")] })).ok).toBe(false);
  // A removed org member cannot be named either.
  await w.ctx(null).db.patch("memberships:ada", { status: "disabled" });
  expect((await open(w, "noor", { type: "private", name: "Plans", members: [user("ada")] })).ok).toBe(false);
  expect(w.b.tables.mateChannels ?? []).toHaveLength(0);
});

test("a non-member cannot read a private channel, its members, or post in it", async () => {
  const w = world();
  const room = await open(w, "noor", { type: "private", name: "Plans", members: [user("john")] });
  await expect(read._handler(w.ctx("sara"), { channelId: room.channelId })).rejects.toThrow("Channel not found");
  await expect(members._handler(w.ctx("sara"), { channelId: room.channelId })).rejects.toThrow("Channel not found");
  await expect(post._handler(w.ctx("sara"), { channelId: room.channelId, body: "hi" })).rejects.toThrow("Channel not found");
  // A public channel can be looked at, but read only once joined.
  const town = await open(w, "noor", { type: "public", name: "Town" });
  expect((await members._handler(w.ctx("sara"), { channelId: town.channelId })).map((m) => m.name)).toEqual(["Noor"]);
  await expect(read._handler(w.ctx("sara"), { channelId: town.channelId })).rejects.toThrow("not in this channel");
  await expect(post._handler(w.ctx("sara"), { channelId: town.channelId, body: "hi" })).rejects.toThrow("not in this channel");
});

test("a removed org member can no longer read or post", async () => {
  const w = world();
  const room = await open(w, "noor", { type: "private", name: "Plans", members: [user("john")] });
  await post._handler(w.ctx("john"), { channelId: room.channelId, body: "here" });
  await w.ctx(null).db.patch("memberships:john", { status: "disabled" });
  await expect(read._handler(w.ctx("john"), { channelId: room.channelId })).rejects.toThrow("Not authorized");
  await expect(post._handler(w.ctx("john"), { channelId: room.channelId, body: "still here?" })).rejects.toThrow("Not authorized");
  expect(await list._handler(w.ctx("john"), { organizationId: ORG })).toEqual([]);
});

test("who may remove whom", async () => {
  const w = world();
  const room = await open(w, "noor", { type: "private", name: "Plans", members: [user("john"), user("sara"), agent("jules")] });
  // A participant cannot remove another.
  await expect(remove._handler(w.ctx("sara"), { channelId: room.channelId, principalId: user("ada") })).rejects.toThrow("Not in this channel");
  await expect(remove._handler(w.ctx("sara"), { channelId: room.channelId, principalId: agent("jules") })).rejects.toThrow("cannot remove");
  // The channel's owner takes out a person whose mate is in it: the mate goes with them, first.
  const kicked = await open(w, "noor", { type: "private", name: "Kicked", members: [user("john"), agent("jules")] });
  await remove._handler(w.ctx("noor"), { channelId: kicked.channelId, principalId: user("john") });
  expect(w.member(kicked.channelId, user("john"))).toBeNull();
  expect(w.member(kicked.channelId, agent("jules"))).toBeNull();
  expect(w.events(kicked.channelId).slice(-2).map((e) => [e.attrs.targetId, e.attrs.reason])).toEqual([
    [agent("jules"), "remove"],
    [user("john"), "remove"],
  ]);
  // Who can mute it.
  await setMuted._handler(w.ctx("john"), { channelId: room.channelId, muted: true });
  expect(w.member(room.channelId, user("john")).mutedAt).toBeNumber();
  await setMuted._handler(w.ctx("john"), { channelId: room.channelId, muted: false });
  expect(w.member(room.channelId, user("john")).mutedAt).toBeUndefined();
  // An owner takes their own mate out, and may leave.
  await remove._handler(w.ctx("john"), { channelId: room.channelId, principalId: agent("jules") });
  await leave._handler(w.ctx("john"), { channelId: room.channelId });
  expect(w.member(room.channelId, user("john"))).toBeNull();
  // Leaving is never blocked by your own mate: it leaves with you, so no mate stays without its owner.
  const both = await open(w, "noor", { type: "private", name: "Both", members: [user("john"), agent("jules")] });
  await leave._handler(w.ctx("john"), { channelId: both.channelId });
  expect(w.member(both.channelId, user("john"))).toBeNull();
  expect(w.member(both.channelId, agent("jules"))).toBeNull();
  expect(w.events(both.channelId).slice(-2).map((e) => [e.attrs.targetId, e.attrs.reason])).toEqual([
    [agent("jules"), "remove"],
    [user("john"), "leave"],
  ]);
  // The channel's owner removes a participant; an org admin, who is not in it, can too.
  await remove._handler(w.ctx("noor"), { channelId: room.channelId, principalId: user("sara") });
  const reasons = w.events(room.channelId).slice(-3).map((e) => [e.attrs.targetId, e.attrs.reason, e.senderId]);
  expect(reasons).toEqual([
    [agent("jules"), "remove", user("john")],
    [user("john"), "leave", user("john")],
    [user("sara"), "remove", user("noor")],
  ]);
  const town = await open(w, "noor", { type: "public", name: "Town" });
  await join._handler(w.ctx("sara"), { channelId: town.channelId });
  await remove._handler(w.ctx("admin"), { channelId: town.channelId, principalId: user("sara") });
  expect(w.member(town.channelId, user("sara"))).toBeNull();
});

// --- Identity and audit ---

test("senderId and senderKind come from the caller, never from the input", async () => {
  const w = world();
  const room = await open(w, "noor", { type: "private", name: "Plans", members: [agent("nora")] });
  const said = await post._handler(w.ctx("noor"), {
    channelId: room.channelId,
    body: "hello",
    senderId: agent("nora"),
    senderKind: "agent",
  });
  const event = w.events(room.channelId).find((e) => e._id === said.eventId);
  expect(event).toMatchObject({ senderId: user("noor"), senderKind: "user" });
  // An agent's own message is the agent's: a mate never posts as a user.
  const reply = await appendMessage(w.ctx(null), room.channelId, { id: agent("nora"), kind: "agent" }, "hi Noor");
  expect(w.events(room.channelId).find((e) => e._id === reply.eventId)).toMatchObject({ senderId: agent("nora"), senderKind: "agent" });
  expect(reply.addressed).toEqual([]);
});

test("createForAgent needs the server secret", async () => {
  const w = world();
  await expect(
    createForAgent._handler(w.ctx(null), { secret: "nope", mateId: "mate_nora", type: "direct", purpose: "x", members: [agent("jules")] }),
  ).rejects.toThrow("Invalid server secret");
});

// --- Pure rules ---

test("mentions match ids and names, longest name first, at a word boundary", () => {
  const people = [
    { principalId: "a", name: "Ivy" },
    { principalId: "b", name: "Ivy Two" },
    { principalId: "c", name: "Bo" },
  ];
  expect(parseMentions("@ivy two, hi", people)).toEqual(["b"]);
  expect(parseMentions("@Ivy, hi", people)).toEqual(["a"]);
  expect(parseMentions("@Bob and @Bo.", people)).toEqual(["c"]);
  expect(parseMentions("mail me at x@bo", people)).toEqual([]);
  expect(parseMentions("@c please", people)).toEqual(["c"]);
  expect(parseMentions("no one", people)).toEqual([]);
});

test("the read window never reaches below a member's join", () => {
  expect(readWindow(8, {})).toEqual({ from: 8, limit: 50 });
  expect(readWindow(8, { after: 3 })).toEqual({ from: 8, limit: 50 });
  expect(readWindow(8, { after: 10, limit: 5000 })).toEqual({ from: 11, limit: 200 });
  expect(readWindow(1, { limit: 0 })).toEqual({ from: 1, limit: 1 });
});

test("remove needs power above the target's", () => {
  const by = { kind: "user", orgAdmin: false, ownsTarget: false };
  const target = { ownsAgentHere: false, self: false };
  expect(removeRefusal({ ...by, power: 50 }, { ...target, power: 10 })).toBeNull();
  expect(removeRefusal({ ...by, power: 50 }, { ...target, power: 50 })).not.toBeNull();
  expect(removeRefusal({ ...by, power: 10 }, { ...target, power: 0 })).not.toBeNull();
  expect(removeRefusal({ ...by, power: null, orgAdmin: true }, { ...target, power: 100 })).toBeNull();
});

test("whoever opened a channel, or an admin, can rename it and change what it is about; members see each change", async () => {
  const w = world();
  const room = await open(w, "noor", { type: "private", name: "Plans", members: [user("john")] });
  await update._handler(w.ctx("noor"), { channelId: room.channelId, name: "weekly-planning", purpose: "  Our week  " });
  const row = w.b.tables.mateChannels.find((c) => c._id === room.channelId);
  expect(row).toMatchObject({ name: "weekly-planning", purpose: "Our week" });
  const changes = w.events(room.channelId).filter((e) => e.type === "channel.policy");
  expect(changes.map((e) => e.attrs.reason)).toEqual(["renamed", "described"]);
  expect(changes[0].body).toBe("weekly-planning");

  // A participant cannot; an emptied purpose is removed.
  await expect(update._handler(w.ctx("john"), { channelId: room.channelId, name: "mine" })).rejects.toThrow("Only whoever opened the channel");
  await update._handler(w.ctx("noor"), { channelId: room.channelId, purpose: "" });
  expect(w.b.tables.mateChannels.find((c) => c._id === room.channelId).purpose).toBeUndefined();
  // An admin can, in a channel they can see (a public one here; a private one they are not in stays hidden).
  const town = await open(w, "noor", { type: "public", name: "town" });
  await update._handler(w.ctx("admin"), { channelId: town.channelId, name: "town-square" });
  expect(w.b.tables.mateChannels.find((c) => c._id === town.channelId).name).toBe("town-square");
  await expect(update._handler(w.ctx("admin"), { channelId: room.channelId, name: "x" })).rejects.toThrow("Channel not found");
  // Nothing changed writes nothing; a name cannot be emptied.
  const before = w.events(room.channelId).length;
  await update._handler(w.ctx("noor"), { channelId: room.channelId, name: "weekly-planning" });
  expect(w.events(room.channelId)).toHaveLength(before);
  await expect(update._handler(w.ctx("noor"), { channelId: room.channelId, name: "  " })).rejects.toThrow("Give the channel a name");

  // A direct channel can be named, and the name cleared again.
  const direct = await open(w, "noor", { type: "direct", members: [user("john")] });
  await update._handler(w.ctx("noor"), { channelId: direct.channelId, name: "noor-and-john" });
  expect(w.b.tables.mateChannels.find((c) => c._id === direct.channelId).name).toBe("noor-and-john");
  await update._handler(w.ctx("noor"), { channelId: direct.channelId, name: "" });
  expect(w.b.tables.mateChannels.find((c) => c._id === direct.channelId).name).toBeUndefined();
});

test("a channel your mate opened is yours to edit, though you only watch it", async () => {
  const w = world();
  const opened = await openForAgent(w, "nora", { type: "direct", members: [agent("jules")] });
  await update._handler(w.ctx("noor"), { channelId: opened.channelId, name: "finding-a-time" });
  expect(w.b.tables.mateChannels.find((c) => c._id === opened.channelId).name).toBe("finding-a-time");
  // John watches it too, for his mate, but did not open it.
  await expect(update._handler(w.ctx("john"), { channelId: opened.channelId, name: "mine" })).rejects.toThrow("Only whoever opened the channel");
});

test("channel names are kept the way Slack keeps them: lowercase, dashes, no symbols", async () => {
  const { channelSlug } = await import("../apps/web/convex/lib/mateRooms.ts");
  expect(channelSlug("Weekly Planning")).toBe("weekly-planning");
  expect(channelSlug("Live check (step 3)!")).toBe("live-check-step-3");
  expect(channelSlug("  --Q4  roadmap--  ")).toBe("q4-roadmap");
  expect(channelSlug("draft ", true)).toBe("draft-");
  const w = world();
  const room = await open(w, "noor", { type: "private", name: "Team Lunch!" });
  expect(w.b.tables.mateChannels.find((c) => c._id === room.channelId).name).toBe("team-lunch");
  await update._handler(w.ctx("noor"), { channelId: room.channelId, name: "Team Dinner" });
  expect(w.b.tables.mateChannels.find((c) => c._id === room.channelId).name).toBe("team-dinner");
});
