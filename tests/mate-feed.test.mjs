import { afterAll, afterEach, beforeAll, expect, setSystemTime, test } from "bun:test";
import { create, invite, post } from "../apps/web/convex/mates/channels.ts";
import { FEED, deliver, deliveryOf, digests, endOfQuiet, nextDigestAt, plainMatches, quietAt, rate, readMatches, recent, screen, setInterests, setWatch } from "../apps/web/convex/mates/feed.ts";
import { agentPrincipal, userPrincipal } from "../apps/web/convex/lib/mateChannels.ts";
import { backend } from "./events-reads-db.mjs";
import { actionCtx, stubCheck } from "./mate-channel-action.mjs";

// The feed: a post
// that asks no mate is screened once against each person's interests, and
// whoever it concerns hears from their own mate, privately, by a fixed
// delivery policy. The screen's model is stubbed; no network.

const ORG = "org_acme";
const user = (id) => userPrincipal(ORG, `user_${id}`);
const agent = (id) => agentPrincipal(ORG, `mate_${id}`);
// 15:00 UTC on a Wednesday: not quiet anywhere the mates below are.
const NOON = Date.UTC(2026, 10, 25, 15, 0);

function world() {
  const people = ["noor", "john", "vera"];
  const b = backend({
    organizations: [{ _id: ORG, name: "Acme", plan: "enterprise", mateRouting: "requests" }],
    users: people.map((id) => ({ _id: `user_${id}`, clerkId: `clerk-${id}`, firstName: id[0].toUpperCase() + id.slice(1), email: `${id}@acme.test` })),
    memberships: people.map((id) => ({ _id: `memberships:${id}`, orgId: ORG, userId: `user_${id}`, role: "member", status: "active" })),
    mates: [
      { _id: "mate_nora", organizationId: ORG, ownerId: "user_noor", name: "Nora", instructions: "Noor's chief of staff", timezone: "UTC", _creationTime: 1 },
      { _id: "mate_jules", organizationId: ORG, ownerId: "user_john", name: "Jules", instructions: "John's CMO", timezone: "UTC", _creationTime: 1 },
      { _id: "mate_ralph", organizationId: ORG, ownerId: "user_vera", name: "Ralph", instructions: "Vera's assistant", timezone: "UTC", _creationTime: 1 },
    ],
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
  const notices = () => b.tables.mateNotices ?? [];
  const told = () => (b.tables.mateWakeDeliveries ?? []).filter((r) => r.signal.type === "mate.notice");
  return { b, ctx, notices, told };
}

async function room(w) {
  const opened = await create._handler(w.ctx("noor"), { organizationId: ORG, type: "private", name: "team", members: [user("john"), user("vera"), agent("nora")] });
  await invite._handler(w.ctx("john"), { channelId: opened.channelId, principalId: agent("jules") });
  return opened.channelId;
}
const say = (w, who, channelId, body) => post._handler(w.ctx(who), { channelId, body });
const screenNow = (w, channelId) => screen._handler(actionCtx(w.ctx), { channelId });

let check;
let answer;
beforeAll(() => {
  check = stubCheck((body) => answer(body));
});
afterAll(() => check.restore());
afterEach(() => setSystemTime());

// ---- the policy, pure ----

test("the delivery policy: digest by default, real time only for what was asked for, never in quiet hours, a few a day", () => {
  const base = { urgency: "today", stated: true, sentToday: 0, timeZone: "UTC", now: NOON };
  expect(deliveryOf(base)).toEqual({ urgency: "today", at: NOON });
  expect(deliveryOf({ ...base, urgency: "digest" })).toEqual({ urgency: "digest", at: null });
  // Nothing stated and no feedback yet: the digest only.
  expect(deliveryOf({ ...base, stated: false })).toEqual({ urgency: "digest", at: null });
  // Past the day's cap.
  expect(deliveryOf({ ...base, sentToday: FEED.DAILY_CAP })).toEqual({ urgency: "digest", at: null });
  // 23:30 is quiet: it waits until 08:00.
  const late = Date.UTC(2026, 10, 25, 23, 30);
  expect(quietAt("UTC", late)).toBe(true);
  expect(deliveryOf({ ...base, now: late })).toEqual({ urgency: "today", at: Date.UTC(2026, 10, 26, 8, 0) });
  expect(endOfQuiet("America/Los_Angeles", Date.UTC(2026, 10, 26, 7, 0))).toBe(Date.UTC(2026, 10, 26, 16, 0));
});

test("the screen's answer keeps only real people and posts, and never tells people about their own posts", () => {
  const batch = {
    posts: [
      { senderId: user("noor"), sender: "Noor", body: "We raised!", named: [] },
      { senderId: user("john"), sender: "John", body: "Launch slips a week", named: [user("vera")] },
    ],
    watchers: [],
  };
  const watchers = [
    { userId: "user_john", name: "John", watch: "relevant", summary: "fundraising", feedback: [] },
    { userId: "user_noor", name: "Noor", watch: "all", summary: "x", feedback: [] },
    { userId: "user_vera", name: "Vera", watch: "relevant", summary: "x", feedback: [] },
  ];
  const parsed = { matches: [{ person: 1, posts: [1, 2, 9], why: "fundraising", urgency: "now" }, { person: 7, posts: [1] }, { person: 1, posts: "1" }] };
  expect(readMatches(parsed, batch, watchers)).toEqual([{ userId: "user_john", posts: [1], why: "fundraising", urgency: "now" }]);
  expect(readMatches(null, batch, watchers)).toEqual([]);
  // Named and follow-everything need no model.
  expect(plainMatches({ ...batch, watchers })).toEqual([
    { userId: "user_noor", posts: [2], why: "you follow every post here", urgency: "digest" },
    { userId: "user_vera", posts: [2], why: "you were named", urgency: "today" },
  ]);
});

// ---- end to end ----

test("an untagged post reaches only the person it concerns, from their own mate, and nothing is posted in the channel", async () => {
  setSystemTime(new Date(NOON));
  const w = world();
  const channelId = await room(w);
  await setInterests._handler(w.ctx("john"), { organizationId: ORG, summary: "Fundraising and investors" });
  const messagesBefore = (w.b.tables.mateChannelEvents ?? []).filter((e) => e.channelId === channelId && e.type === "channel.message").length;
  const posted = await say(w, "noor", channelId, "We just closed the seed round with Acme Ventures");
  // A post wakes no mate, and is queued with the channel's screen scheduled.
  expect(posted.wakes).toEqual([]);
  expect(w.b.tables.mateFeedItems).toHaveLength(1);
  expect(w.b.scheduled.some((j) => j.name === "mates/feed:screen")).toBe(true);
  let prompt;
  answer = (body) => {
    prompt = body.messages.at(-1).content;
    // People are listed in member order: John is 1, Vera is 2 (Noor wrote the post, so he is listed too).
    const people = prompt.split("People:\n")[1].split("\n").filter((l) => /^\d+\./.test(l));
    const john = people.findIndex((l) => l.includes("John")) + 1;
    return { matches: [{ person: john, posts: [1], why: "you track fundraising", urgency: "today" }] };
  };
  await screenNow(w, channelId);
  expect(prompt).toContain("Fundraising and investors");
  expect(w.b.tables.mateFeedItems).toHaveLength(0);
  expect(w.notices()).toHaveLength(1);
  expect(w.notices()[0]).toMatchObject({ ownerId: "user_john", mateId: "mate_jules", urgency: "today", reason: "you track fundraising" });
  // Delivered by its own timer, now, to John's own chat with Jules.
  const deliver = w.b.scheduled.filter((j) => j.name === "mates/feed:deliver").at(-1);
  await w.b.drain(["mates/feed:deliver"]);
  expect(deliver).toBeDefined();
  expect(w.told()).toHaveLength(1);
  expect(w.told()[0]).toMatchObject({ mateId: "mate_jules", conversationId: "mate_jules" });
  expect(w.told()[0].signal.body).toContain("We just closed the seed round");
  // Nobody posted anything in the channel.
  expect((w.b.tables.mateChannelEvents ?? []).filter((e) => e.channelId === channelId && e.type === "channel.message")).toHaveLength(messagesBefore + 1);
  // Rating it is John's alone.
  await expect(rate._handler(w.ctx("noor"), { noticeId: w.notices()[0]._id, feedback: "useful" })).rejects.toThrow("Not your notice");
  await rate._handler(w.ctx("john"), { noticeId: w.notices()[0]._id, feedback: "useful" });
  expect(w.notices()[0].feedback).toBe("useful");
});

test("someone who has said nothing gets the morning digest; someone named hears the same day; someone who turned it off hears nothing", async () => {
  setSystemTime(new Date(NOON));
  const w = world();
  const channelId = await room(w);
  await setWatch._handler(w.ctx("noor"), { channelId, watch: "off" });
  answer = (body) => {
    const people = body.messages.at(-1).content.split("People:\n")[1].split("\n").filter((l) => /^\d+\./.test(l));
    expect(people.some((l) => l.includes("Noor"))).toBe(false);
    const vera = people.findIndex((l) => l.includes("Vera")) + 1;
    return { matches: [{ person: vera, posts: [1], why: "the launch", urgency: "now" }] };
  };
  await say(w, "john", channelId, "@Noor the launch slips a week");
  await screenNow(w, channelId);
  const byOwner = Object.fromEntries(w.notices().map((n) => [n.ownerId, n]));
  // Noor turned it off: being named is no exception.
  expect(byOwner.user_noor).toBeUndefined();
  // Vera stated nothing: whatever the screen says, it waits for the digest.
  expect(byOwner.user_vera).toMatchObject({ urgency: "digest", status: "held" });
  // At 08:00 his time, one message with everything that waited.
  setSystemTime(new Date(Date.UTC(2026, 10, 26, 8, 5)));
  expect(await digests._handler(w.ctx(null), {})).toBe(1);
  await w.b.drain(["mates/feed:deliver"]);
  expect(w.told().at(-1)).toMatchObject({ mateId: "mate_ralph", signal: { attributes: { kind: "digest" } } });
  expect(w.notices().find((n) => n.ownerId === "user_vera").status).toBe("digested");
});

test("a burst of posts is screened once, and a failed screen tells only the people named", async () => {
  setSystemTime(new Date(NOON));
  const w = world();
  const channelId = await room(w);
  for (let i = 0; i < 5; i++) await say(w, "noor", channelId, `thought ${i}`);
  expect(w.b.scheduled.filter((j) => j.name === "mates/feed:screen")).toHaveLength(1);
  let calls = 0;
  answer = () => {
    calls += 1;
    return { matches: [] };
  };
  await screenNow(w, channelId);
  expect(calls).toBe(1);
  expect(w.notices()).toHaveLength(0);
  // The screen's model is down: John, named, still hears; nobody else does.
  check.restore();
  check = stubCheck({}, { status: 503 });
  await say(w, "vera", channelId, "@John can you look at the deck?");
  await screenNow(w, channelId);
  expect(w.notices().map((n) => n.ownerId)).toEqual(["user_john"]);
  check.restore();
  check = stubCheck((body) => answer(body));
});

// ---- from review of PR 711 ----

test("a digest is due at the next 08:00 where its mate is, so people elsewhere never crowd it out", async () => {
  expect(nextDigestAt("UTC", NOON)).toBe(Date.UTC(2026, 10, 26, 8, 0));
  // 15:00 UTC is 07:00 in Los Angeles: its digest is an hour away.
  expect(nextDigestAt("America/Los_Angeles", NOON)).toBe(Date.UTC(2026, 10, 25, 16, 0));
  setSystemTime(new Date(NOON));
  const w = world();
  const channelId = await room(w);
  answer = () => ({ matches: [] });
  await say(w, "john", channelId, "@Vera the launch slips a week");
  await screenNow(w, channelId);
  // Named counts as stated; push past the day's cap so it waits for the digest.
  const vera = w.notices().find((n) => n.ownerId === "user_vera");
  expect(vera.dueAt).toBeDefined();
  // Not due yet: the hourly run sends nothing.
  Object.assign(vera, { urgency: "digest", dueAt: Date.UTC(2026, 10, 26, 8, 0) });
  expect(await digests._handler(w.ctx(null), {})).toBe(0);
  setSystemTime(new Date(Date.UTC(2026, 10, 26, 8, 1)));
  expect(await digests._handler(w.ctx(null), {})).toBe(1);
});

