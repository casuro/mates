import { afterAll, beforeAll, expect, test } from "bun:test";
import { create, invite, post } from "../apps/web/convex/mates/channels.ts";
import { postForAgent } from "../apps/web/convex/mates/channelAgents.ts";
import {
  answerForAgent,
  askBackForAgent,
  askOwnerForAgent,
  askPersonForAgent,
  askFromOneToOne,
  declineForAgent,
  failNoOutcomeForAgent,
  replyForAgent,
  sweep,
  timeout,
  forMate,
} from "../apps/web/convex/mates/requests.ts";
import { settle } from "../apps/web/convex/mates/wakeOutbox.ts";
import { REQUEST_LIMITS, canMove, dueAt, onTimeout, routePost } from "../apps/web/convex/lib/mateRequests.ts";
import { outcomeOf, pickReceiving, receiving, setReceiving } from "../apps/web/convex/mates/requests.ts";
import { agentPrincipal, userPrincipal } from "../apps/web/convex/lib/mateChannels.ts";
import { backend } from "./events-reads-db.mjs";
import { actionCtx, stubCheck } from "./mate-channel-action.mjs";

// Requests and the router: the lane of
// every message, a request's states and timers, where its answer goes,
// groups and requests inside requests, and that every request ends. Handlers
// run against the in-memory Convex; a wake is a row in the outbox.

const ORG = "org_acme";
const user = (id) => userPrincipal(ORG, `user_${id}`);
const agent = (id) => agentPrincipal(ORG, `mate_${id}`);
const SECRET = "glue";

function world({ routing = "requests", calendar = false } = {}) {
  const people = ["noor", "john", "vera", "sara"];
  const b = backend({
    organizations: [{ _id: ORG, name: "Acme", plan: "enterprise", ...(routing ? { mateRouting: routing } : {}) }],
    users: people.map((id) => ({ _id: `user_${id}`, clerkId: `clerk-${id}`, firstName: id[0].toUpperCase() + id.slice(1), email: `${id}@acme.test` })),
    memberships: people.map((id) => ({ _id: `memberships:${id}`, orgId: ORG, userId: `user_${id}`, role: "member", status: "active" })),
    mates: [
      { _id: "mate_nora", organizationId: ORG, ownerId: "user_noor", name: "Nora", instructions: "", discoverable: "org", _creationTime: 1 },
      // John's mates: Jules takes his requests; neither is findable by the org.
      { _id: "mate_jim", organizationId: ORG, ownerId: "user_john", name: "Jim", instructions: "", _creationTime: 1 },
      { _id: "mate_jules", organizationId: ORG, ownerId: "user_john", name: "Jules", instructions: "", receivesRequests: true, _creationTime: 2 },
      { _id: "mate_ralph", organizationId: ORG, ownerId: "user_vera", name: "Ralph", instructions: "", discoverable: "org", _creationTime: 1 },
      { _id: "mate_sage", organizationId: ORG, ownerId: "user_sara", name: "Sage", instructions: "", discoverable: "org", _creationTime: 1 },
    ],
    // With John's calendar connected, what Jules posts for others is checked against its level.
    matePlugins: calendar ? [{ organizationId: ORG, ownerId: "user_john", pluginId: "google-calendar", status: "added", addedAt: 1 }] : [],
  });
  const ctx = (clerk) => {
    const execution = b.execution();
    return {
      ...execution,
      auth: { getUserIdentity: async () => (clerk ? { subject: `clerk-${clerk}` } : null) },
      db: {
        ...execution.db,
        normalizeId: (table, id) =>
          typeof id === "string" && (id.startsWith(`${table}:`) || (table === "users" && id.startsWith("user_")) || (table === "mates" && id.startsWith("mate_")) || (table === "organizations" && id.startsWith("org_")))
            ? id
            : null,
      },
    };
  };
  const requests = () => b.tables.mateRequests ?? [];
  const req = (id) => requests().find((r) => r._id === id);
  const wakes = () => b.tables.mateWakeDeliveries ?? [];
  const events = (channelId, type) => (b.tables.mateChannelEvents ?? []).filter((e) => e.channelId === channelId && (!type || e.type === type)).sort((a, c) => a.seq - c.seq);
  return { b, ctx, requests, req, wakes, events };
}

let check;
let saved;
beforeAll(() => {
  saved = process.env.FLUE_AGENT_SECRET;
  process.env.FLUE_AGENT_SECRET = SECRET;
  check = stubCheck({ held: false });
});
afterAll(() => {
  if (saved === undefined) delete process.env.FLUE_AGENT_SECRET;
  else process.env.FLUE_AGENT_SECRET = saved;
  check.restore();
});

// John's team room: three people and their mates.
async function teamRoom(w) {
  const room = await create._handler(w.ctx("noor"), {
    organizationId: ORG,
    type: "private",
    name: "team",
    members: [user("john"), user("vera"), agent("nora"), agent("ralph")],
  });
  // John brings his own Jules in: a person may invite their mates.
  await invite._handler(w.ctx("john"), { channelId: room.channelId, principalId: agent("jules") });
  return room.channelId;
}
const say = (w, who, channelId, body) => post._handler(w.ctx(who), { channelId, body });
// Answers, questions back and declines are actions (they pass the output check first); the rest are mutations.
const ACTIONS = new Set([answerForAgent, askBackForAgent, declineForAgent]);
const outcome = (fn, w, mate, requestId, args) =>
  fn._handler(ACTIONS.has(fn) ? actionCtx(w.ctx) : w.ctx(null), { secret: SECRET, mateId: `mate_${mate}`, requestId, ...args });
const delivered = async (w, requestId) => {
  for (const row of w.wakes().filter((r) => r.signal.attributes.requestId === requestId && r.status === "pending")) {
    await settle._handler(w.ctx(null), { deliveryId: row._id, outcome: "delivered" });
  }
};
const fire = (w, requestId) => timeout._handler(w.ctx(null), { requestId, due: w.req(requestId).dueAt });

// ---- the router, pure ----

const members = [
  { principalId: user("noor"), kind: "user" },
  { principalId: user("john"), kind: "user" },
  { principalId: agent("nora"), kind: "agent", ownerId: user("noor") },
  { principalId: agent("jules"), kind: "agent", ownerId: user("john") },
  { principalId: agent("ralph"), kind: "agent", ownerId: user("vera") },
];
const base = { channelType: "private", members, open: [] };

test("the router picks one lane by the message's structure alone", () => {
  // 4: a mention of mates is a request to each.
  expect(routePost({ ...base, sender: { id: user("noor"), kind: "user" }, mentions: [agent("jules"), agent("ralph")] })).toEqual({
    lane: "request",
    kind: "new",
    targets: [agent("jules"), agent("ralph")],
    notify: [],
  });
  // 6: a person named, no mate: a post they are told about.
  expect(routePost({ ...base, sender: { id: user("noor"), kind: "user" }, mentions: [user("john")] })).toEqual({ lane: "post", notify: [user("john")] });
  // 7: a person tagging nobody: the feed.
  expect(routePost({ ...base, sender: { id: user("noor"), kind: "user" }, mentions: [] })).toEqual({ lane: "post", notify: [] });
  // 8: a mate tagging nobody wakes nobody.
  expect(routePost({ ...base, sender: { id: agent("nora"), kind: "agent" }, mentions: [] })).toEqual({ lane: "none" });
  // 5: a person in a direct channel asks every mate there.
  expect(routePost({ ...base, channelType: "direct", members: members.slice(2, 4).concat(members[0]), sender: { id: user("noor"), kind: "user" }, mentions: [] })).toEqual({
    lane: "request",
    kind: "new",
    targets: [agent("nora"), agent("jules")],
    notify: [],
  });
  // 1: the room service's own message starts nothing.
  expect(routePost({ ...base, sender: { id: agent("jules"), kind: "agent" }, mentions: [agent("ralph")], closing: true })).toEqual({ lane: "request", kind: "close" });
  // A mate never asks itself.
  expect(routePost({ ...base, sender: { id: agent("jules"), kind: "agent" }, mentions: [agent("jules")] })).toEqual({ lane: "none" });
});

test("replies join the request they belong to: the owner it waits on, then the asker", () => {
  const waitingOnJohn = { id: "r1", askerId: user("noor"), targetId: agent("jules"), targetOwnerId: user("john"), state: "input_required", waitingOn: "owner", createdAt: 1 };
  // 2: John, untagged or tagging Jules, answers it.
  expect(routePost({ ...base, open: [waitingOnJohn], sender: { id: user("john"), kind: "user" }, mentions: [] })).toEqual({ lane: "request", kind: "owner_reply", requestId: "r1" });
  expect(routePost({ ...base, open: [waitingOnJohn], sender: { id: user("john"), kind: "user" }, mentions: [agent("jules")] })).toEqual({ lane: "request", kind: "owner_reply", requestId: "r1" });
  // John tagging another mate asks something new.
  expect(routePost({ ...base, open: [waitingOnJohn], sender: { id: user("john"), kind: "user" }, mentions: [agent("ralph")] }).kind).toBe("new");
  // 3: the asker, while it waits on them, or tagging its mate while it works.
  const waitingOnNoor = { ...waitingOnJohn, waitingOn: "asker" };
  expect(routePost({ ...base, open: [waitingOnNoor], sender: { id: user("noor"), kind: "user" }, mentions: [] })).toEqual({ lane: "request", kind: "asker_reply", requestId: "r1" });
  const working = { ...waitingOnJohn, state: "working", waitingOn: undefined };
  expect(routePost({ ...base, open: [working], sender: { id: user("noor"), kind: "user" }, mentions: [agent("jules")] })).toEqual({ lane: "request", kind: "asker_reply", requestId: "r1" });
  // Someone else's untagged words in the room are a post, whatever is open.
  expect(routePost({ ...base, open: [waitingOnJohn], sender: { id: user("noor"), kind: "user" }, mentions: [] })).toEqual({ lane: "post", notify: [] });
});

test("a request's states follow A2A: final states never move, and every open state is timed", () => {
  for (const final of ["completed", "rejected", "expired", "canceled", "failed"]) {
    for (const to of ["submitted", "working", "input_required", "completed", "failed"]) expect(canMove(final, to)).toBe(false);
    expect(dueAt(final, 0, false)).toBeNull();
  }
  expect(canMove("submitted", "completed")).toBe(true);
  expect(canMove("input_required", "expired")).toBe(true);
  expect(canMove("working", "expired")).toBe(false);
  expect(dueAt("working", 0, false)).toBe(REQUEST_LIMITS.STUCK_MS);
  expect(dueAt("input_required", 0, false)).toBe(REQUEST_LIMITS.REMIND_MS);
  expect(dueAt("input_required", 5, true, 0)).toBe(REQUEST_LIMITS.EXPIRE_MS);
  expect(onTimeout("working", false)).toEqual({ kind: "fail", reason: "stuck" });
  expect(onTimeout("input_required", false)).toEqual({ kind: "remind" });
  expect(onTimeout("input_required", true)).toEqual({ kind: "expire" });
});

// ---- the Juno scenario, in a room of three people ----

test("asked in the room: the mate asks its owner privately, the owner's answer returns, and the answer is posted", async () => {
  const w = world();
  const channelId = await teamRoom(w);
  const asked = await say(w, "noor", channelId, "@Jules when is John free for a 1:1 next week?");
  const [r] = w.requests();
  expect(r).toMatchObject({ state: "submitted", askerId: user("noor"), targetMateId: "mate_jules", targetUserId: "user_john", open: true });
  expect(asked.wakes).toEqual([{ targetId: agent("jules"), woken: true, hop: 0 }]);
  expect(w.events(channelId, "channel.message").at(-1).attrs).toMatchObject({ lane: "request", requestId: r._id });
  // The only mate woken is Jules, in the channel, with who asked.
  const [wake] = w.wakes();
  expect(wake).toMatchObject({ mateId: "mate_jules", conversationId: `ch:${channelId}:ag:mate_jules`, signal: { type: "request.new" } });
  expect(wake.signal.attributes).toMatchObject({ requestId: r._id, requesterId: user("noor") });

  await delivered(w, r._id);
  expect(w.req(r._id).state).toBe("working");

  await outcome(askOwnerForAgent, w, "jules", r._id, { question: "Which afternoon suits you, Friday or Monday?" });
  expect(w.req(r._id)).toMatchObject({ state: "input_required", waitingOn: "owner" });
  // The channel shows one line; the question goes to John's own chat with Jules.
  const line = w.events(channelId, "channel.request").at(-1);
  expect(line.body).toBe("Jules asked John");
  expect(JSON.stringify(w.events(channelId))).not.toContain("Friday or Monday");
  const toJohn = w.wakes().at(-1);
  expect(toJohn).toMatchObject({ mateId: "mate_jules", conversationId: "mate_jules", signal: { type: "request.ask_owner" } });
  expect(toJohn.signal.body).toContain("Friday or Monday");

  // John answers in the room, tagging nobody: it is his answer to Jules.
  await say(w, "john", channelId, "Friday 4:30 works");
  expect(w.req(r._id).state).toBe("working");
  expect(w.wakes().at(-1)).toMatchObject({ conversationId: `ch:${channelId}:ag:mate_jules`, signal: { type: "request.reply" } });

  // Vera's untagged remark is a post: no request, no wake.
  const before = w.wakes().length;
  await say(w, "vera", channelId, "Nice, I'll be in SF that week too");
  expect(w.wakes()).toHaveLength(before);
  expect(w.events(channelId, "channel.message").at(-1).attrs.lane).toBe("post");

  await outcome(answerForAgent, w, "jules", r._id, { answer: "John is free Friday Nov 27, 4:30-5:00 PT." });
  expect(w.req(r._id)).toMatchObject({ state: "completed", open: false, answer: "John is free Friday Nov 27, 4:30-5:00 PT." });
  expect(w.events(channelId, "channel.message").at(-1)).toMatchObject({ senderId: agent("jules"), body: "John is free Friday Nov 27, 4:30-5:00 PT." });
  // A person asked in the room, so the room is the answer: no other wake.
  expect(w.wakes()).toHaveLength(before);
  // Closed: another outcome is refused.
  await expect(outcome(answerForAgent, w, "jules", r._id, { answer: "again" })).rejects.toThrow("already closed");
});

test("asked from a 1:1: ask_person reaches a person whose mates nobody can find, and the answer comes back to that chat", async () => {
  const w = world();
  const sent = await askPersonForAgent._handler(w.ctx(null), { secret: SECRET, mateId: "mate_nora", person: "John", question: "When is John free for a 1:1?" });
  expect(sent).toMatchObject({ ok: true, person: "John", mate: "Jules" });
  const r = w.req(sent.requestId);
  expect(r).toMatchObject({ askerMateId: "mate_nora", returnTo: "mate_nora", targetMateId: "mate_jules" });
  // The question is in the direct channel between the two mates.
  expect(w.events(sent.channelId, "channel.message").at(-1)).toMatchObject({ senderId: agent("nora"), body: "When is John free for a 1:1?" });
  await outcome(answerForAgent, w, "jules", r._id, { answer: "Friday 4:30 PT" });
  const back = w.wakes().at(-1);
  expect(back).toMatchObject({ mateId: "mate_nora", conversationId: "mate_nora", signal: { type: "request.update" } });
  expect(back.signal.body).toContain("Friday 4:30 PT");
  // A second request reuses the channel.
  const again = await askPersonForAgent._handler(w.ctx(null), { secret: SECRET, mateId: "mate_nora", person: "john@acme.test", question: "And the week after?" });
  expect(again.channelId).toBe(sent.channelId);
  // Nobody by that name, or someone with no mate taking requests: said plainly.
  expect((await askPersonForAgent._handler(w.ctx(null), { secret: SECRET, mateId: "mate_nora", person: "Zed", question: "x" })).ok).toBe(false);
});

test("the owner answers in their own chat; a question back goes to the asker's chat and their reply resumes it", async () => {
  const w = world();
  const sent = await askPersonForAgent._handler(w.ctx(null), { secret: SECRET, mateId: "mate_nora", person: "John", question: "Lunch Thursday?" });
  await outcome(askOwnerForAgent, w, "jules", sent.requestId, { question: "Lunch with Noor Thursday?" });
  // Only Jules's own 1:1 (John's) may answer for John.
  await expect(replyForAgent._handler(w.ctx(null), { secret: SECRET, mateId: "mate_nora", requestId: sent.requestId, answer: "yes" })).rejects.toThrow("not waiting on you");
  await replyForAgent._handler(w.ctx(null), { secret: SECRET, mateId: "mate_jules", requestId: sent.requestId, answer: "Yes, 12:30" });
  expect(w.req(sent.requestId).state).toBe("working");
  await outcome(askBackForAgent, w, "jules", sent.requestId, { question: "Which place?" });
  expect(w.req(sent.requestId)).toMatchObject({ state: "input_required", waitingOn: "asker" });
  expect(w.wakes().at(-1)).toMatchObject({ conversationId: "mate_nora", signal: { type: "request.ask_back" } });
  await replyForAgent._handler(w.ctx(null), { secret: SECRET, mateId: "mate_nora", requestId: sent.requestId, answer: "The usual place" });
  expect(w.req(sent.requestId).state).toBe("working");
  await outcome(declineForAgent, w, "jules", sent.requestId, { reason: "John is out that day after all" });
  expect(w.req(sent.requestId)).toMatchObject({ state: "rejected", reason: "John is out that day after all" });
  expect(w.wakes().at(-1).signal.body).toContain("declined: John is out that day after all");
});

test("one ask to several mates returns once, with every answer, including who did not answer", async () => {
  const w = world();
  const channelId = await teamRoom(w);
  const channel = w.b.tables.mateChannels.find((c) => c._id === channelId);
  const nora = w.b.tables.mates.find((m) => m._id === "mate_nora");
  await askFromOneToOne(w.ctx(null), channel, nora, "When are your owners free on Friday?", [agent("jules"), agent("ralph")]);
  const [jules, ralph] = w.requests();
  expect(jules.groupId).toBe(ralph.groupId);
  await outcome(answerForAgent, w, "jules", jules._id, { answer: "John: 2-5pm" });
  // One answered, one open: nothing returns yet.
  expect(w.wakes().filter((r) => r.signal.type === "request.update")).toHaveLength(0);
  await fire(w, ralph._id);
  expect(w.req(ralph._id)).toMatchObject({ state: "failed", reason: "stuck" });
  const updates = w.wakes().filter((r) => r.signal.type === "request.update");
  expect(updates).toHaveLength(1);
  expect(updates[0].signal.body).toContain("John: 2-5pm");
  expect(updates[0].signal.body).toContain("Vera (via Ralph): could not be done (no response in time)");
});

test("a mate asking another mate to answer what it was asked: the parent waits, then resumes with the answer", async () => {
  const w = world();
  const channelId = await teamRoom(w);
  await say(w, "noor", channelId, "@Jules can John and Vera both do Friday?");
  const [parent] = w.requests();
  await postForAgent._handler(actionCtx(w.ctx), {
    secret: SECRET,
    mateId: "mate_jules",
    channelId,
    text: "@Ralph is Vera free Friday afternoon?",
    hop: 0,
    requesterId: user("noor"),
    requestId: parent._id,
  });
  const child = w.requests().find((r) => r._id !== parent._id);
  expect(child).toMatchObject({ parentId: parent._id, rootId: parent._id, depth: 1, askerId: agent("jules"), targetMateId: "mate_ralph" });
  expect(w.req(parent._id)).toMatchObject({ state: "input_required", waitingOn: "child" });
  await outcome(answerForAgent, w, "ralph", child._id, { answer: "Vera is free after 2" });
  expect(w.req(parent._id).state).toBe("working");
  const resumed = w.wakes().at(-1);
  expect(resumed).toMatchObject({ mateId: "mate_jules", signal: { type: "request.child" } });
  expect(resumed.signal.body).toContain("Vera is free after 2");
  // Closing the parent cancels nothing left open, and the child stays as it was.
  await outcome(answerForAgent, w, "jules", parent._id, { answer: "Both are free Friday after 2" });
  expect(w.req(child._id).state).toBe("completed");
});

test("every turn counts against the root: past the cap the request stops", async () => {
  const w = world();
  const channelId = await teamRoom(w);
  await say(w, "noor", channelId, "@Jules ping");
  const [r] = w.requests();
  for (let i = 1; i < REQUEST_LIMITS.TURN_CAP; i++) await say(w, "noor", channelId, "@Jules and?");
  expect(w.req(r._id).turns).toBe(REQUEST_LIMITS.TURN_CAP);
  expect(w.req(r._id).open).toBe(true);
  await say(w, "noor", channelId, "@Jules once more");
  expect(w.req(r._id)).toMatchObject({ state: "failed", reason: "turn_cap" });
});

test("a turn that ends without an outcome fails its request; a question waiting a day expires after one reminder", async () => {
  const w = world();
  const channelId = await teamRoom(w);
  await say(w, "noor", channelId, "@Jules hello?");
  const [r] = w.requests();
  await outcome(failNoOutcomeForAgent, w, "jules", r._id, {});
  expect(w.req(r._id)).toMatchObject({ state: "failed", reason: "no_outcome" });

  await say(w, "noor", channelId, "@Jules second try");
  const second = w.requests().at(-1);
  await outcome(askOwnerForAgent, w, "jules", second._id, { question: "Can you?" });
  // An outcome while it already waits is refused rather than lost.
  await expect(outcome(askOwnerForAgent, w, "jules", second._id, { question: "again" })).rejects.toThrow("already waiting");
  await fire(w, second._id);
  expect(w.req(second._id)).toMatchObject({ state: "input_required", reminded: true });
  expect(w.wakes().at(-1).signal.body).toContain("Reminder");
  await fire(w, second._id);
  expect(w.req(second._id)).toMatchObject({ state: "expired", open: false });
  // A stale timer does nothing.
  await timeout._handler(w.ctx(null), { requestId: second._id, due: 1 });
  expect(w.req(second._id).state).toBe("expired");
});

test("a lost timer is caught by the sweep", async () => {
  const w = world();
  const channelId = await teamRoom(w);
  await say(w, "noor", channelId, "@Jules hello?");
  const [r] = w.requests();
  Object.assign(w.req(r._id), { dueAt: Date.now() - 5 * 60_000 });
  expect(await sweep._handler(w.ctx(null), {})).toBe(1);
  expect(w.req(r._id)).toMatchObject({ state: "failed", reason: "stuck" });
});

test("in an organization still on mention wakes, the lane is recorded and nothing else changes", async () => {
  const w = world({ routing: null });
  const channelId = await teamRoom(w);
  const asked = await say(w, "noor", channelId, "@Jules when is John free?");
  expect(w.requests()).toHaveLength(0);
  expect(asked.wakes).toEqual([{ targetId: agent("jules"), woken: true, hop: 0 }]);
  expect(w.events(channelId, "channel.message").at(-1).attrs.lane).toBe("request");
  expect(w.wakes()[0].signal.type).toBe("channel.message");
});

// ---- every request ends ----

function rng(seed) {
  let s = seed;
  return () => ((s = (s * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
}

test("whatever happens, in any order, every request reaches a final state, is told once, and never moves after", async () => {
  for (let seed = 1; seed <= 25; seed++) {
    const random = rng(seed);
    const pick = (list) => list[Math.floor(random() * list.length)];
    const w = world();
    const channelId = await teamRoom(w);
    const mates = ["jules", "ralph", "sage"];
    for (let step = 0; step < 40; step++) {
      const open = w.requests().filter((r) => r.open);
      const r = open.length ? pick(open) : null;
      const target = r?.targetMateId.replace("mate_", "");
      const choice = random();
      try {
        if (!r || choice < 0.15) {
          const ask = await askPersonForAgent._handler(w.ctx(null), { secret: SECRET, mateId: "mate_nora", person: pick(["John", "Vera"]), question: `q${step}` });
          if (!ask.ok) await say(w, "noor", channelId, `@${pick(["Jules", "Ralph"])} q${step}`);
        } else if (choice < 0.3) await outcome(answerForAgent, w, target, r._id, { answer: `a${step}` });
        else if (choice < 0.4) await outcome(askOwnerForAgent, w, target, r._id, { question: `o${step}` });
        else if (choice < 0.5) await outcome(askBackForAgent, w, target, r._id, { question: `b${step}` });
        else if (choice < 0.6) await outcome(declineForAgent, w, target, r._id, { reason: `d${step}` });
        else if (choice < 0.7) await delivered(w, r._id);
        else if (choice < 0.8) await fire(w, r._id);
        else if (choice < 0.88 && r.waitingOn === "owner") await replyForAgent._handler(w.ctx(null), { secret: SECRET, mateId: r.targetMateId, requestId: r._id, answer: `y${step}` });
        else if (choice < 0.94 && r.waitingOn === "asker" && r.askerMateId) await replyForAgent._handler(w.ctx(null), { secret: SECRET, mateId: r.askerMateId, requestId: r._id, answer: `z${step}` });
        else await postForAgent._handler(actionCtx(w.ctx), { secret: SECRET, mateId: r.targetMateId, channelId: r.channelId, text: `@${pick(mates.filter((m) => m !== target)).replace(/^./, (c) => c.toUpperCase())} help`, hop: 0, requesterId: r.askerId, requestId: r._id });
      } catch (error) {
        // Refusals of a move a request cannot make are expected; anything else is a bug.
        if (!/already closed|already waiting|not waiting|No such request|not in this channel|Not done|Write|Say/.test(String(error?.message ?? error))) throw error;
      }
    }
    // Time passes: every open request's timer fires until none is open.
    for (let round = 0; round < 6 && w.requests().some((r) => r.open); round++) {
      for (const r of w.requests().filter((x) => x.open)) await fire(w, r._id);
    }
    expect(w.requests().filter((r) => r.open)).toEqual([]);
    for (const r of w.requests()) {
      // Never moved after its final state.
      const moves = (w.b.tables.mateChannelEvents ?? []).filter((e) => e.type === "channel.request" && e.attrs?.requestId === r._id);
      const finalAt = moves.findIndex((e) => ["completed", "rejected", "expired", "canceled", "failed"].includes(e.attrs.state));
      expect(finalAt).toBe(moves.length - 1);
      // A request asked from a 1:1, and not part of another, was returned exactly once.
      if (r.returnTo && !r.parentId) {
        expect(r.returnedAt).toBeDefined();
        const key = `req-return:${r.groupId ?? r._id}`;
        expect(w.wakes().filter((d) => d.idempotencyKey === key)).toHaveLength(1);
      }
    }
  }
});

// ---- from review of PR 711 ----

test("an answer passes the same output check as a post: held text closes nothing and is never posted", async () => {
  const w = world({ calendar: true });
  const channelId = await teamRoom(w);
  await say(w, "noor", channelId, "@Jules what is John doing tomorrow?");
  const [r] = w.requests();
  const posted = w.events(channelId, "channel.message").length;
  check.restore();
  check = stubCheck({ held: true, found: ["titles"] });
  try {
    const held = await outcome(answerForAgent, w, "jules", r._id, { answer: "Board prep with Cass at 9" });
    expect(held.status).toBe("held");
    expect(w.req(r._id).open).toBe(true);
    expect(w.events(channelId, "channel.message")).toHaveLength(posted);
    expect(w.events(channelId, "channel.share").at(-1).attrs.reason).toBe("output_check");
  } finally {
    check.restore();
    check = stubCheck({ held: false });
  }
  await outcome(answerForAgent, w, "jules", r._id, { answer: "John is busy 9-10 and free after" });
  expect(w.req(r._id).state).toBe("completed");
});

test("a parent never waits on children that failed as they were opened", async () => {
  const w = world();
  const channelId = await teamRoom(w);
  await say(w, "noor", channelId, "@Jules can Vera do Friday?");
  const [parent] = w.requests();
  Object.assign(w.req(parent._id), { turns: REQUEST_LIMITS.TURN_CAP });
  await postForAgent._handler(actionCtx(w.ctx), { secret: SECRET, mateId: "mate_jules", channelId, text: "@Ralph is Vera free Friday?", hop: 0, requesterId: user("noor"), requestId: parent._id });
  const child = w.requests().find((r) => r.parentId === parent._id);
  expect(child).toMatchObject({ state: "failed", reason: "turn_cap" });
  // Out of turns, the parent stops too, rather than waiting a day on nothing.
  expect(w.req(parent._id)).toMatchObject({ state: "failed", reason: "turn_cap" });
});

test("a mention that could not start a request says why, and only a real wake counts as one", () => {
  expect(outcomeOf("t", { ok: true, requestId: "r", woke: true })).toEqual({ targetId: "t", woken: true, hop: 0 });
  expect(outcomeOf("t", { ok: true, requestId: "r", woke: false, refusal: "credits" })).toEqual({ targetId: "t", woken: false, reason: "credits" });
  expect(outcomeOf("t", { ok: false, reason: "Too many", refusal: "hourly_cap" })).toEqual({ targetId: "t", woken: false, reason: "hourly_cap" });
});

test("an answer is news for the rest of the room, never for whoever asked or the answering mate's owner", async () => {
  const w = world();
  const channelId = await teamRoom(w);
  await say(w, "noor", channelId, "@Jules is John in SF next week?");
  const [r] = w.requests();
  const before = (w.b.tables.mateFeedItems ?? []).length;
  await outcome(answerForAgent, w, "jules", r._id, { answer: "Yes, Tuesday to Thursday" });
  const items = (w.b.tables.mateFeedItems ?? []).slice(before);
  expect(items).toHaveLength(1);
  expect(items[0]).toMatchObject({ body: "Yes, Tuesday to Thursday", exclude: [user("noor"), user("john")] });
});

test("ask_person is off until the organization routes by requests", async () => {
  const w = world({ routing: null });
  const sent = await askPersonForAgent._handler(w.ctx(null), { secret: SECRET, mateId: "mate_nora", person: "John", question: "Free Friday?" });
  expect(sent.ok).toBe(false);
  expect(sent.reason).toContain("not on for this organization");
  expect(w.requests()).toHaveLength(0);
});

// ---- which mate takes a person's requests ----

test("requests go to the pinned mate, else the mate its owner was last with, else their oldest", () => {
  const m = (id, fields = {}) => ({ _id: id, _creationTime: 1, ...fields });
  const kommander = m("kommander", { _creationTime: 1 });
  const cmo = m("cmo", { _creationTime: 5, ownerSeenAt: 900 });
  const sherlock = m("sherlock", { _creationTime: 3, ownerSeenAt: 400 });
  // The oldest mate is not the default once any has been used: the one last used is.
  expect(pickReceiving([kommander, cmo, sherlock])._id).toBe("cmo");
  // Nobody used yet: the oldest.
  expect(pickReceiving([m("b", { _creationTime: 2 }), m("a", { _creationTime: 1 })])._id).toBe("a");
  // A pin wins over use; a mate turned off is never chosen.
  expect(pickReceiving([kommander, cmo, { ...sherlock, receivesRequests: true }])._id).toBe("sherlock");
  expect(pickReceiving([kommander, { ...cmo, receivesRequests: false }, sherlock])._id).toBe("sherlock");
  expect(pickReceiving([{ ...kommander, receivesRequests: false }])).toBeNull();
  // A delivery to a mate (lastMessageAt) is not its owner using it: being asked once does not make it the default.
  expect(pickReceiving([{ ...kommander, lastMessageAt: 9999 }, cmo])._id).toBe("cmo");
});

test("an owner pins one mate at a time, turns one off, or leaves it automatic; ask_person follows", async () => {
  const w = world();
  const mate = (id) => w.b.tables.mates.find((x) => x._id === id);
  // John's Jules is pinned in this world; he pins Jim instead.
  await setReceiving._handler(w.ctx("john"), { mateId: "mate_jim", mode: "always" });
  expect(mate("mate_jim").receivesRequests).toBe(true);
  expect(mate("mate_jules").receivesRequests).toBeUndefined();
  expect(await receiving._handler(w.ctx("john"), { mateId: "mate_jules" })).toEqual({ mode: "auto", now: { mateId: "mate_jim", name: "Jim", pinned: true } });
  let sent = await askPersonForAgent._handler(w.ctx(null), { secret: SECRET, mateId: "mate_nora", person: "John", question: "Free Friday?" });
  expect(sent.mate).toBe("Jim");
  // Back to automatic: the one John was last with.
  await setReceiving._handler(w.ctx("john"), { mateId: "mate_jim", mode: "auto" });
  Object.assign(mate("mate_jules"), { ownerSeenAt: Date.now() });
  sent = await askPersonForAgent._handler(w.ctx(null), { secret: SECRET, mateId: "mate_nora", person: "John", question: "And Monday?" });
  expect(sent.mate).toBe("Jules");
  // Both off: nobody takes them, and the asker is told.
  await setReceiving._handler(w.ctx("john"), { mateId: "mate_jim", mode: "never" });
  await setReceiving._handler(w.ctx("john"), { mateId: "mate_jules", mode: "never" });
  sent = await askPersonForAgent._handler(w.ctx(null), { secret: SECRET, mateId: "mate_nora", person: "John", question: "Tuesday?" });
  expect(sent).toMatchObject({ ok: false });
  expect(sent.reason).toContain("no mate taking requests");
  // Only the owner may change it.
  await expect(setReceiving._handler(w.ctx("noor"), { mateId: "mate_jim", mode: "always" })).rejects.toThrow("Not authorized");
});

test("a mate taken out of a channel fails what it was asked there, and whoever asked is told", async () => {
  const w = world();
  const sent = await askPersonForAgent._handler(w.ctx(null), { secret: SECRET, mateId: "mate_nora", person: "John", question: "Free Friday?" });
  const { remove } = await import("../apps/web/convex/mates/channels.ts");
  await remove._handler(w.ctx("john"), { channelId: sent.channelId, principalId: agent("jules") });
  expect(w.req(sent.requestId)).toMatchObject({ state: "failed", reason: "left", open: false });
  expect(w.wakes().at(-1)).toMatchObject({ mateId: "mate_nora", signal: { type: "request.update" } });
  expect(w.wakes().at(-1).signal.body).toContain("taken out of the channel");
});

// ---- who comes in, who is taken out, and deleting a channel -----------------------

const inChannel = (w, channelId) => (w.b.tables.mateChannelMembers ?? []).filter((m) => m.channelId === channelId).map((m) => m.principalId).sort();

test("opened with their mates, each person comes with the mate that takes their requests", async () => {
  const w = world();
  const { create, invite } = await import("../apps/web/convex/mates/channels.ts");
  const withMates = await create._handler(w.ctx("noor"), { organizationId: ORG, type: "private", name: "plans", members: [user("john")], withMates: true });
  // Noor's own mate comes with him. Jules is John's pinned mate, and not findable by the org: it still comes, as it would for a request.
  expect(inChannel(w, withMates.channelId)).toEqual([agent("jules"), agent("nora"), user("john"), user("noor")].sort());
  const alone = await create._handler(w.ctx("noor"), { organizationId: ORG, type: "private", name: "people", members: [user("john")] });
  expect(inChannel(w, alone.channelId)).toEqual([user("john"), user("noor")].sort());
  // The same on an invite, and a mate asked for by name ignores it.
  await invite._handler(w.ctx("noor"), { channelId: alone.channelId, principalId: user("vera"), withMate: true });
  await invite._handler(w.ctx("noor"), { channelId: alone.channelId, principalId: agent("sage"), withMate: true });
  expect(inChannel(w, alone.channelId)).toEqual([agent("ralph"), agent("sage"), user("john"), user("noor"), user("sara"), user("vera")].sort());
});

test("a person taken out takes their mates with them, and only whoever runs the channel may", async () => {
  const w = world();
  const { create, remove } = await import("../apps/web/convex/mates/channels.ts");
  const { channelId } = await create._handler(w.ctx("noor"), { organizationId: ORG, type: "private", name: "plans", members: [user("john"), user("vera")], withMates: true });
  await remove._handler(w.ctx("noor"), { channelId, principalId: agent("nora") });
  await expect(remove._handler(w.ctx("vera"), { channelId, principalId: user("john") })).rejects.toThrow("cannot remove");
  expect(inChannel(w, channelId)).toContain(agent("jules"));
  await remove._handler(w.ctx("noor"), { channelId, principalId: user("john") });
  expect(inChannel(w, channelId)).toEqual([agent("ralph"), user("noor"), user("vera")].sort());
});

test("deleting a channel takes everyone out, cancels what was asked in it, and keeps its events", async () => {
  const w = world();
  const { create, destroy, list, read, join } = await import("../apps/web/convex/mates/channels.ts");
  const { channelId } = await create._handler(w.ctx("noor"), { organizationId: ORG, type: "public", name: "plans", members: [user("john"), agent("nora")], withMates: true });
  await post._handler(w.ctx("noor"), { channelId, body: `@${agent("jules")} is John free Friday?` });
  const open = w.requests().find((r) => r.channelId === channelId && r.open);
  expect(open).toBeTruthy();
  await expect(destroy._handler(w.ctx("john"), { channelId })).rejects.toThrow("can delete it");
  await destroy._handler(w.ctx("noor"), { channelId });
  expect(inChannel(w, channelId)).toEqual([]);
  expect(w.req(open._id)).toMatchObject({ state: "canceled", reason: "channel_deleted", open: false });
  // Gone for everyone, public or not; what happened in it is still on record.
  expect((await list._handler(w.ctx("vera"), { organizationId: ORG })).map((c) => c._id)).not.toContain(channelId);
  await expect(read._handler(w.ctx("noor"), { channelId })).rejects.toThrow();
  await expect(join._handler(w.ctx("vera"), { channelId })).rejects.toThrow();
  expect(w.events(channelId, "channel.policy").at(-1)).toMatchObject({ attrs: { reason: "deleted" } });
  expect(w.events(channelId, "channel.message").length).toBe(1);
});

test("an org admin may delete a channel and take out its owner", async () => {
  const w = world();
  const { create, destroy, remove, list } = await import("../apps/web/convex/mates/channels.ts");
  w.b.tables.memberships.find((m) => m.userId === "user_sara").role = "admin";
  const { channelId } = await create._handler(w.ctx("noor"), { organizationId: ORG, type: "public", name: "plans", members: [agent("nora")] });
  expect((await list._handler(w.ctx("sara"), { organizationId: ORG })).find((c) => c._id === channelId).canManage).toBe(true);
  expect((await list._handler(w.ctx("vera"), { organizationId: ORG })).find((c) => c._id === channelId).canManage).toBe(false);
  await remove._handler(w.ctx("sara"), { channelId, principalId: user("noor") });
  expect(inChannel(w, channelId)).toEqual([]);
  await destroy._handler(w.ctx("sara"), { channelId });
  expect(w.b.tables.mateChannels.find((c) => c._id === channelId).deletedAt).toBeGreaterThan(0);
});

test("a person removed from the organization no longer reads their former mate's requests", async () => {
  const w = world();
  w.b.add("mateRequests", { askerMateId: "mate_nora", organizationId: ORG, open: true, _creationTime: 1 });
  // Noor, still a member, reads what his mate Nora asked.
  expect(await forMate._handler(w.ctx("noor"), { mateId: "mate_nora" })).toHaveLength(1);
  w.b.tables.memberships.find((m) => m.userId === "user_noor").status = "removed";
  const calls = [];
  const viewed = await forMate._handler(w.ctx("noor"), { mateId: "mate_nora" }).catch((e) => (calls.push(e), []));
  expect(viewed).toEqual([]);
  expect(calls).toEqual([]);
});
