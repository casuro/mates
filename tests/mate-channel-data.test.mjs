import { test, expect } from "bun:test";
import { useAbilityForAgent } from "../apps/web/convex/mates/channelData.ts";
import { dayBounds, eventsAtLevel, formatInZone, isDay, isTimeZone, mergeIntervals } from "../apps/web/convex/lib/mateCalendar.ts";
import { DATE, EVENTS, SECRET, TOKEN, ZONE, agent, directWithJules, inviteSara, johnsRoom, stubGoogle, withTestEnv, user, world } from "./mate-channel-world.mjs";

// calendar.day through use_ability:
// John's mate Jules shares John's
// calendar at the level his policy allows for the channel as it is now,
// with Google stubbed. No model, no network.

withTestEnv();

/** calendar.day as the Flue tool calls it: who asked and the zone are trusted, the date is the model's. */
const check = (w, channelId, { date = DATE, timezone, ...call } = {}) =>
  useAbilityForAgent._handler(w.b.action, {
    secret: SECRET,
    mateId: "mate_jules",
    channelId,
    requesterId: agent("nora"),
    ...call,
    ability: "calendar.day",
    args: { date, ...(timezone ? { timezone } : {}) },
  });

const EVENT_FIELDS_SEEN = ["description", "htmlLink", "hangoutLink", "attachments", "Numbers are bad", "meet.google.com", "drive.google.com"];

function expectNothingBeyond(result) {
  const text = JSON.stringify(result);
  for (const leak of EVENT_FIELDS_SEEN) expect(text).not.toContain(leak);
  expect(text).not.toContain(TOKEN);
}

test("free_busy (the default for an org member) returns merged slots with no titles, attendees or locations", async () => {
  const w = await world();
  const channelId = await directWithJules(w);
  const calls = stubGoogle();
  const result = await check(w, channelId);
  expect(result).toEqual({
    status: "ok",
    ability: "calendar.day",
    level: "free_busy",
    date: DATE,
    timezone: ZONE,
    busy: [
      { start: "2026-10-28T09:00:00-06:00", end: "2026-10-28T11:00:00-06:00" },
      { start: "2026-10-28T14:00:00-06:00", end: "2026-10-28T14:30:00-06:00" },
    ],
  });
  expectNothingBeyond(result);
  expect(JSON.stringify(result)).not.toMatch(/Board prep|Room 4|cfo@/);
  // One freeBusy call for the owner's primary calendar over John's day, with his token.
  expect(calls).toHaveLength(1);
  expect(calls[0].url).toBe("https://www.googleapis.com/calendar/v3/freeBusy");
  expect(calls[0].init.headers.Authorization).toBe(`Bearer ${TOKEN}`);
  expect(JSON.parse(calls[0].init.body)).toEqual({
    timeMin: "2026-10-28T06:00:00.000Z",
    timeMax: "2026-10-29T06:00:00.000Z",
    timeZone: ZONE,
    items: [{ id: "primary" }],
  });
});

test("summary returns titles and times only: no attendees, locations, descriptions or links", async () => {
  const w = await world();
  w.policy("summary");
  const channelId = await directWithJules(w);
  const calls = stubGoogle();
  const result = await check(w, channelId);
  expect(result.status).toBe("ok");
  expect(result.level).toBe("summary");
  expect(result.busy).toBeUndefined();
  expect(result.events).toEqual([
    { start: "2026-10-28T09:00:00-06:00", end: "2026-10-28T10:00:00-06:00", title: "Board prep" },
    // Private to John: its title stays his.
    { start: "2026-10-28T09:00:00-06:00", end: "2026-10-28T10:00:00-06:00", title: "Private event" },
  ]);
  for (const event of result.events) expect(Object.keys(event).sort()).toEqual(["end", "start", "title"]);
  expectNothingBeyond(result);
  // The events list asks Google only for the fields shaping reads.
  const url = new URL(calls[0].url);
  expect(url.pathname).toBe("/calendar/v3/calendars/primary/events");
  expect(url.searchParams.get("singleEvents")).toBe("true");
  expect(url.searchParams.get("fields")).not.toContain("description");
});

test("a channel of only John and his mates resolves to owner, and full events come back", async () => {
  const w = await world();
  const channelId = await johnsRoom(w);
  stubGoogle();
  const result = await check(w, channelId, { requesterId: agent("jim") });
  expect(result.level).toBe("full");
  expect(result.events).toEqual([
    {
      start: "2026-10-28T09:00:00-06:00",
      end: "2026-10-28T10:00:00-06:00",
      title: "Board prep",
      attendees: ["john@acme.test", "Cass <cfo@acme.test>"],
      location: "Room 4",
    },
    // The owner's own room sees his private event as it is.
    { start: "2026-10-28T09:00:00-06:00", end: "2026-10-28T10:00:00-06:00", title: "Doctor", location: "Clinic" },
  ]);
  expectNothingBeyond(result);
  const [share] = w.events(channelId, "channel.share");
  expect(share.attrs).toEqual({ scope: "google-calendar", level: "full", targetId: agent("jim"), ability: "calendar.day", argKeys: ["date"] });
});

test("once an org member is invited to an owner-only channel, the next share is for org_member", async () => {
  const w = await world();
  const channelId = await johnsRoom(w);
  stubGoogle();
  expect((await check(w, channelId, { requesterId: agent("jim") })).level).toBe("full");
  await inviteSara(w, channelId);
  const after = await check(w, channelId, { requesterId: user("sara") });
  expect(after.level).toBe("free_busy");
  expect(after.events).toBeUndefined();
  expect(w.events(channelId, "channel.share").map((e) => e.attrs.level)).toEqual(["full", "free_busy"]);
});

test("without a Calendar sign-in the tool returns not_connected and makes no request at all", async () => {
  const w = await world({ connected: false });
  const channelId = await directWithJules(w);
  const calls = stubGoogle();
  expect(await check(w, channelId)).toEqual({ status: "not_connected", ability: "calendar.day", plugin: "google-calendar" });
  expect(calls).toHaveLength(0);
  expect(w.events(channelId, "channel.share")).toHaveLength(0);
});

test("a sign-in waiting on the owner again is not_connected, with no request", async () => {
  const w = await world();
  w.b.tables.matePlugins[0].status = "needs_auth";
  const channelId = await directWithJules(w);
  const calls = stubGoogle();
  expect(await check(w, channelId)).toEqual({ status: "not_connected", ability: "calendar.day", plugin: "google-calendar" });
  expect(calls).toHaveLength(0);
});

test("a token Google refuses, with nothing to refresh it with, is not_connected and sends the plugin back to sign-in", async () => {
  const w = await world();
  const channelId = await directWithJules(w);
  const calls = stubGoogle({ status: 401 });
  expect(await check(w, channelId)).toEqual({ status: "not_connected", ability: "calendar.day", plugin: "google-calendar" });
  expect(calls).toHaveLength(1);
  expect(w.b.tables.matePlugins[0].status).toBe("needs_auth");
  expect(w.events(channelId, "channel.share")).toHaveLength(0);
});

test("none returns none without asking Google, and the refusal is a share at none", async () => {
  const w = await world();
  w.policy("none");
  const channelId = await directWithJules(w);
  const calls = stubGoogle();
  expect(await check(w, channelId)).toEqual({ status: "none", ability: "calendar.day" });
  expect(calls).toHaveLength(0);
  const shares = w.events(channelId, "channel.share");
  expect(shares).toHaveLength(1);
  expect(shares[0]).toMatchObject({ senderId: agent("jules"), senderKind: "agent", attrs: { scope: "google-calendar", level: "none", targetId: agent("nora") } });
});

test("every call writes exactly one channel.share event, sent by the mate, and the token is in none of them", async () => {
  const w = await world();
  const channelId = await directWithJules(w);
  stubGoogle();
  for (let i = 1; i <= 3; i++) {
    const result = await check(w, channelId);
    expectNothingBeyond(result);
    expect(w.events(channelId, "channel.share")).toHaveLength(i);
  }
  for (const share of w.events(channelId, "channel.share")) {
    expect(share).toMatchObject({ senderId: agent("jules"), senderKind: "agent", attrs: { scope: "google-calendar", level: "free_busy", targetId: agent("nora") } });
  }
  // Nowhere but the encrypted connection row does the token live.
  const { matePluginConnections, ...rest } = w.b.tables;
  expect(JSON.stringify(rest)).not.toContain(TOKEN);
  expect(JSON.stringify(matePluginConnections)).not.toContain(TOKEN);
});

test("a mate that is not in the channel is refused before anything is read", async () => {
  const w = await world();
  const channelId = await directWithJules(w);
  const calls = stubGoogle();
  await expect(check(w, channelId, { mateId: "mate_sage" })).rejects.toThrow("This mate is not in this channel.");
  // John's Jim is John's, but not in this channel either.
  await expect(check(w, channelId, { mateId: "mate_jim" })).rejects.toThrow("This mate is not in this channel.");
  expect(calls).toHaveLength(0);
  expect(w.events(channelId, "channel.share")).toHaveLength(0);
});

test("the server secret, the date and the zone are checked", async () => {
  const w = await world();
  const channelId = await directWithJules(w);
  stubGoogle();
  await expect(check(w, channelId, { secret: "wrong" })).rejects.toThrow("Invalid server secret");
  await expect(check(w, channelId, { date: "tomorrow" })).rejects.toThrow("is not a date");
  await expect(check(w, channelId, { date: "2026-02-30" })).rejects.toThrow("is not a date");
  await expect(check(w, channelId, { timezone: "Mars/Olympus" })).rejects.toThrow("Unknown time zone");
  await expect(check(w, channelId, { requesterId: "someone" })).rejects.toThrow("Unknown requester");
  // A zone the tool is given wins over the mate's own.
  const result = await check(w, channelId, { timezone: "Europe/London" });
  expect(result.timezone).toBe("Europe/London");
  expect(result.busy[0].start).toBe("2026-10-28T15:00:00+00:00");
});

// --- The pure shaping ---

test("day bounds follow the zone's midnights, clock changes included", () => {
  expect(dayBounds("2026-10-28", "America/Denver")).toEqual({
    startMs: Date.parse("2026-10-28T06:00:00Z"),
    endMs: Date.parse("2026-10-29T06:00:00Z"),
  });
  // The US falls back on Nov 1 2026: a 25-hour day.
  const fallBack = dayBounds("2026-11-01", "America/Denver");
  expect(fallBack.endMs - fallBack.startMs).toBe(25 * 3600_000);
  const kolkata = dayBounds("2026-10-28", "Asia/Kolkata");
  expect(new Date(kolkata.startMs).toISOString()).toBe("2026-10-27T18:30:00.000Z");
  expect(formatInZone(Date.parse("2026-10-28T03:15:00Z"), "Asia/Kolkata")).toBe("2026-10-28T08:45:00+05:30");
  expect(formatInZone(Date.parse("2026-10-28T03:15:00Z"), "UTC")).toBe("2026-10-28T03:15:00+00:00");
});

test("intervals merge where they overlap or touch, and are clipped to the day", () => {
  const window = { startMs: 0, endMs: 100 };
  expect(
    mergeIntervals(
      [
        { startMs: 50, endMs: 60 },
        { startMs: -20, endMs: 10 },
        { startMs: 10, endMs: 20 },
        { startMs: 55, endMs: 58 },
        { startMs: 90, endMs: 130 },
        { startMs: 120, endMs: 140 },
        { startMs: NaN, endMs: 5 },
      ],
      window,
    ),
  ).toEqual([
    { startMs: 0, endMs: 20 },
    { startMs: 50, endMs: 60 },
    { startMs: 90, endMs: 100 },
  ]);
});

test("all-day events keep their dates, and a private event hides its title from anyone but the owner", () => {
  const pages = [{ items: [{ summary: "Holiday", start: { date: "2026-10-28" }, end: { date: "2026-10-29" }, attendees: [{ email: "a@b.c" }] }, ...EVENTS.items] }];
  const summary = eventsAtLevel(pages, "summary", { timeZone: "UTC", audience: "org_member" });
  expect(summary[0]).toEqual({ start: "2026-10-28", end: "2026-10-29", title: "Holiday" });
  const full = eventsAtLevel(pages, "full", { timeZone: "UTC", audience: "org_member" });
  expect(full.find((e) => e.title === "Private event")).toEqual({ start: "2026-10-28T15:00:00+00:00", end: "2026-10-28T16:00:00+00:00", title: "Private event" });
  expect(full.map((e) => e.title)).not.toContain("Declined offsite");
  expect(full.map((e) => e.title)).not.toContain("Old sync");
});

test("dates and zones are validated", () => {
  expect(isDay("2026-10-28")).toBe(true);
  expect(isDay("2026-13-01")).toBe(false);
  expect(isDay("2026-1-01")).toBe(false);
  expect(isTimeZone("America/Denver")).toBe(true);
  expect(isTimeZone("Nowhere/Land")).toBe(false);
  expect(isTimeZone("")).toBe(false);
});
