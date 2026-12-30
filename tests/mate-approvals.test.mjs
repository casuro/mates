import { test, expect } from "bun:test";
import { useAbilityForAgent } from "../apps/web/convex/mates/channelData.ts";
import { decide, expire, pendingForOwner, requestForAgent } from "../apps/web/convex/mates/approvals.ts";
import { LIMITS } from "../apps/web/convex/lib/mateChannels.ts";
import { wakeContextOf } from "../apps/agents/flue/src/mate-channel.ts";
import { DATE, ORG, SECRET, TOKEN, agent, directWithJules, johnsRoom, stubGoogle, withTestEnv, user, world } from "./mate-channel-world.mjs";

// Owner approval: a request is a
// row, an approval is that row approved, and the owner's answer or the
// expiry wakes the mate in the channel. No model, no network.

withTestEnv();

const check = (w, channelId, call = {}) =>
  useAbilityForAgent._handler(w.b.action, { secret: SECRET, mateId: "mate_jules", channelId, requesterId: agent("nora"), ...call, ability: "calendar.day", args: { date: DATE } });
const ask = (w, channelId, opts = {}) =>
  requestForAgent._handler(w.ctx(null), {
    secret: SECRET,
    mateId: "mate_jules",
    channelId,
    requesterId: agent("nora"),
    scope: "google-calendar",
    level: "full",
    detail: "Who John meets tomorrow, and where",
    ...opts,
  });
const answer = (w, who, approvalId, decision) => decide._handler(w.ctx(who), { approvalId, decision });
const rows = (w) => w.b.tables.mateApprovalRequests ?? [];
// A wake is a row in the outbox (mates/wakeOutbox.ts).
const wakes = (w) => (w.b.tables.mateWakeDeliveries ?? []).map(({ mateId, conversationId, signal, channel }) => ({ mateId, conversationId, signal, ...(channel ? { channel } : {}) }));

test("at ask_owner the tool writes a request, returns pending at once, and schedules its expiry", async () => {
  const w = await world();
  w.policy("ask_owner");
  const channelId = await directWithJules(w);
  const calls = stubGoogle();
  const result = await check(w, channelId);
  expect(result).toEqual({ status: "pending", ability: "calendar.day", approvalId: rows(w)[0]._id });
  expect(calls).toHaveLength(0);
  expect(rows(w)).toHaveLength(1);
  const [row] = rows(w);
  expect(row).toMatchObject({
    organizationId: ORG,
    channelId,
    mateId: "mate_jules",
    ownerId: "user_john",
    requesterId: agent("nora"),
    scope: "google-calendar",
    level: "summary",
    ability: "calendar.day",
    argKeys: ["date"],
    status: "pending",
  });
  expect(row.expiresAt - row.createdAt).toBe(LIMITS.APPROVAL_TTL_MS);
  const [requested] = w.events(channelId, "channel.approval");
  expect(requested).toMatchObject({ senderId: agent("jules"), attrs: { scope: "google-calendar", level: "summary", targetId: agent("nora"), reason: "requested" } });
  const [expiry] = w.scheduled("mates/approvals:expire");
  expect(expiry.args).toEqual({ approvalId: row._id });
  // Nothing was shared, so no share event; and the owner sees it waiting.
  expect(w.events(channelId, "channel.share")).toHaveLength(0);
  const pending = await pendingForOwner._handler(w.ctx("john"), { organizationId: ORG });
  expect(pending).toEqual([
    expect.objectContaining({
      approvalId: row._id,
      channelId,
      channelType: "direct",
      mateName: "Jules",
      requesterId: agent("nora"),
      requesterName: "Nora, Noor's mate",
      scope: "google-calendar",
      level: "summary",
      detail: `Event titles and times on ${DATE}`,
    }),
  ]);
  expect(await pendingForOwner._handler(w.ctx("noor"), { organizationId: ORG })).toEqual([]);
});

test("a mate claiming approval without a row still gets pending, the same request every time", async () => {
  const w = await world();
  w.policy("ask_owner");
  const channelId = await directWithJules(w);
  stubGoogle();
  const first = await check(w, channelId);
  const again = await check(w, channelId);
  expect(again).toEqual(first);
  expect(rows(w)).toHaveLength(1);
  expect(w.events(channelId, "channel.approval")).toHaveLength(1);
});

test("once the owner approves, the mate is woken with the decision and the tool returns the approved level", async () => {
  const w = await world();
  w.policy("ask_owner");
  const channelId = await directWithJules(w);
  stubGoogle();
  const { approvalId } = await check(w, channelId);
  await answer(w, "john", approvalId, "approved");

  const row = rows(w)[0];
  expect(row.status).toBe("approved");
  expect(row.expiresAt - row.decidedAt).toBe(LIMITS.APPROVAL_TTL_MS);
  const decided = w.events(channelId, "channel.approval").at(-1);
  expect(decided).toMatchObject({ senderId: user("john"), senderKind: "user", attrs: { scope: "google-calendar", level: "summary", targetId: agent("nora"), reason: "approved" } });

  const [wake] = wakes(w);
  expect(wake).toEqual({
    mateId: "mate_jules",
    conversationId: `ch:${channelId}:ag:mate_jules`,
    signal: {
      type: "channel.approval",
      body: expect.stringContaining("approved"),
      attributes: {
        approvalId,
        decision: "approved",
        scope: "google-calendar",
        level: "summary",
        requesterId: agent("nora"),
        ability: "calendar.day",
        channelId,
        audience: "org_member",
        hop: "0",
        budgetEventId: decided._id,
      },
      idempotencyKey: `approval:${approvalId}:approved`,
    },
    channel: {
      channelId,
      requesterId: agent("nora"),
      audience: "org_member",
      chargeTo: user("noor"),
      originConversationId: "mate_nora",
      budgetEventId: decided._id,
      hop: 0,
    },
  });
  // The channel conversation reads its trusted fields from the signal on
  // every turn, so the approval's wake must carry them, or use_ability
  // refuses the retry.
  expect(wakeContextOf({ kind: "signal", attributes: wake.signal.attributes }, channelId)).toEqual({
    requesterId: agent("nora"),
    audience: "org_member",
    hop: 0,
    budgetEventId: decided._id,
  });

  const result = await check(w, channelId);
  expect(result.status).toBe("ok");
  expect(result.level).toBe("summary");
  expect(result.events.map((e) => e.title)).toEqual(["Board prep", "Private event"]);
  expect(result.events.every((e) => !e.attendees && !e.location)).toBe(true);
  const shares = w.events(channelId, "channel.share");
  expect(shares).toHaveLength(1);
  expect(shares[0].attrs).toEqual({ scope: "google-calendar", level: "summary", targetId: agent("nora"), ability: "calendar.day", argKeys: ["date"] });
});

test("a grant in one channel does not apply in another, nor to another requester", async () => {
  const w = await world();
  w.policy("ask_owner");
  const first = await directWithJules(w);
  const second = await directWithJules(w);
  stubGoogle();
  const { approvalId } = await check(w, first);
  await answer(w, "john", approvalId, "approved");
  expect((await check(w, first)).status).toBe("ok");
  const elsewhere = await check(w, second);
  expect(elsewhere.status).toBe("pending");
  expect(elsewhere.approvalId).not.toBe(approvalId);
  // John is in the first channel as an observer, but the grant was for Nora.
  expect((await check(w, first, { requesterId: user("john") })).status).toBe("pending");
});

test("a request nobody answers expires, the mate is woken with expired, and it can no longer be decided", async () => {
  const w = await world();
  w.policy("ask_owner");
  const channelId = await directWithJules(w);
  stubGoogle();
  const { approvalId } = await check(w, channelId);
  const job = w.scheduled("mates/approvals:expire")[0];
  await expire._handler(w.ctx(null), job.args);

  expect(rows(w)[0].status).toBe("expired");
  const expired = w.events(channelId, "channel.approval").at(-1);
  expect(expired.attrs).toMatchObject({ reason: "expired", targetId: agent("nora") });
  const [wake] = wakes(w);
  expect(wake.signal).toMatchObject({ type: "channel.approval", attributes: { decision: "expired" }, idempotencyKey: `approval:${approvalId}:expired` });
  expect(wake.signal.body).toContain("could not get approval");
  expect(wake.channel).toMatchObject({ requesterId: agent("nora"), budgetEventId: expired._id, hop: 0 });

  await expect(answer(w, "john", approvalId, "approved")).rejects.toThrow("already expired");
  // An expiry that runs after the owner answered changes nothing.
  await expire._handler(w.ctx(null), job.args);
  expect(w.events(channelId, "channel.approval")).toHaveLength(2);
  // And the next ask is a fresh request.
  expect((await check(w, channelId)).approvalId).not.toBe(approvalId);
});

test("only the owner may decide, and only once", async () => {
  const w = await world();
  w.policy("ask_owner");
  const channelId = await directWithJules(w);
  stubGoogle();
  const { approvalId } = await check(w, channelId);
  await expect(answer(w, "noor", approvalId, "approved")).rejects.toThrow("Only the mate's owner");
  await expect(answer(w, "sara", approvalId, "approved")).rejects.toThrow("Only the mate's owner");
  await expect(answer(w, null, approvalId, "approved")).rejects.toThrow("Only the mate's owner");
  expect(rows(w)[0].status).toBe("pending");
  expect(wakes(w)).toHaveLength(0);

  await answer(w, "john", approvalId, "denied");
  expect(rows(w)[0].status).toBe("denied");
  expect(wakes(w)[0].signal.attributes.decision).toBe("denied");
  await expect(answer(w, "john", approvalId, "approved")).rejects.toThrow("already denied");
  // Denied is no grant.
  expect((await check(w, channelId)).status).toBe("pending");
});

test("an expired grant is no grant", async () => {
  const w = await world();
  w.policy("ask_owner");
  const channelId = await directWithJules(w);
  stubGoogle();
  const { approvalId } = await check(w, channelId);
  await answer(w, "john", approvalId, "approved");
  rows(w)[0].expiresAt = Date.now() - 1;
  expect((await check(w, channelId)).status).toBe("pending");
});

test("request_owner_approval: pending, deduped per level, and the grant lifts free/busy up to the floor", async () => {
  const w = await world();
  const channelId = await directWithJules(w);
  stubGoogle();
  const first = await ask(w, channelId);
  expect(first).toEqual({ status: "pending", approvalId: rows(w)[0]._id });
  expect(await ask(w, channelId)).toEqual(first);
  const summary = await ask(w, channelId, { level: "summary" });
  expect(summary.approvalId).not.toBe(first.approvalId);
  expect(rows(w).map((r) => r.level)).toEqual(["full", "summary"]);
  expect(rows(w)[0].detail).toBe("Who John meets tomorrow, and where");

  // Without an answer the default level stands.
  expect((await check(w, channelId)).level).toBe("free_busy");
  await answer(w, "john", first.approvalId, "approved");
  const lifted = await check(w, channelId);
  expect(lifted.level).toBe("full");
  expect(lifted.events[0]).toMatchObject({ title: "Board prep", location: "Room 4" });
  expect(JSON.stringify(lifted)).not.toContain(TOKEN);

  // An admin floor caps a grant as it caps the owner's own choice.
  w.policy("summary", { userId: null });
  expect((await check(w, channelId)).level).toBe("summary");
  await expect(ask(w, channelId, { requesterId: user("noor") })).rejects.toThrow("does not allow sharing google-calendar at full");
});

test("request_owner_approval refuses a mate outside the channel and a bad secret", async () => {
  const w = await world();
  const channelId = await directWithJules(w);
  await expect(ask(w, channelId, { mateId: "mate_sage" })).rejects.toThrow("This mate is not in this channel.");
  await expect(ask(w, channelId, { secret: "nope" })).rejects.toThrow("Invalid server secret");
  expect(rows(w)).toHaveLength(0);
});

test("a decision for a mate that has left the channel wakes no one", async () => {
  const w = await world();
  w.policy("ask_owner", { audience: "owner" });
  const channelId = await johnsRoom(w);
  stubGoogle();
  const { approvalId } = await check(w, channelId, { requesterId: agent("jim") });
  w.b.tables.mateChannelMembers = w.b.tables.mateChannelMembers.filter((m) => m.principalId !== agent("jules"));
  await answer(w, "john", approvalId, "approved");
  expect(rows(w)[0].status).toBe("approved");
  expect(wakes(w)).toHaveLength(0);
});

test("a grant asked for one ability lifts that ability only; one asked without lifts the scope", async () => {
  const w = await world();
  w.policy("ask_owner");
  const channelId = await directWithJules(w);
  stubGoogle();
  // request_owner_approval naming another calendar ability: no help to calendar.day.
  const other = await ask(w, channelId, { level: "summary", ability: "calendar.day", argKeys: ["date"] });
  expect(rows(w)[0]).toMatchObject({ ability: "calendar.day", argKeys: ["date"] });
  rows(w)[0].ability = "calendar.week";
  await answer(w, "john", other.approvalId, "approved");
  expect((await check(w, channelId)).status).toBe("pending");
  // A request for the scope as a whole (no ability) lifts any ability in it.
  const whole = rows(w).find((r) => r.status === "pending");
  expect(whole.ability).toBe("calendar.day");
  delete whole.ability;
  await answer(w, "john", whole._id, "approved");
  expect((await check(w, channelId)).status).toBe("ok");
  // An unknown ability, or one of another scope, cannot be asked for.
  await expect(ask(w, channelId, { ability: "calendar.nope" })).rejects.toThrow('No ability "calendar.nope"');
  await expect(ask(w, channelId, { scope: "gmail", ability: "calendar.day" })).rejects.toThrow("is a google-calendar ability");
});
