import { afterAll, beforeAll, expect, test } from "bun:test";
import { create, createForAgent, invite, markNotifyRead, notifiesForOwner, post, working } from "../apps/web/convex/mates/channels.ts";
import { openForAgent, postForAgent, readForAgent, reportBackForAgent, tellOwnerForAgent } from "../apps/web/convex/mates/channelAgents.ts";
import { wakeAddressed } from "../apps/web/convex/mates/channelWake.ts";
import { record, resolveOwner } from "../apps/web/convex/ai/flueCosts.ts";
import { LIMITS, agentPrincipal, userPrincipal } from "../apps/web/convex/lib/mateChannels.ts";
import { backend } from "./events-reads-db.mjs";
import { actionCtx, stubCheck } from "./mate-channel-action.mjs";

// Waking mates from the room service:
// who a post wakes, what stops a wake, the trusted context
// a wake carries, and who pays for the turn. Handlers run against the
// in-memory Convex; a wake is the delivery it schedules.

const ORG = "org_acme";
const PREFIX = { users: ["user_"], mates: ["mate_"], organizations: ["org_"], mateChannels: ["mateChannels:", "chan_"] };
const user = (id) => userPrincipal(ORG, `user_${id}`);
const agent = (id) => agentPrincipal(ORG, `mate_${id}`);

function world({ org = { plan: "enterprise" }, channels = [] } = {}) {
  const people = ["noor", "john", "sara", "ada", "kim"];
  const b = backend({
    organizations: [{ _id: ORG, name: "Acme", ...org }],
    mateChannels: channels,
    users: people.map((id) => ({ _id: `user_${id}`, clerkId: `clerk-${id}`, firstName: id[0].toUpperCase() + id.slice(1), email: `${id}@acme.test` })),
    memberships: people.map((id) => ({ _id: `memberships:${id}`, orgId: ORG, userId: `user_${id}`, role: "member", status: "active" })),
    mates: [
      // Org-findable, so other owners can open channels with her.
      { _id: "mate_nora", organizationId: ORG, ownerId: "user_noor", name: "Nora", instructions: "", discoverable: "org" },
      { _id: "mate_nell", organizationId: ORG, ownerId: "user_noor", name: "Nell", instructions: "" },
      { _id: "mate_jules", organizationId: ORG, ownerId: "user_john", name: "Jules", instructions: "", discoverable: "org" },
      { _id: "mate_jim", organizationId: ORG, ownerId: "user_john", name: "Jim", instructions: "", discoverable: "org" },
      { _id: "mate_sage", organizationId: ORG, ownerId: "user_sara", name: "Sage", instructions: "" },
      { _id: "mate_ada", organizationId: ORG, ownerId: "user_ada", name: "Adabot", instructions: "", discoverable: "org" },
      { _id: "mate_kim", organizationId: ORG, ownerId: "user_kim", name: "Kimbot", instructions: "", discoverable: "org" },
    ],
  });
  const ctx = (clerk) => {
    const execution = b.execution();
    return {
      ...execution,
      auth: { getUserIdentity: async () => (clerk ? { subject: `clerk-${clerk}` } : null) },
      db: { ...execution.db, normalizeId: (table, id) => (typeof id === "string" && (PREFIX[table] ?? [`${table}:`]).some((p) => id.startsWith(p)) ? id : null) },
    };
  };
  // A wake is a row in the outbox (mates/wakeOutbox.ts), what it sends to Flue.
  const wakes = () => (b.tables.mateWakeDeliveries ?? []).map(({ mateId, conversationId, signal, channel }) => ({ mateId, conversationId, signal, ...(channel ? { channel } : {}) }));
  const denied = () => (b.tables.mateChannelEvents ?? []).filter((e) => e.type === "dispatch.denied");
  const events = (channelId) => (b.tables.mateChannelEvents ?? []).filter((e) => e.channelId === channelId).sort((a, c) => a.seq - c.seq);
  return { b, ctx, wakes, denied, events };
}

let savedSecret;
// Every mate post here passes the output check (tests/mate-output-check.test.mjs holds one back).
let check;
beforeAll(() => {
  savedSecret = process.env.FLUE_AGENT_SECRET;
  process.env.FLUE_AGENT_SECRET = "glue";
  check = stubCheck({ held: false });
});
afterAll(() => {
  if (savedSecret === undefined) delete process.env.FLUE_AGENT_SECRET;
  else process.env.FLUE_AGENT_SECRET = savedSecret;
  check.restore();
});

const open = (w, who, opts) => create._handler(w.ctx(who), { organizationId: ORG, members: [], ...opts });
const say = (w, who, channelId, body) => post._handler(w.ctx(who), { channelId, body });
const agentSays = (w, mate, channelId, text, trusted = {}) =>
  postForAgent._handler(actionCtx(w.ctx), { secret: "glue", mateId: `mate_${mate}`, channelId, text, hop: 0, ...trusted });
const agentOpens = (w, mate, opts) =>
  openForAgent._handler(w.ctx(null), { secret: "glue", mateId: `mate_${mate}`, type: "direct", purpose: "Find a time", members: [], ...opts });

// --- Who is woken, with what ---

test("a person's post wakes the mates it addresses with trusted context, never the sender", async () => {
  const w = world();
  const room = await open(w, "noor", { type: "private", name: "Plans", members: [agent("jules"), agent("nora")] });
  const posted = await say(w, "noor", room.channelId, "@Jules is John free tomorrow?");
  expect(posted.wakes).toEqual([{ targetId: agent("jules"), woken: true, hop: 0 }]);
  const [wake] = w.wakes();
  expect(wake).toEqual({
    mateId: "mate_jules",
    conversationId: `ch:${room.channelId}:ag:mate_jules`,
    signal: {
      type: "channel.message",
      body: "@Jules is John free tomorrow?",
      attributes: {
        eventId: posted.eventId,
        seq: String(posted.seq),
        from: "Noor",
        fromKind: "user",
        channelId: room.channelId,
        requesterId: user("noor"),
        audience: "org_member",
        hop: "0",
        budgetEventId: posted.eventId,
      },
      idempotencyKey: `wake:${posted.eventId}:mate_jules`,
    },
    channel: { channelId: room.channelId, requesterId: user("noor"), audience: "org_member", chargeTo: user("noor"), budgetEventId: posted.eventId, hop: 0 },
  });

  // A mate's post: the sender is the mate the secret names, whatever else
  // the call carries, and it never wakes itself.
  const reply = await agentSays(w, "jules", room.channelId, "@Nora @Jules he is free at 3", { budgetEventId: posted.eventId, requesterId: user("sara"), audience: "owner", chargeTo: user("sara") });
  expect(reply.wakes.map((x) => x.targetId)).toEqual([agent("nora")]);
  const toNora = w.wakes()[1];
  expect(toNora.channel).toMatchObject({ requesterId: agent("jules"), audience: "org_member", chargeTo: user("noor") });
  expect(w.events(room.channelId).at(-1)).toMatchObject({ senderId: agent("jules"), senderKind: "agent" });
});

test("the audience is worked out at each wake from who is in the channel now", async () => {
  const w = world();
  const mine = await open(w, "noor", { type: "private", name: "Mine", members: [agent("nora"), agent("nell")] });
  await say(w, "noor", mine.channelId, "@Nora what is on my plate?");
  expect(w.wakes()[0].channel.audience).toBe("owner");
  await invite._handler(w.ctx("noor"), { channelId: mine.channelId, principalId: user("sara") });
  await say(w, "noor", mine.channelId, "@Nora and now?");
  expect(w.wakes()[1].channel.audience).toBe("org_member");
});

// --- The dispatch guard ---

test("an unreachable mate is not woken, and the refusal is a dispatch.denied event outside the channel", async () => {
  const w = world();
  const room = await open(w, "noor", { type: "private", name: "Plans", members: [agent("jules")] });
  const channel = await w.ctx(null).db.get(room.channelId);
  // Sara's mate is hers alone and is not in this channel.
  const outcomes = await wakeAddressed(w.ctx(null), {
    channel,
    sender: { id: user("noor"), kind: "user" },
    causeId: "ev_x",
    addressed: [agent("sage"), user("noor")],
    hop: 0,
    chain: false,
    signal: { type: "channel.message", body: "hi", attributes: {} },
  });
  expect(outcomes).toEqual([{ targetId: agent("sage"), woken: false, reason: "unreachable" }]);
  expect(w.denied()).toHaveLength(1);
  expect(w.denied()[0]).toMatchObject({ seq: 0, senderId: user("noor"), attrs: { targetId: agent("sage"), reason: "unreachable" } });
  expect(w.denied()[0].channelId).toBeUndefined();
  expect(w.wakes()).toEqual([]);

  // Once John leaves the org, his mate is reached by nobody.
  w.b.tables.memberships.find((m) => m.userId === "user_john").status = "removed";
  const posted = await say(w, "noor", room.channelId, "@Jules hello?");
  expect(posted.wakes).toEqual([{ targetId: agent("jules"), woken: false, reason: "unreachable" }]);
  expect(w.wakes()).toEqual([]);
});

test("the guard wakes mates already in the channel: one lowered to owner-only still hears it", async () => {
  const w = world();
  const room = await open(w, "noor", { type: "private", name: "Plans", members: [agent("jules"), agent("nora")] });
  const withNell = await open(w, "noor", { type: "direct", members: [agent("jules"), agent("nell")] });
  w.b.tables.mates.find((m) => m._id === "mate_jules").discoverable = "owner";
  const posted = await say(w, "noor", room.channelId, "@Jules @Nora still there?");
  expect(posted.wakes).toEqual([
    { targetId: agent("jules"), woken: true, hop: 0 },
    { targetId: agent("nora"), woken: true, hop: 0 },
  ]);
  // A reply from John's mate to Noor's owner-only Nell, also in the channel.
  const reply = await agentSays(w, "jules", withNell.channelId, "John is free at 3", { budgetEventId: posted.eventId });
  expect(reply.wakes).toEqual([{ targetId: agent("nell"), woken: true, hop: 0 }]);
});

test("the guard refuses a mate whose owner has left the org, and writes dispatch.denied", async () => {
  const w = world();
  const room = await open(w, "noor", { type: "private", name: "Plans", members: [agent("jules")] });
  w.b.tables.memberships.find((m) => m.userId === "user_john").status = "disabled";
  const posted = await say(w, "noor", room.channelId, "@Jules still there?");
  expect(posted.wakes).toEqual([{ targetId: agent("jules"), woken: false, reason: "unreachable" }]);
  expect(w.denied().at(-1).attrs).toMatchObject({ targetId: agent("jules"), reason: "unreachable" });
  expect(w.wakes()).toHaveLength(0);
});

// --- Who pays ---

test("a turn is paid by the person whose message woke it, not the channel's creator", async () => {
  const w = world();
  const room = await open(w, "noor", { type: "private", name: "Plans", members: [agent("jules"), user("sara")] });
  const posted = await say(w, "sara", room.channelId, "@Jules is John around?");
  expect(posted.wakes).toEqual([{ targetId: agent("jules"), woken: true, hop: 0 }]);
  expect(w.wakes().at(-1).channel.chargeTo).toBe(user("sara"));
  expect(w.b.tables.mateChannelWakes.at(-1).chargeTo).toBe(user("sara"));
  // An agent's reply on Sara's budget is still Sara's.
  const withNora = await open(w, "noor", { type: "direct", members: [agent("jules"), agent("nora")] });
  await agentSays(w, "jules", withNora.channelId, "free at 3", { budgetEventId: posted.eventId });
  expect(w.wakes().at(-1).channel.chargeTo).toBe(user("sara"));
});

test("the cost ledger books a channel turn to the payer of the mate's latest wake there", async () => {
  const w = world({
    channels: [{ _id: "chan_pay", organizationId: ORG, type: "private", createdBy: user("noor"), chargeTo: user("noor"), lastSeq: 0, createdAt: 1 }],
  });
  const wake = (chargeTo, createdAt) => ({ organizationId: ORG, channelId: "chan_pay", mateId: "mate_jules", causeId: `c${createdAt}`, hop: 0, chargeTo, idempotencyKey: `k${createdAt}`, createdAt });
  const db = w.ctx(null).db;
  await db.insert("mateChannelWakes", wake(user("noor"), 10));
  await db.insert("mateChannelWakes", wake(user("sara"), 20));
  expect((await resolveOwner(w.ctx(null), "ch:chan_pay:ag:mate_jules", "lead")).userId).toBe("user_sara");
});

test("a channel a mate opens from its 1:1 turn is paid by that mate's owner", async () => {
  const w = world();
  await agentOpens(w, "nora", { members: [agent("jules")], budgetEventId: "turn:mate_nora:sub_1" });
  expect(w.wakes().at(-1).channel.chargeTo).toBe(user("noor"));
});

// --- Turn budgets ---

test("one human message buys at most 8 agent turns; the ninth is dropped until a person posts", async () => {
  const w = world();
  const room = await open(w, "noor", { type: "direct", members: [agent("nora"), agent("jules")] });
  const first = await say(w, "noor", room.channelId, "Find us a time, you two.");
  expect(first.wakes.map((x) => x.targetId).sort()).toEqual([agent("jules"), agent("nora")]);
  const budget = { budgetEventId: first.eventId };
  // Six more turns: the two mates answer each other.
  let speaker = "jules";
  for (let turn = 3; turn <= LIMITS.AGENT_TURNS_PER_HUMAN_MESSAGE; turn++) {
    const r = await agentSays(w, speaker, room.channelId, `turn ${turn}`, budget);
    expect(r.woke).toBe(1);
    speaker = speaker === "jules" ? "nora" : "jules";
  }
  expect(w.wakes()).toHaveLength(LIMITS.AGENT_TURNS_PER_HUMAN_MESSAGE);
  const ninth = await agentSays(w, speaker, room.channelId, "turn 9", budget);
  expect(ninth.wakes).toEqual([{ targetId: agent(speaker === "jules" ? "nora" : "jules"), woken: false, reason: "turn_budget" }]);
  expect(w.denied().at(-1).attrs).toMatchObject({ reason: "turn_budget", budgetEventId: first.eventId });

  // A person posting starts a new budget.
  const again = await say(w, "noor", room.channelId, "Any luck?");
  expect(again.wakes.every((x) => x.woken)).toBe(true);
  expect(w.wakes().at(-1).channel.budgetEventId).toBe(again.eventId);
});

test("an observer who posts starts a new budget at hop 0", async () => {
  const w = world();
  // Nora opens with Jules; John watches his mate at power 0.
  const opened = await agentOpens(w, "nora", { members: [agent("jules")], budgetEventId: "turn:mate_nora:sub_1" });
  expect(opened.woke).toBe(1);
  const posted = await say(w, "john", opened.channelId, "Jules, tell her Thursday works.");
  expect(posted.human).toBe(true);
  expect(posted.budgetEventId).toBe(posted.eventId);
  expect(posted.wakes.map((x) => x.targetId).sort()).toEqual([agent("jules"), agent("nora")]);
  expect(w.wakes().slice(-2).every((x) => x.channel.budgetEventId === posted.eventId && x.channel.hop === 0 && x.channel.requesterId === user("john"))).toBe(true);
});

test("a channel opened from a 1:1 draws on that turn's budget, shared with every channel it opens", async () => {
  const w = world();
  const budgetEventId = "turn:mate_nora:sub_7";
  const one = await agentOpens(w, "nora", { members: [agent("jules")], budgetEventId });
  const two = await agentOpens(w, "nora", { members: [agent("ada")], budgetEventId });
  expect(one.woke + two.woke).toBe(2);
  expect(w.wakes().map((x) => x.channel.budgetEventId)).toEqual([budgetEventId, budgetEventId]);
  // The opening wake comes from Nora, hop 0, and names her 1:1 as the origin.
  expect(w.wakes()[0]).toMatchObject({
    conversationId: `ch:${one.channelId}:ag:mate_jules`,
    signal: { type: "channel.opened", attributes: { requesterId: agent("nora"), fromKind: "agent" } },
    channel: { requesterId: agent("nora"), chargeTo: user("noor"), originConversationId: "mate_nora", hop: 0 },
  });
  // Six more turns across both channels spend the rest.
  for (let i = 0; i < 3; i++) {
    expect((await agentSays(w, "jules", one.channelId, `j${i}`, { budgetEventId })).woke).toBe(1);
    expect((await agentSays(w, "nora", one.channelId, `n${i}`, { budgetEventId })).woke).toBe(1);
  }
  const over = await agentSays(w, "ada", two.channelId, "me too", { budgetEventId });
  expect(over.wakes).toEqual([{ targetId: agent("nora"), woken: false, reason: "turn_budget" }]);
});

test("a channel no human message started gets 10 agent turns an hour", async () => {
  const w = world();
  const opened = await agentOpens(w, "nora", { members: [agent("jules")] });
  expect(w.wakes()[0].channel.budgetEventId).toBeUndefined();
  let speaker = "jules";
  for (let turn = 2; turn <= LIMITS.AGENT_ONLY_TURNS_PER_CHANNEL_PER_HOUR; turn++) {
    expect((await agentSays(w, speaker, opened.channelId, `turn ${turn}`)).woke).toBe(1);
    speaker = speaker === "jules" ? "nora" : "jules";
  }
  const over = await agentSays(w, speaker, opened.channelId, "one more");
  expect(over.wakes[0]).toMatchObject({ woken: false, reason: "hourly_cap" });
  // An hour on, the channel may go again.
  for (const wake of w.b.tables.mateChannelWakes) wake.createdAt -= 61 * 60 * 1000;
  expect((await agentSays(w, speaker, opened.channelId, "later")).woke).toBe(1);
});

// --- The mention hop cap ---

test("a chain of mentions to mates not yet in the thread stops after 3 hops", async () => {
  const w = world();
  const room = await open(w, "noor", { type: "private", name: "Relay", members: [agent("nora"), agent("nell"), agent("jules"), agent("ada"), agent("kim")] });
  const start = await say(w, "noor", room.channelId, "@Nora please start");
  const budgetEventId = start.eventId;
  expect(start.wakes).toEqual([{ targetId: agent("nora"), woken: true, hop: 0 }]);
  const hop1 = await agentSays(w, "nora", room.channelId, "@Nell over to you", { hop: 0, budgetEventId });
  expect(hop1.wakes).toEqual([{ targetId: agent("nell"), woken: true, hop: 1 }]);
  // Answering a mate already in the thread is no further down the chain.
  const back = await agentSays(w, "nell", room.channelId, "@Nora on it", { hop: 1, budgetEventId });
  expect(back.wakes).toEqual([{ targetId: agent("nora"), woken: true, hop: 1 }]);
  const hop2 = await agentSays(w, "nell", room.channelId, "@Jules your turn", { hop: 1, budgetEventId });
  expect(hop2.wakes).toEqual([{ targetId: agent("jules"), woken: true, hop: 2 }]);
  const hop3 = await agentSays(w, "jules", room.channelId, "@Adabot yours", { hop: 2, budgetEventId });
  expect(hop3.wakes).toEqual([{ targetId: agent("ada"), woken: true, hop: 3 }]);
  const hop4 = await agentSays(w, "ada", room.channelId, "@Kimbot and yours", { hop: 3, budgetEventId });
  expect(hop4.wakes).toEqual([{ targetId: agent("kim"), woken: false, reason: "mention_hops" }]);
  expect(w.wakes().map((x) => x.channel.hop)).toEqual([0, 1, 1, 2, 3]);
});

// --- Who pays ---

test("a channel turn is charged to the channel's payer, not to the mate's owner", async () => {
  // A channel with a Convex-shaped id (no colon), so its conversation id parses.
  const w = world({
    channels: [{ _id: "chan_pay", organizationId: ORG, type: "direct", createdBy: agent("nora"), originConversationId: "mate_nora", chargeTo: user("noor"), lastSeq: 0, createdAt: 1 }],
  });
  const instanceId = "ch:chan_pay:ag:mate_jules";
  const owner = await resolveOwner(w.ctx(null), instanceId, "lead");
  expect(owner).toEqual({ ownerType: "organization", organizationId: ORG, userId: "user_noor", siteKey: "mates.turn", subjectType: "mate", subjectId: "mate_jules" });
  // The mate's 1:1 is still its owner's.
  expect((await resolveOwner(w.ctx(null), "mate_jules", "lead")).userId).toBe("user_john");
  // An id that names a mate the channel row does not back is billed to nobody.
  expect(await resolveOwner(w.ctx(null), "ch:chan_gone:ag:mate_jules", "lead")).toBeNull();
  expect(await resolveOwner(w.ctx(null), "ch:chan_pay:ag:mate_gone", "lead")).toBeNull();

  await record._handler(w.ctx(null), {
    secret: "glue",
    instanceId,
    turnId: "t1",
    agent: "lead",
    provider: "openrouter",
    model: "anthropic/claude-sonnet-4.6",
    usage: { input: 10, output: 5, totalTokens: 15, costUsd: 0.01, costIsProviderReported: true },
  });
  const [row] = w.b.tables.aiCostEvents;
  expect(row).toMatchObject({ userId: "user_noor", subjectType: "mate", subjectId: "mate_jules", correlationId: instanceId });
});


// --- Reading and reporting back ---

test("read_channel's page names every sender and kind, from the mate's join on", async () => {
  const w = world();
  const room = await open(w, "noor", { type: "private", name: "Plans", purpose: "Lunch", members: [agent("jules")] });
  await say(w, "noor", room.channelId, "@Jules lunch Friday?");
  await agentSays(w, "jules", room.channelId, "John is free at 1");
  const page = await readForAgent._handler(w.ctx(null), { secret: "glue", mateId: "mate_jules", channelId: room.channelId });
  expect(page).toMatchObject({ type: "private", name: "plans", purpose: "Lunch" });
  const said = page.events.filter((e) => e.type === "channel.message");
  expect(said).toEqual([
    { seq: said[0].seq, type: "channel.message", from: "Noor", fromKind: "user", text: "@Jules lunch Friday?", at: said[0].at },
    { seq: said[1].seq, type: "channel.message", from: "Jules", fromKind: "agent", you: true, text: "John is free at 1", at: said[1].at },
  ]);
  // Each line carries when it was said, so a catch-up can date it.
  expect(said.every((e) => typeof e.at === "number")).toBe(true);
  // A mate not in it reads nothing.
  await expect(readForAgent._handler(w.ctx(null), { secret: "glue", mateId: "mate_sage", channelId: room.channelId })).rejects.toThrow("You are not in this channel");
  await expect(readForAgent._handler(w.ctx(null), { secret: "nope", mateId: "mate_jules", channelId: room.channelId })).rejects.toThrow("Invalid server secret");
});

test("read_channel with a cursor returns the newest events past it and counts what it left out", async () => {
  const w = world();
  const room = await open(w, "noor", { type: "private", name: "Plans", members: [agent("jules")] });
  const first = await say(w, "noor", room.channelId, "@Jules one");
  await say(w, "noor", room.channelId, "two");
  await say(w, "noor", room.channelId, "three");
  const last = await say(w, "noor", room.channelId, "@Jules four");
  const read = (args) => readForAgent._handler(w.ctx(null), { secret: "glue", mateId: "mate_jules", channelId: room.channelId, ...args });
  // Past the first message: the other three, nothing left out.
  const since = await read({ after: first.seq });
  expect(since.events.map((e) => e.text)).toEqual(["two", "three", "@Jules four"]);
  expect(since.omitted).toBe(0);
  // Capped at one: the newest, and the two between left out.
  const capped = await read({ after: first.seq, limit: 1 });
  expect(capped.events.map((e) => e.text)).toEqual(["@Jules four"]);
  expect(capped.omitted).toBe(2);
  // A cursor before the mate's join reads from its join, not before it.
  const fromStart = await read({ after: 0 });
  expect(fromStart.omitted).toBe(0);
  expect(fromStart.lastSeq).toBe(last.seq);
  // Up to date: nothing.
  expect((await read({ after: last.seq })).events).toEqual([]);
});

test("only the opener reports back, which wakes its 1:1 with no channel context", async () => {
  const w = world();
  const budgetEventId = "turn:mate_nora:sub_3";
  const opened = await agentOpens(w, "nora", { members: [agent("jules")], budgetEventId });
  await expect(
    reportBackForAgent._handler(w.ctx(null), { secret: "glue", mateId: "mate_jules", channelId: opened.channelId, summary: "I'm free" }),
  ).rejects.toThrow("Only the mate that opened this channel");

  const reported = await reportBackForAgent._handler(w.ctx(null), { secret: "glue", mateId: "mate_nora", channelId: opened.channelId, summary: "John is free 3-4 tomorrow.", budgetEventId });
  expect(reported.woke).toBe(true);
  expect(w.events(opened.channelId).at(-1)).toMatchObject({ type: "channel.report", senderId: agent("nora"), body: "John is free 3-4 tomorrow." });
  const toOneToOne = w.wakes().at(-1);
  expect(toOneToOne).toEqual({
    mateId: "mate_nora",
    conversationId: "mate_nora",
    signal: {
      type: "channel.report",
      body: "John is free 3-4 tomorrow.",
      attributes: { channelId: opened.channelId, seq: String(reported.seq), budgetEventId },
      idempotencyKey: `report:${reported.eventId}`,
    },
  });

  // A channel a person opened has no 1:1 to report to.
  const byPerson = await open(w, "noor", { type: "private", name: "Plans", members: [agent("nora")] });
  await expect(
    reportBackForAgent._handler(w.ctx(null), { secret: "glue", mateId: "mate_nora", channelId: byPerson.channelId, summary: "x" }),
  ).rejects.toThrow("Only the mate that opened this channel");
  // Nor does one opened by the older createForAgent with no origin.
  const noOrigin = await createForAgent._handler(w.ctx(null), { secret: "glue", mateId: "mate_nora", type: "direct", purpose: "x", members: [agent("jules")] });
  await expect(
    reportBackForAgent._handler(w.ctx(null), { secret: "glue", mateId: "mate_nora", channelId: noOrigin.channelId, summary: "x" }),
  ).rejects.toThrow("Only the mate that opened this channel");
});

test("a channel opened with an unreachable member is refused and wakes no one", async () => {
  const w = world();
  const refused = await agentOpens(w, "nora", { members: [agent("sage")] });
  expect(refused.ok).toBe(false);
  expect(w.wakes()).toEqual([]);
  expect((w.b.tables.mateChannels ?? []).length).toBe(0);
});

test("a woken mate shows as at work until it answers, and not after", async () => {
  const w = world();
  const room = await open(w, "noor", { type: "private", name: "Plans", members: [agent("jules"), agent("nora")] });
  expect(await working._handler(w.ctx("noor"), { channelId: room.channelId })).toEqual([]);
  const posted = await say(w, "noor", room.channelId, "@Jules are you there?");
  const atWork = await working._handler(w.ctx("noor"), { channelId: room.channelId });
  expect(atWork.map((m) => m.principalId)).toEqual([agent("jules")]);
  await agentSays(w, "jules", room.channelId, "Here", { budgetEventId: posted.eventId });
  expect(await working._handler(w.ctx("noor"), { channelId: room.channelId })).toEqual([]);
});

test("a direct channel a mate already has with the same members is continued, not opened again", async () => {
  const w = world();
  const first = await agentOpens(w, "nora", { members: [agent("jules")], purpose: "Is John free tomorrow?", budgetEventId: "turn:mate_nora:sub_1" });
  expect(first.ok).toBe(true);
  expect(first.reused).toBeUndefined();
  const again = await agentOpens(w, "nora", { members: [agent("jules")], purpose: "And Thursday?", budgetEventId: "turn:mate_nora:sub_2" });
  expect(again).toMatchObject({ ok: true, channelId: first.channelId, reused: true, woke: 1, members: [agent("jules")] });
  // The purpose is a message in that channel, from the mate, and Jules is woken by it with the new turn's budget.
  const messages = w.events(first.channelId).filter((e) => e.type === "channel.message");
  expect(messages.map((e) => e.body)).toEqual(["And Thursday?"]);
  expect(messages[0].senderId).toBe(agent("nora"));
  const wake = w.wakes().at(-1);
  expect(wake).toMatchObject({ mateId: "mate_jules", conversationId: `ch:${first.channelId}:ag:mate_jules`, signal: { type: "channel.message", body: "And Thursday?" } });
  expect(wake.channel.budgetEventId).toBe("turn:mate_nora:sub_2");
  expect((w.b.tables.mateChannels ?? []).filter((c) => c.type === "direct")).toHaveLength(1);
  // Other members, or another type, are a channel of their own.
  const wider = await agentOpens(w, "nora", { members: [agent("jules"), agent("sage")], purpose: "All three of us" });
  expect(wider.channelId).not.toBe(first.channelId);
  expect(wider.reused).toBeUndefined();
  // A direct channel another mate opened from its own 1:1 is not Nora's to continue.
  const julesOpens = await agentOpens(w, "jules", { members: [agent("nora")], purpose: "From my side", budgetEventId: "turn:mate_jules:sub_1" });
  expect(julesOpens.channelId).not.toBe(first.channelId);
  expect(julesOpens.reused).toBeUndefined();
});

test("after the opener reports back, agent posts wake only who they mention, until a person posts", async () => {
  const w = world();
  const opened = await agentOpens(w, "nora", { members: [agent("jules")], purpose: "Is John free tomorrow?", budgetEventId: "turn:mate_nora:sub_1" });
  // Jules answers, which wakes Nora (a direct channel addresses every mate).
  expect((await agentSays(w, "jules", opened.channelId, "John is free 3-4.")).wakes).toEqual([{ targetId: agent("nora"), woken: true, hop: 0 }]);
  await reportBackForAgent._handler(w.ctx(null), { secret: "glue", mateId: "mate_nora", channelId: opened.channelId, summary: "John is free 3-4 tomorrow.", budgetEventId: "turn:mate_nora:sub_1" });
  // Thanks and acknowledgements wake nobody now.
  expect((await agentSays(w, "jules", opened.channelId, "Glad to help.")).wakes).toEqual([]);
  expect((await agentSays(w, "nora", opened.channelId, "Thanks, all done.")).wakes).toEqual([]);
  // A mention still does.
  expect((await agentSays(w, "nora", opened.channelId, "@Jules one more: Friday?")).wakes).toEqual([{ targetId: agent("jules"), woken: true, hop: 0 }]);
  // A person posting reopens the channel: every mate is addressed again.
  const human = await say(w, "john", opened.channelId, "Actually, make it 4.");
  expect(human.wakes.map((x) => x.targetId).sort()).toEqual([agent("jules"), agent("nora")]);
  expect((await agentSays(w, "jules", opened.channelId, "Noted, 4 it is.")).wakes).toEqual([{ targetId: agent("nora"), woken: true, hop: 0 }]);
});

// --- Reaching the owner (tell_owner) ---

const tell = (w, mate, channelId, message, extra = {}) =>
  tellOwnerForAgent._handler(w.ctx(null), { secret: "glue", mateId: `mate_${mate}`, channelId, message, requesterId: agent("nora"), budgetEventId: "turn:mate_nora:sub_1", ...extra });
const needsJohn = (w) => notifiesForOwner._handler(w.ctx("john"), { organizationId: ORG });

test("any mate carries a word to its owner's 1:1, with who asked and the channel in the signal, and the event in the channel", async () => {
  const w = world();
  const opened = await agentOpens(w, "nora", { members: [agent("jules")], purpose: "Can John review the deck by Friday?", budgetEventId: "turn:mate_nora:sub_1" });
  // Jules is John's mate and not the opener: report_back is not hers, tell_owner is.
  const told = await tell(w, "jules", opened.channelId, "Nora asks whether you can review the deck by Friday.");
  expect(told).toMatchObject({ status: "told", woke: true });
  expect(w.events(opened.channelId).at(-1)).toMatchObject({
    _id: told.eventId,
    type: "channel.notify",
    senderId: agent("jules"),
    body: "Nora asks whether you can review the deck by Friday.",
    attrs: { targetId: user("john"), budgetEventId: "turn:mate_nora:sub_1" },
  });
  expect(w.wakes().at(-1)).toEqual({
    mateId: "mate_jules",
    conversationId: "mate_jules",
    signal: {
      type: "channel.notify",
      body: "Nora asks whether you can review the deck by Friday.",
      attributes: { from: "Nora", requesterId: agent("nora"), channelId: opened.channelId, seq: String(told.seq), budgetEventId: "turn:mate_nora:sub_1" },
      idempotencyKey: `notify:${told.eventId}`,
    },
  });
  // Nobody in the channel was woken by it: the word went to the 1:1 only.
  expect(w.wakes().filter((x) => x.conversationId !== "mate_jules")).toHaveLength(1);

  // John sees it in the bell, naming the channel by who else is in it (the owners watch it too).
  expect(await needsJohn(w)).toEqual([
    expect.objectContaining({ eventId: told.eventId, channelId: opened.channelId, channelTitle: "Nora, Noor, John", channelType: "direct", mateId: "mate_jules", mateName: "Jules", body: "Nora asks whether you can review the deck by Friday." }),
  ]);
  // Noor is not asked anything.
  expect(await notifiesForOwner._handler(w.ctx("noor"), { organizationId: ORG })).toEqual([]);

  // A mate not in the channel, or a requester from elsewhere, carries nothing.
  await expect(tell(w, "nell", opened.channelId, "x")).rejects.toThrow("not in this channel");
  await expect(tell(w, "jules", opened.channelId, "x", { requesterId: "casuro:org_other:user:u1" })).rejects.toThrow("Unknown requester");
});

test("opening a mate notice marks it read without answering it", async () => {
  const w = world();
  const opened = await agentOpens(w, "nora", { members: [agent("jules")], budgetEventId: "turn:mate_nora:sub_1" });
  const told = await tell(w, "jules", opened.channelId, "Can you review this?");
  const args = { eventId: told.eventId, mateId: "mate_jules" };
  expect(await needsJohn(w)).toHaveLength(1);
  await expect(markNotifyRead._handler(w.ctx("noor"), args)).rejects.toThrow("Mate not found");
  expect(await needsJohn(w)).toHaveLength(1);

  await markNotifyRead._handler(w.ctx("john"), args);
  expect(await needsJohn(w)).toEqual([]);
  expect((await tell(w, "jules", opened.channelId, "Again?")).status).toBe("open");
  const row = w.b.tables.mateChannelMembers.find((m) => m.channelId === opened.channelId && m.principalId === agent("jules"));
  expect(row.notifiedOwnerAt).toBeDefined();
  expect(row.notifiedOwnerReadAt).toBeDefined();

  row.notifiedOwnerAt -= 61 * 60 * 1000;
  expect((await tell(w, "jules", opened.channelId, "One more question?")).status).toBe("told");
  expect(row.notifiedOwnerReadAt).toBeUndefined();
  expect(await needsJohn(w)).toHaveLength(1);
});

test("one word at a time: the next is refused until the owner answers, in the channel or through the mate's own turn", async () => {
  const w = world();
  // Two of John's mates, so an answer one brings is seen to clear the other's word too.
  const opened = await agentOpens(w, "nora", { members: [agent("jules"), agent("jim")], budgetEventId: "turn:mate_nora:sub_1" });
  expect((await tell(w, "jules", opened.channelId, "Friday?")).status).toBe("told");
  const again = await tell(w, "jules", opened.channelId, "Friday??");
  expect(again.status).toBe("open");
  expect(w.wakes().filter((x) => x.signal.type === "channel.notify")).toHaveLength(1);
  expect(w.events(opened.channelId).filter((e) => e.type === "channel.notify")).toHaveLength(1);

  // Jules posting from a channel turn (a requester behind it) is not an answer.
  await agentSays(w, "jules", opened.channelId, "I have asked John.", { requesterId: agent("nora"), budgetEventId: "turn:mate_nora:sub_1" });
  expect((await tell(w, "jules", opened.channelId, "Friday?")).status).toBe("open");
  expect(await needsJohn(w)).toHaveLength(1);

  // John answers Jules in their conversation; her post from that turn (post_in_channel: no requester, the turn's budget) carries it and clears the word.
  await agentSays(w, "jules", opened.channelId, "John says Friday works.", { budgetEventId: "turn:mate_jules:sub_4" });
  expect(await needsJohn(w)).toEqual([]);
  expect((await tell(w, "jules", opened.channelId, "And the time?")).status).toBe("told");

  // Whichever of John's mates brings the answer clears all of them: his second mate's word too.
  expect((await tell(w, "jim", opened.channelId, "Jim here: which deck?")).status).toBe("told");
  expect(await needsJohn(w)).toHaveLength(2);
  await agentSays(w, "jules", opened.channelId, "The Q3 one.", { budgetEventId: "turn:mate_jules:sub_5" });
  expect(await needsJohn(w)).toEqual([]);
  expect((await tell(w, "jules", opened.channelId, "Where?")).status).toBe("told");

  // Or John answers in the channel himself.
  expect(await needsJohn(w)).toHaveLength(1);
  await say(w, "john", opened.channelId, "Ten in the morning.");
  expect(await needsJohn(w)).toEqual([]);
  expect((await tell(w, "jules", opened.channelId, "Where?")).status).toBe("told");

  // Someone else posting answers nothing of John's.
  await say(w, "noor", opened.channelId, "Thanks!");
  expect(await needsJohn(w)).toHaveLength(1);
  expect((await tell(w, "jules", opened.channelId, "Where??")).status).toBe("open");

  // An hour on, the mate may ask again.
  const row = w.b.tables.mateChannelMembers.find((m) => m.channelId === opened.channelId && m.principalId === agent("jules"));
  row.notifiedOwnerAt -= 61 * 60 * 1000;
  expect((await tell(w, "jules", opened.channelId, "Where?")).status).toBe("told");
});

