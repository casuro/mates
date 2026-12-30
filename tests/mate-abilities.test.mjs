import { test, expect } from "bun:test";
import { ABILITIES, abilityArgs, abilityById, abilitySays, argKeysOf, decideReason, decisionAt, decisionSentence, detailFor, displayName, inOwnerVoice, keepPaths, mcpInput } from "../apps/web/convex/lib/mateAbilities.ts";
import { LISTING_TTL_MS, abilitiesForAgent, useAbilityForAgent } from "../apps/web/convex/mates/channelData.ts";
import { decide } from "../apps/web/convex/mates/approvals.ts";
import { DATE, MAIL_TOKEN, SECRET, TOKEN, agent, directWithJules, johnsRoom, stubGoogle, withTestEnv, world } from "./mate-channel-world.mjs";

// The abilities of a mate in a channel:
// the registry's words, the one decision behind list_abilities and
// use_ability, and that a listed ability is a callable one at that level.

withTestEnv();

const list = (w, channelId, call = {}) =>
  abilitiesForAgent._handler(w.b.action, { secret: SECRET, mateId: "mate_jules", channelId, requesterId: agent("nora"), ...call });
const use = (w, channelId, ability, args, call = {}) =>
  useAbilityForAgent._handler(w.b.action, { secret: SECRET, mateId: "mate_jules", channelId, requesterId: agent("nora"), ...call, ability, args });

test("the registry: every ability has a scope, a sign-in, arguments and a sentence per level it can have", () => {
  expect(ABILITIES.map((a) => a.id)).toEqual(["calendar.day", "email.find", "email.thread"]);
  for (const ability of ABILITIES) {
    expect(ability.kind).toBe("read");
    expect(ability.plugin).toBeTruthy();
    expect(ability.args.length).toBeGreaterThan(0);
    expect(Object.keys(ability.levels).length).toBeGreaterThan(0);
    expect(ability.levels[ability.asks]).toBeTruthy();
    for (const text of [ability.says, ability.detail, ...Object.values(ability.levels)]) expect(text).not.toContain("  ");
    // Done through the plugin's tool: every level with words keeps some fields, and no level keeps a link or a raw message.
    if (ability.mcp) {
      for (const level of Object.keys(ability.levels)) expect(ability.mcp.keep[level]?.length).toBeGreaterThan(0);
      for (const paths of Object.values(ability.mcp.keep)) for (const path of paths) expect(path).not.toMatch(/viewUrl|htmlBody|raw/);
    }
  }
  expect(detailFor(abilityById("email.find"), "John", { query: "  Q4   hiring plan " })).toBe('Subjects, senders and dates of email matching "Q4 hiring plan"');
  expect(detailFor(abilityById("calendar.day"), "John", { date: DATE })).toBe(`Event titles and times on ${DATE}`);
  const day = abilityById("calendar.day");
  expect(abilitySays(day, "John")).toBe("look at one day of John's calendar");
  expect(abilityArgs(day, "John")).toBe("date (the day as YYYY-MM-DD, in John's time zone), timezone? (an IANA zone to read the day in, when not John's own)");
  expect(abilityById("calendar.nope")).toBeNull();
});

test("the decision: none before not connected, then ask the owner, then allowed", () => {
  expect(decideReason("none", true)).toBe("none");
  expect(decideReason("none", false)).toBe("none");
  expect(decideReason("free_busy", false)).toBe("not_connected");
  expect(decideReason("ask_owner", false)).toBe("not_connected");
  expect(decideReason("ask_owner", true)).toBe("ask_owner");
  expect(decideReason("free_busy", true)).toBe("allowed");
  expect(decideReason("full", true)).toBe("allowed");
});

test("the sentences are the owner's words, with the owner named", () => {
  const at = (level, reason) => decisionSentence({ ability: "calendar.day", scope: "google-calendar", level, reason }, "John");
  expect(at("free_busy", "allowed")).toBe("can only find out when John is busy that day");
  expect(at("summary", "allowed")).toBe("can see event names and times, no people or places");
  expect(at("full", "allowed")).toBe("can see names, times, people and places");
  expect(at("none", "none")).toBe("nothing from John's calendar here");
  expect(at("ask_owner", "ask_owner")).toBe("needs John's approval each time");
  expect(at("free_busy", "not_connected")).toBe("John has not connected Google Calendar, so there is nothing to share");
});

test("keepPaths keeps the named fields of a structured answer and nothing else, names without addresses, cut to size", () => {
  const answer = {
    threads: [
      { id: "t1", viewUrl: "https://mail.google.com/t1", messages: [{ subject: "Hi", sender: "Vera Park <vera@acme.test>", snippet: "secret", date: "Tue" }, { subject: "Re: Hi", sender: "john@acme.test", date: "Wed" }] },
      { id: "t2", messages: [] },
    ],
    resultCountEstimate: 2,
  };
  expect(keepPaths(answer, ["threads[].id", "threads[].messages[].subject", "threads[].messages[].sender|name"])).toEqual({
    threads: [{ id: "t1", messages: [{ subject: "Hi", sender: "Vera Park" }, { subject: "Re: Hi", sender: "john" }] }, { id: "t2", messages: [] }],
  });
  expect(keepPaths(answer, ["resultCountEstimate", "nothing.here"])).toEqual({ resultCountEstimate: 2 });
  expect(keepPaths("prose", ["threads[].id"])).toEqual({});
  const long = { text: "x".repeat(5000), list: Array.from({ length: 30 }, (_, i) => ({ n: i })) };
  const kept = keepPaths(long, ["text", "list[].n"]);
  expect(kept.text.length).toBeLessThan(4100);
  expect(kept.text).toContain("[cut after 4000 characters]");
  expect(kept.list).toHaveLength(20);
  expect(displayName('"Cass" <cfo@acme.test>')).toBe("Cass");
  expect(displayName("<cfo@acme.test>")).toBe("cfo");
  expect(displayName("Just a name")).toBe("Just a name");
});

test("mcpInput maps the model's arguments onto the tool's, keeps fixed ones, and names what is missing", () => {
  const find = abilityById("email.find");
  expect(mcpInput(find, { query: "  budget line  " })).toEqual({ input: { query: "budget line", pageSize: 10 }, missing: [] });
  expect(mcpInput(find, {})).toEqual({ input: { pageSize: 10 }, missing: ["query"] });
  // A value that is not text goes through as it is (a plugin's own tool may take numbers and flags); the server judges it.
  expect(mcpInput(find, { query: 7 })).toEqual({ input: { query: 7, pageSize: 10 }, missing: [] });
  const thread = abilityById("email.thread");
  expect(mcpInput(thread, { thread: "thread_1", extra: "ignored" })).toEqual({ input: { threadId: "thread_1" }, missing: [] });
});

test("the owner's settings read the same sentences in the owner's own voice, from the level alone", () => {
  const day = abilityById("calendar.day");
  expect(inOwnerVoice(abilitySays(day, "{owner}"))).toBe("look at one day of your calendar");
  expect(inOwnerVoice(decisionSentence(decisionAt(day, "free_busy"), "{owner}"))).toBe("can only find out when you are busy that day");
  expect(inOwnerVoice(decisionSentence(decisionAt(day, "ask_owner"), "{owner}"))).toBe("needs your approval each time");
  expect(inOwnerVoice(decisionSentence(decisionAt(abilityById("email.find"), "none"), "{owner}"))).toBe("nothing from your email here");
  expect(decisionAt(day, "full")).toEqual({ ability: "calendar.day", scope: "google-calendar", level: "full", reason: "allowed" });
});

test("argKeysOf records the names of what was supplied, sorted, and never a value", () => {
  expect(argKeysOf({ timezone: "UTC", date: "2026-10-28", query: undefined })).toEqual(["date", "timezone"]);
  expect(argKeysOf(null)).toEqual([]);
  expect(argKeysOf(["date"])).toEqual([]);
  expect(argKeysOf("date")).toEqual([]);
});

test("list_abilities says the level in force for whoever asked, in the owner's words, and the call agrees", async () => {
  const w = await world();
  const channelId = await directWithJules(w);
  stubGoogle();
  const [day] = await list(w, channelId);
  expect(day).toEqual({
    ability: "calendar.day",
    scope: "google-calendar",
    plugin: "google-calendar",
    pluginName: "Google Calendar",
    level: "free_busy",
    reason: "allowed",
    says: "look at one day of John's calendar",
    args: expect.stringContaining("date (the day as YYYY-MM-DD"),
    sentence: "can only find out when John is busy that day",
  });
  const called = await use(w, channelId, "calendar.day", { date: DATE });
  expect(called.status).toBe("ok");
  expect(called.level).toBe(day.level);
});

test("the list follows the policy, a grant and the sign-in, as the call does", async () => {
  // Ask the owner: listed as such, and the call is pending.
  const asking = await world();
  asking.policy("ask_owner");
  const askChannel = await directWithJules(asking);
  stubGoogle();
  expect((await list(asking, askChannel))[0]).toMatchObject({ level: "ask_owner", reason: "ask_owner", sentence: "needs John's approval each time" });
  expect((await use(asking, askChannel, "calendar.day", { date: DATE })).status).toBe("pending");

  // Nothing: listed as nothing, and the call is a refusal at none.
  const nothing = await world();
  nothing.policy("none");
  const noneChannel = await directWithJules(nothing);
  expect((await list(nothing, noneChannel))[0]).toMatchObject({ level: "none", reason: "none", sentence: "nothing from John's calendar here" });
  expect((await use(nothing, noneChannel, "calendar.day", { date: DATE })).status).toBe("none");

  // A plugin added whose sign-in is gone: listed as not connected, nothing tried.
  const offline = await world();
  const offChannel = await directWithJules(offline);
  offline.b.tables.matePluginConnections = offline.b.tables.matePluginConnections.filter((row) => row.pluginId !== "google-calendar");
  const calls = stubGoogle();
  expect((await list(offline, offChannel))[0]).toMatchObject({ ability: "calendar.day", reason: "not_connected", sentence: expect.stringContaining("not connected Google Calendar") });
  expect((await use(offline, offChannel, "calendar.day", { date: DATE })).status).toBe("not_connected");
  expect(calls.filter((c) => c.url.includes("calendar"))).toHaveLength(0);

  // The owner's own room: everything, for the owner's other mate.
  const own = await world();
  const room = await johnsRoom(own);
  expect((await list(own, room, { requesterId: agent("jim") }))[0]).toMatchObject({ level: "full", reason: "allowed", sentence: "can see names, times, people and places" });
});

test("email.find at summary: subjects, sender names and dates through Gmail's own tool, nothing else, with John's Gmail sign-in", async () => {
  const w = await world();
  w.policy("summary", { scope: "gmail" });
  const channelId = await directWithJules(w);
  const calls = stubGoogle();
  const found = await use(w, channelId, "email.find", { query: "Q4 hiring" });
  expect(found).toEqual({
    status: "ok",
    ability: "email.find",
    level: "summary",
    data: {
      threads: [
        {
          id: "thread_1",
          messageCount: 2,
          messages: [
            { subject: "Q4 hiring plan", sender: "Vera Park", date: "Tue, 27 Oct 2026 09:12:00 -0600" },
            { subject: "Re: Q4 hiring plan", sender: "john", date: "Tue, 27 Oct 2026 10:00:00 -0600" },
          ],
        },
      ],
    },
  });
  const text = JSON.stringify(found);
  for (const leak of ["vera@acme.test", "snippet", "budget line", "viewUrl", "mail.google.com", MAIL_TOKEN, TOKEN]) expect(text).not.toContain(leak);
  // The tool was called with the query and the fixed page size, with the Gmail token, after initialize.
  const mcp = calls.filter((c) => c.url.startsWith("https://gmailmcp.googleapis.com/")).map((c) => JSON.parse(c.init.body));
  expect(mcp.map((b) => b.method)).toEqual(["initialize", "notifications/initialized", "tools/call"]);
  expect(mcp[2].params).toEqual({ name: "search_threads", arguments: { query: "Q4 hiring", pageSize: 10 } });
  expect(calls.every((c) => c.init.headers.Authorization === `Bearer ${MAIL_TOKEN}`)).toBe(true);
  const [share] = w.events(channelId, "channel.share");
  expect(share.attrs).toEqual({ scope: "gmail", level: "summary", targetId: agent("nora"), ability: "email.find", argKeys: ["query"] });
  expect(share.body).toBe("Search the owner's email");
  expect(share.body).not.toContain("Q4");
});

test("email.thread: names only at summary, the text at full, a wrong id is the source's answer and shares nothing", async () => {
  const w = await world();
  w.policy("summary", { scope: "gmail" });
  const channelId = await directWithJules(w);
  stubGoogle();
  const summary = await use(w, channelId, "email.thread", { thread: "thread_1" });
  expect(summary.data.messages.map((m) => Object.keys(m).sort())).toEqual([["date", "sender", "subject"], ["date", "sender", "subject"]]);
  expect(JSON.stringify(summary)).not.toContain("headcount");

  // John raises email to everything for others; the rule reads his one row.
  w.b.tables.mateSharingPolicies.find((row) => row.scope === "gmail").level = "full";
  const full = await use(w, channelId, "email.thread", { thread: "thread_1" });
  expect(full.level).toBe("full");
  expect(full.data.messages[0]).toEqual({
    subject: "Q4 hiring plan",
    sender: "Vera Park <vera@acme.test>",
    toRecipients: ["john@acme.test"],
    date: "Tue, 27 Oct 2026 09:12:00 -0600",
    plaintextBody: "Hi John, the headcount ask is attached. The budget line is the problem. Vera",
  });
  for (const leak of ["htmlBody", "never shared", "raw", "viewUrl"]) expect(JSON.stringify(full)).not.toContain(leak);

  const missing = await use(w, channelId, "email.thread", { thread: "thread_9" });
  expect(missing).toEqual({ status: "failed", ability: "email.thread", message: "Requested entity was not found: thread_9" });
  expect(w.events(channelId, "channel.share")).toHaveLength(2);
  await expect(use(w, channelId, "email.thread", {})).rejects.toThrow("email.thread needs thread");
});

test("email at ask_owner: the request names the ability and what it would share, and a prose-only answer shares nothing", async () => {
  const w = await world();
  w.policy("ask_owner", { scope: "gmail" });
  const channelId = await directWithJules(w);
  stubGoogle();
  const pending = await use(w, channelId, "email.find", { query: "budget" });
  expect(pending.status).toBe("pending");
  const [row] = w.b.tables.mateApprovalRequests;
  expect(row).toMatchObject({ scope: "gmail", level: "summary", ability: "email.find", argKeys: ["query"], detail: 'Subjects, senders and dates of email matching "budget"' });
  const [listed] = (await list(w, channelId)).filter((d) => d.ability === "email.find");
  expect(listed).toMatchObject({ reason: "ask_owner", sentence: "needs John's approval each time" });

  // The default for others is to ask: nothing leaves without the owner's yes, and nothing is fetched.
  const quiet = await world();
  const quietChannel = await directWithJules(quiet);
  const quietCalls = stubGoogle();
  expect((await use(quiet, quietChannel, "email.find", { query: "x" })).status).toBe("pending");
  expect(quietCalls.filter((c) => c.url.startsWith("https://gmailmcp"))).toHaveLength(0);
  expect((await list(quiet, quietChannel)).find((d) => d.ability === "email.find")).toMatchObject({ level: "ask_owner", reason: "ask_owner" });

  // A source answering in prose alone cannot be shaped, so it shares nothing.
  const prose = await world();
  prose.policy("full", { scope: "gmail" });
  const proseChannel = await directWithJules(prose);
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    if (body.method === "initialize") return Response.json({ jsonrpc: "2.0", id: body.id, result: { protocolVersion: "2025-06-18", capabilities: {}, serverInfo: {} } });
    if (!body.id) return new Response(null, { status: 202 });
    return Response.json({ jsonrpc: "2.0", id: body.id, result: { content: [{ type: "text", text: "Here are your threads: ..." }] } });
  };
  const unshaped = await use(prose, proseChannel, "email.find", { query: "x" });
  expect(unshaped.status).toBe("failed");
  expect(unshaped.message).toContain("no structured answer");
  expect(prose.events(proseChannel, "channel.share")).toHaveLength(0);
});

test("an unknown ability is answered, not thrown, and nothing is recorded", async () => {
  const w = await world();
  const channelId = await directWithJules(w);
  stubGoogle();
  expect(await use(w, channelId, "calendar.nope", { date: DATE })).toEqual({ status: "unknown", ability: "calendar.nope" });
  expect(w.events(channelId, "channel.share")).toHaveLength(0);
});

test("the share names the ability and the argument names the model gave, never a value", async () => {
  const w = await world();
  const channelId = await directWithJules(w);
  stubGoogle();
  await use(w, channelId, "calendar.day", { date: DATE, timezone: "Europe/London" });
  const [share] = w.events(channelId, "channel.share");
  expect(share.attrs).toEqual({ scope: "google-calendar", level: "free_busy", targetId: agent("nora"), ability: "calendar.day", argKeys: ["date", "timezone"] });
  expect(JSON.stringify(share.attrs)).not.toContain("Europe/London");
});

test("the list refuses a mate outside the channel and a bad secret, as the call does", async () => {
  const w = await world();
  const channelId = await directWithJules(w);
  await expect(list(w, channelId, { mateId: "mate_sage" })).rejects.toThrow("This mate is not in this channel.");
  await expect(list(w, channelId, { secret: "nope" })).rejects.toThrow("Invalid server secret");
});

// ---- a plugin's tools as abilities ----

const mcpCalls = (calls) => calls.filter((c) => c.url.startsWith("https://gmailmcp")).map((c) => JSON.parse(c.init.body).method);

test("a connected plugin's core tools are abilities, listed from its server, asked about by default, and the listing is kept for an hour", async () => {
  const w = await world();
  const channelId = await directWithJules(w);
  const calls = stubGoogle();
  const listed = await list(w, channelId);
  // Gmail: the two refined views stand in for search_threads and get_thread; list_labels is itself; trash_thread is no core tool.
  const gmail = listed.filter((d) => d.plugin === "gmail");
  expect(gmail.map((d) => d.ability)).toEqual(["email.find", "email.thread", "gmail.list_labels"]);
  expect(gmail.map((d) => d.pluginName)).toEqual(["Gmail", "Gmail", "Gmail"]);
  const labels = gmail.find((d) => d.ability === "gmail.list_labels");
  expect(labels).toMatchObject({
    scope: "gmail",
    level: "ask_owner",
    reason: "ask_owner",
    says: "list the labels in the mailbox",
    args: "includeSystem? (whether system labels are included)",
    sentence: "needs John's approval each time",
  });
  expect(listed.find((d) => d.ability === "calendar.day")).toMatchObject({ plugin: "google-calendar", level: "free_busy", reason: "allowed" });
  // The server was listed once, with John's Gmail token, and kept.
  expect(mcpCalls(calls)).toEqual(["initialize", "notifications/initialized", "tools/list"]);
  expect(w.b.tables.matePluginTools).toHaveLength(1);
  expect(w.b.tables.matePluginTools[0]).toMatchObject({ pluginId: "gmail", ownerId: "user_john" });
  expect(w.b.tables.matePluginTools[0].tools.map((t) => t.name)).toEqual(["search_threads", "get_thread", "list_labels", "trash_thread"]);
  await list(w, channelId);
  expect(mcpCalls(calls).filter((m) => m === "tools/list")).toHaveLength(1);
  w.b.tables.matePluginTools[0].listedAt -= LISTING_TTL_MS + 1;
  await list(w, channelId);
  expect(mcpCalls(calls).filter((m) => m === "tools/list")).toHaveLength(2);
});

test("a plugin's tool runs as itself once the owner says so, for that tool only, and shares what it returns", async () => {
  const w = await world();
  const channelId = await directWithJules(w);
  const calls = stubGoogle();
  await list(w, channelId);
  // Asked about, with the tool named and the server's own words; nothing is run.
  const pending = await use(w, channelId, "gmail.list_labels", { includeSystem: true });
  expect(pending).toMatchObject({ status: "pending", ability: "gmail.list_labels" });
  const [row] = w.b.tables.mateApprovalRequests;
  expect(row).toMatchObject({ scope: "gmail", level: "full", ability: "gmail.list_labels", argKeys: ["includeSystem"], detail: "Run list_labels in Gmail" });
  expect(mcpCalls(calls)).not.toContain("tools/call");
  // Approved: the tool runs with the owner's token, and the whole answer comes back.
  await decide._handler(w.ctx("john"), { approvalId: row._id, decision: "approved" });
  const ran = await use(w, channelId, "gmail.list_labels", { includeSystem: true });
  expect(ran).toEqual({ status: "ok", ability: "gmail.list_labels", level: "full", data: { labels: [{ id: "INBOX", name: "INBOX", type: "system" }, { id: "Label_7", name: "Hiring", type: "user" }] } });
  const call = calls.map((c) => JSON.parse(c.init.body)).find((b) => b.method === "tools/call");
  expect(call.params).toEqual({ name: "list_labels", arguments: { includeSystem: true } });
  const [share] = w.events(channelId, "channel.share");
  expect(share.attrs).toEqual({ scope: "gmail", level: "full", targetId: agent("nora"), ability: "gmail.list_labels", argKeys: ["includeSystem"] });
  // The grant was for list_labels: a search is still asked about, and a tool off the core list, or of no plugin, is unknown.
  expect((await use(w, channelId, "email.find", { query: "x" })).status).toBe("pending");
  expect(await use(w, channelId, "gmail.trash_thread", { threadId: "thread_1" })).toEqual({ status: "unknown", ability: "gmail.trash_thread" });
  expect(await use(w, channelId, "notion.notion-search", { query: "x" })).toEqual({ status: "unknown", ability: "notion.notion-search" });
  // A tool's own name resolves to the view that stands in for it.
  expect((await use(w, channelId, "gmail.search_threads", { query: "x" })).ability).toBe("email.find");
});

test("at a middle level a plugin's tool as itself is asked about, since it has no headline view; at everything it just runs", async () => {
  const w = await world();
  w.policy("summary", { scope: "gmail" });
  const channelId = await directWithJules(w);
  stubGoogle();
  await list(w, channelId);
  expect((await use(w, channelId, "email.find", { query: "x" })).status).toBe("ok");
  const labels = await use(w, channelId, "gmail.list_labels", {});
  expect(labels.status).toBe("pending");
  expect((await list(w, channelId)).find((d) => d.ability === "gmail.list_labels")).toMatchObject({ level: "summary", reason: "ask_owner" });
  w.b.tables.mateSharingPolicies.find((row) => row.scope === "gmail").level = "full";
  expect((await use(w, channelId, "gmail.list_labels", {})).status).toBe("ok");
  expect((await list(w, channelId)).find((d) => d.ability === "gmail.list_labels")).toMatchObject({ level: "full", reason: "allowed", sentence: "can run list_labels in Gmail and share what it returns" });
});

test("a plugin whose server cannot be listed keeps its refined abilities, and an owner with nothing connected has none", async () => {
  const w = await world();
  const channelId = await directWithJules(w);
  stubGoogle({ status: 500 });
  const listed = await list(w, channelId);
  expect(listed.filter((d) => d.plugin === "gmail").map((d) => d.ability)).toEqual(["email.find", "email.thread"]);
  expect(w.b.tables.matePluginTools ?? []).toHaveLength(0);

  const bare = await world({ connected: false });
  const bareChannel = await directWithJules(bare);
  stubGoogle();
  expect(await list(bare, bareChannel)).toEqual([]);
});
