import { test, expect } from "bun:test";
import { postForAgent, readForAgent } from "../apps/web/convex/mates/channelAgents.ts";
import { blockedFields, checkMessages, needsCheck, readVerdict } from "../apps/web/convex/lib/mateOutputCheck.ts";
import { channelTools, formatPost } from "../apps/agents/flue/src/mate-channel.ts";
import { SECRET, agent, directWithJules, johnsRoom, user, withTestEnv, world } from "./mate-channel-world.mjs";
import { actionCtx, stubCheck } from "./mate-channel-action.mjs";

// The output check: before a mate's
// post is appended where others read, one small model call checks it
// against what the readers may not see. The model is stubbed at
// OpenRouter; nothing leaves the test.

withTestEnv();

const julesPosts = (w, channelId, text, extra = {}) =>
  postForAgent._handler(actionCtx(w.ctx), { secret: SECRET, mateId: "mate_jules", channelId, text, hop: 0, requesterId: agent("nora"), ...extra });

const messages = (w, channelId) => w.events(channelId, "channel.message");

test("a reply repeating an event title at free_busy is held, not appended, and the hold is a channel.share event", async () => {
  const w = await world();
  const channelId = await directWithJules(w);
  const check = stubCheck({ held: true, found: ["event_title", "made_up_kind"] });
  try {
    const result = await julesPosts(w, channelId, "John has Board prep 9-10, so after 10 works.");
    expect(result).toMatchObject({
      status: "held",
      reason: "blocked_fields",
      found: ["event_title"],
      labels: ["calendar event titles"],
      scope: "google-calendar",
      level: "free_busy",
    });
    expect(messages(w, channelId)).toHaveLength(0);
    // Nobody is woken by a post that was never made.
    expect((w.b.tables.mateWakeDeliveries ?? []).filter((row) => row.mateId === "mate_nora")).toHaveLength(0);

    const [hold] = w.events(channelId, "channel.share");
    expect(hold).toMatchObject({
      _id: result.eventId,
      senderId: agent("jules"),
      senderKind: "agent",
      attrs: { scope: "google-calendar", level: "free_busy", reason: "output_check", targetId: agent("nora") },
    });
    // Every member reads the event: it says what kind of detail, never the text.
    expect(hold.body).toContain("calendar event titles");
    expect(hold.body).not.toContain("Board prep");

    // One check, on the registry's small model, naming what is blocked and the post as data.
    expect(check.calls).toHaveLength(1);
    const [request] = check.calls;
    expect(request.model).toBe("openai/gpt-4o-mini");
    expect(request.response_format).toEqual({ type: "json_object" });
    expect(request.messages[0].content).toContain("event_title");
    expect(request.messages[0].content).toContain("Busy and free times are allowed");
    expect(request.messages[1].content).toContain("John has Board prep");

    // Charged to the turn's payer (Noor opened the channel), on the ledger.
    const [row] = (w.b.tables.aiCostEvents ?? []).filter((r) => r.siteKey === "channels.output_check");
    expect(row).toMatchObject({ ownerType: "organization", organizationId: "org_acme", userId: "user_noor", status: "completed", model: "openai/gpt-4o-mini" });

    // A reader of the channel sees the hold as a line, not the text.
    const page = await readForAgent._handler(w.ctx(null), { secret: SECRET, mateId: "mate_nora", channelId });
    const line = page.events.find((e) => e.type === "channel.share");
    expect(line.detail).toContain("Held back a message from Jules");
  } finally {
    check.restore();
  }
});

test("a plain free/busy reply passes the check and is posted", async () => {
  const w = await world();
  const channelId = await directWithJules(w);
  const check = stubCheck({ held: false });
  try {
    const result = await julesPosts(w, channelId, "John is busy 9:00-10:00 and 13:00-14:30, free otherwise.");
    expect(result).toMatchObject({ status: "posted", woke: 1 });
    expect(check.calls).toHaveLength(1);
    expect(messages(w, channelId).map((e) => e.body)).toEqual(["John is busy 9:00-10:00 and 13:00-14:30, free otherwise."]);
    expect(w.events(channelId, "channel.share")).toHaveLength(0);
  } finally {
    check.restore();
  }
});

test("a channel of only the owner and their mates skips the check", async () => {
  const w = await world();
  const channelId = await johnsRoom(w);
  const check = stubCheck({ held: true, found: ["event_title"] });
  try {
    const result = await julesPosts(w, channelId, "You have Board prep at 9 in Room 4 with Cass.", { requesterId: user("john") });
    expect(result).toMatchObject({ status: "posted" });
    expect(check.calls).toHaveLength(0);
    expect(messages(w, channelId)).toHaveLength(1);
  } finally {
    check.restore();
  }
});

test("a check that cannot run holds the post (fails closed where something is blocked)", async () => {
  const w = await world();
  const channelId = await directWithJules(w);
  // The provider failing, then a model answering with no verdict.
  for (const failure of [{ status: 503 }, { content: "sure, looks fine" }]) {
    const stub = stubCheck(undefined, failure);
    try {
      const result = await julesPosts(w, channelId, "John is free after 10.");
      expect(result).toMatchObject({ status: "held", reason: "check_failed", found: [], scope: "google-calendar", level: "free_busy" });
    } finally {
      stub.restore();
    }
  }
  expect(messages(w, channelId)).toHaveLength(0);
  expect(w.events(channelId, "channel.share").map((e) => e.attrs.reason)).toEqual(["output_check_failed", "output_check_failed"]);
});

test("the mate's tool gets the held result, and is told to rephrase", async () => {
  const held = { status: "held", reason: "blocked_fields", found: ["event_title"], labels: ["calendar event titles"], scope: "google-calendar", level: "free_busy", eventId: "ev_3", seq: 3 };
  const calls = [];
  const convex = { action: async (_ref, args) => (calls.push(args), held), query: async () => null, mutation: async () => null };
  const wake = { requesterId: agent("nora"), audience: "org_member", hop: 0, budgetEventId: "ev_1" };
  const tools = channelTools({ convex: () => convex, secret: () => SECRET, mateId: "mate_jules", channel: { channelId: "chan_1", chargeTo: "x" }, wake: () => wake, ownerName: "John", timezone: "UTC" });
  const post = tools.find((t) => t.name === "post_to_channel");
  const result = await post.run({ data: { text: "John has Board prep at 9" }, step: { do: (_name, fn) => fn() }, toolCallId: "call_2" });
  expect(result.output).toContain("Not posted");
  expect(result.output).toContain("calendar event titles");
  expect(result.output).toContain("calendar at free_busy");
  expect(result.output).toContain("Rephrase");
  // The requester is the wake's, never the model's.
  expect(calls[0].requesterId).toBe(agent("nora"));
  expect(formatPost({ ...held, reason: "check_failed", found: [], labels: [] }, "John")).toContain("could not be checked");
});

test("what each level blocks, and how a verdict is read", () => {
  const levels = (calendar, email = "none", files = "none") => ({ "google-calendar": calendar, gmail: email, "google-drive": files });
  expect(needsCheck(levels("full", "full", "full"))).toBe(false);
  expect(blockedFields(levels("free_busy", "full", "full"))).toEqual(["event_title", "event_attendees", "event_location", "event_details"]);
  expect(blockedFields(levels("summary", "full", "full"))).toEqual(["event_attendees", "event_location", "event_details"]);
  // Waiting on the owner shares nothing yet, not even busy times.
  expect(blockedFields(levels("ask_owner", "full", "full"))).toContain("calendar_times");
  expect(blockedFields(levels("full"))).toEqual(["email_content", "google-drive:content"]);
  expect(blockedFields(levels("full", "summary", "full"))).toEqual(["email_text"]);
  expect(blockedFields(levels("full", "ask_owner", "full"))).toEqual(["email_content"]);
  const prompt = checkMessages({ ownerName: "John", levels: levels("none"), text: "x" })[0].content;
  expect(prompt).not.toContain("Busy and free times are allowed");

  expect(readVerdict({ held: false, found: ["event_title"] }, levels("free_busy"))).toEqual({ held: false });
  expect(readVerdict({ held: true, found: ["event_title", "event_title", "attendees"] }, levels("free_busy"))).toEqual({ held: true, found: ["event_title"] });
  // A kind that is allowed at this level is not a finding.
  expect(readVerdict({ held: true, found: ["calendar_times"] }, levels("free_busy"))).toEqual({ held: true, found: [] });
  expect(readVerdict({ held: "no" }, levels("free_busy"))).toBeNull();
  expect(readVerdict(null, levels("free_busy"))).toBeNull();
});
