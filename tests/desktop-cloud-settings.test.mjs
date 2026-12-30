import { afterEach, beforeEach, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ConvexError } from "../apps/desktop/node_modules/convex/dist/esm/values/index.js";
import { createCloud } from "../apps/desktop/electron/cloud/index.cjs";
import { phonePriceCents } from "../apps/web/convex/lib/matePhone.ts";
import { SERVER, standIn, until } from "./desktop-cloud-server.mjs";

setDefaultTimeout(30_000);
const DAY = 24 * 60 * 60 * 1000, PIC = "data:image/png;base64,AQID", IMG = "https://img.test/a.png";
const secrets = { encrypt: (t) => t, decrypt: (t) => t };
let dir, s, cloud, news, api, picked, printed, spies;

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "mates-settings-"));
  printed = [];
  spies = ["log", "warn", "error"].map((n) => spyOn(console, n).mockImplementation((...args) => printed.push(args.join(" "))));
  s = standIn(); news = []; picked = null;
  Object.assign(s.db, answers());
  cloud = createCloud({ dir, secrets, server: SERVER, clients: s.clients, fetch: (...args) => (s.upload?.(...args) ?? s.fetch(...args)), settle: 10, openLink: (url) => s.opened.push(url), pickImage: async () => picked, on: { settings: (n) => news.push(n) } });
  cloud.start();
  const done = cloud.signIn();
  await until(() => s.opened.length);
  cloud.openUrl(s.back());
  await done;
  await until(() => cloud.state().link === "ready" && cloud.state().account.admin !== undefined);
  api = cloud.settings;
});
afterEach(async () => { await cloud.close(); for (const spy of spies) spy.mockRestore(); fs.rmSync(dir, { recursive: true, force: true }); });

const wallet = (more) => ({ userId: "u1", name: "Ada Lee", imageUrl: null, isYou: true, used: 250, available: 750, percentUsed: 25, percentRemaining: 75, overageCredits: 0, canSpend: true, blockedReason: null, ...more });
const catalog = { id: "a/one", label: "One", provider: "a", costPer1MInput: 1, costPer1MOutput: 2 };
const principal = (name, ownerName = null) => ({ id: name, kind: ownerName ? "agent" : "user", name, ownerName });
function answers() {
  return {
    "billing/creditOps:wallets": { isAdmin: true, period: { start: 1, end: 9 }, wallets: [wallet(), wallet({ userId: "u2", name: "Bo", imageUrl: IMG, isYou: false, available: 0, percentRemaining: 0, canSpend: false, blockedReason: "Out of credits" })] },
    "billing/usage:timeline": { days: [{ day: DAY, kinds: { Mates: 2, Content: 1 } }, { day: 2 * DAY, kinds: {} }], kinds: ["Mates", "Content"], people: [{ userId: "u1", name: "Ada Lee" }], truncatedAt: null },
    "billing/usage:autoSavings": { actualUsd: 1, benchmarkUsd: 4, savedUsd: 3, percentSaved: 75, calls: 12, since: 1, benchmarks: [{ agent: "Grok Bot", vendor: "xAI", modelId: "x-ai/grok", modelName: "Grok", basis: "why", logo: "/agents/grok-bot.svg", price1mInput: 1, price1mOutput: 2, wouldCostUsd: 4, savedUsd: 3, percentSaved: 75 }] },
    "ai/models:list": [{ modelId: "a/one", name: "A: One", provider: "a", tier: "frontier", contextLength: 1000, inputModalities: ["text"], outputModalities: ["text"], price1mInput: 1, price1mOutput: 2, supportsTools: true, supportsReasoning: false, supportsStructuredOutputs: true, intelligence: 40, inCatalog: true }, { modelId: "b/two", name: "Two", provider: "b", inputModalities: [], outputModalities: [], price1mInput: 0, price1mOutput: 0, supportsTools: false, supportsReasoning: false, supportsStructuredOutputs: false, inCatalog: false }],
    "ai/models:inUse": { "a/one": 2 },
    "ai/models:access": { "b/two": true },
    "lib/ai/settings:getEffectiveModelConfig": { canEdit: true, catalog: [catalog], groups: [
      { key: "generation", label: "Generation", description: "d", override: null, selectable: [catalog], sites: [{ key: "generation.greeting", label: "Greeting", description: "Says hello", perOrg: true, override: "a/one", effectiveModel: "a/one", ignoredOverride: { reason: "Turned off" }, selectable: [catalog] }, { key: "generation.other", label: "Other", description: "", perOrg: false, override: null, effectiveModel: "gone/model", ignoredOverride: null, selectable: [] }] },
      { key: "hidden", label: "Hidden", description: "", override: null, selectable: [], sites: [] },
    ] },
    "skills:library": { canEdit: true, skills: [{ ref: "custom:s1", kind: "custom", name: "tone", title: "Tone", description: "When writing", instructions: "Be kind", targets: ["mate"], enabled: true, updatedAt: 5 }] },
    "core/organizations/index:getOrganizationById": { _id: "org1", name: "Lee and Sons", imageUrl: IMG, stripeCustomerId: "cus_private" },
    "core/organizations/main:canDeleteOrganization": true,
    "core/users/memberships:listForOrg": [{ _id: "s1", userId: "u1", role: "owner", status: "active", createdAt: 3 }, { _id: "s2", userId: "u2", role: "hiring_manager", status: "invited", createdAt: 4 }],
    "core/users/index:getByIds": ({ userIds }) => [{ _id: "u1", firstName: "Ada", lastName: "Lee", email: "ada@example.com", imageUrl: IMG }, { _id: "u2", email: "bo@example.com" }, { _id: "u3", firstName: "Cy", email: "cy@example.com" }].filter((u) => userIds.includes(u._id)),
    "communication/emails/invites:pendingForOrg": [{ _id: "i1", membershipId: "s2", email: "bo@example.com", expired: true, emailStatus: "failed", emailError: "Bounced" }],
    "mates/channelAudit:adminSettings": { ownerOnly: false, floors: [{ scope: "google-calendar", audience: "owner", floor: null, default: "full" }, { scope: "google-calendar", audience: "org_member", floor: "ask_owner", default: "free_busy" }, { scope: "slack", audience: "owner", floor: "summary", default: "full" }, { scope: "slack", audience: "org_member", floor: null, default: "ask_owner" }] },
    "mates/channelAudit:adminMates": [{ mateId: "m1", name: "Mia", ownerName: "Ada Lee", discoverable: "org" }],
    "mates/requests:adminOverview": { open: [{ requestId: "r1", channelId: "c1", asker: "Bo", person: "Ada", mate: "Mia", question: "When?", state: "submitted", waitingOn: "owner", outcome: null, createdAt: 1, updatedAt: 2, late: true }], recent: [{ requestId: "r2", channelId: "c1", asker: "Bo", person: "Ada", mate: "Mia", question: "Who?", state: "completed", waitingOn: null, outcome: "Answered: me", createdAt: 1, updatedAt: 3, late: false }], counts: { open: 1, answered: 1, unanswered: 0, medianMinutes: 4 }, undelivered: [{ deliveryId: "d1", mate: "Mia", type: "message", error: "", attempts: 3, createdAt: 7 }] },
    "billing/queries:getBillingStatus": { credits: { allowance: 1000, pool: 1500, used: 500, available: 1000, percentUsed: 33, overageCredits: 0, overageUsd: 0 }, planId: "team", planName: "Team", isActive: true, isTrialActive: false, trialDaysRemaining: 0, subscriptionStatus: "active", stripeCustomerId: "cus_private", spendLimit: { maxOverageSpendCentsPerMonth: 5000, periodMaxOverageSpendCents: 5000, overageSpendCentsSoFar: 120 }, inactiveReason: null, billingPeriod: { periodStart: 1, periodEnd: 9, billingInterval: "yearly", plan: "team" } },
    "mates/phoneRequests:orgOverview": { approval: "admin", pending: [{ id: "q1", mateName: "Mia", requesterName: "Bo", phoneNumber: "+14155550123", requestedAt: 5 }], lines: [{ id: "l1", mateName: "Max", ownerName: "Ada", phoneNumber: "+14155550124", status: "active", releaseAt: null, billed: true }] },
    "workspace/apiKeys:list": [{ id: "k1", name: "Prod", keyPrefix: "csr_abcd", isActive: true, createdAt: 3, usageCount: 0 }],
  };
}
const refuse = (words) => { throw new ConvexError(words); };
const followed = () => [...s.convex.subs].map((x) => x.name);

test("every page is in the shape the window draws, and says no more than that", async () => {
  expect(cloud.state().account.admin).toBe(true);
  expect(await api.get("usage")).toEqual({
    used: { credits: 250, of: 1000, percent: 25, period: { start: 1, end: 9 } },
    saved: { usd: 3, percent: 75, actualUsd: 1, calls: 12, agents: [{ name: "Grok Bot", logo: "grok-bot", vendor: "x-ai", model: "Grok", basis: "why", priceIn: 1, priceOut: 2, wouldCostUsd: 4, savedUsd: 3 }] },
    days: [{ at: DAY, credits: 3 }, { at: 2 * DAY, credits: 0 }], kinds: ["Mates", "Content"],
  });
  const models = await api.get("models"), one = { id: "a/one", name: "One", provider: "a", priceIn: 1, priceOut: 2 };
  expect(models.models.map((m) => [m.name, m.on, m.uses, m.intelligence])).toEqual([["One", true, 2, 40], ["Two", true, 0, null]]);
  expect(models.work).toEqual([{ key: "generation", name: "Content", model: null, choices: [one], tasks: [
    { key: "generation.greeting", name: "Greeting", about: "Says hello", model: "a/one", runsOn: one, choices: [one], fixed: false, ignored: "Turned off" },
    { key: "generation.other", name: "Other", about: "", model: null, runsOn: { id: "gone/model", name: "model", provider: "gone", priceIn: 0, priceOut: 0 }, choices: [], fixed: true, ignored: null },
  ] }]);
  expect(await api.get("skills")).toEqual({ canChange: true, skills: [{ ref: "custom:s1", own: true, title: "Tone", description: "When writing", instructions: "Be kind", on: true, updatedAt: 5 }] });

  await api.get("organization");
  await until(() => news.at(-1).value.picture, "the logo");
  expect(news.at(-1)).toEqual({ page: "organization", value: { id: "org1", name: "Lee and Sons", slug: "", picture: PIC, canDelete: true } });
  expect((await api.get("members")).people).toEqual([
    { userId: "u1", name: "Ada Lee", email: "ada@example.com", picture: PIC, role: "owner", status: "active", joinedAt: 3, isYou: true, invite: null },
    { userId: "u2", name: "bo@example.com", email: "bo@example.com", picture: null, role: "hiring_manager", status: "invited", joinedAt: 4, isYou: false, invite: { id: "i1", expired: true, email: "failed", error: "Bounced" } },
  ]);

  const mates = await api.get("mates"), names = (cell) => cell.levels.map((l) => l.id);
  expect(mates.limits.map((l) => l.name)).toEqual(["Google Calendar", "Slack"]);
  expect(names(mates.limits[0].cells.owner)).toEqual(["none", "free_busy", "summary", "full"]);
  expect(mates.limits[0].cells.org_member.limit).toBe("ask_owner");
  expect(names(mates.limits[0].cells.org_member)).toContain("ask_owner");
  expect(names(mates.limits[1].cells.owner)).toEqual(["none", "summary", "full"]);
  expect(mates.requests).toMatchObject({ open: 1, medianMinutes: 4, list: [{ state: "waiting on its owner", late: true }, { state: "Answered: me" }], undelivered: [{ tries: 3, error: "unknown" }] });

  expect(await api.get("org-usage")).toEqual({
    wallets: [{ userId: "u1", name: "Ada Lee", picture: null, isYou: true, used: 250, left: 750, percentLeft: 75, overage: 0, canSpend: true, why: null }, { userId: "u2", name: "Bo", picture: PIC, isYou: false, used: 250, left: 0, percentLeft: 0, overage: 0, canSpend: false, why: "Out of credits" }],
    kinds: ["Mates", "Content"], people: [{ userId: "u1", name: "Ada Lee" }],
  });
  expect(await api.get("billing")).toEqual({
    plan: { name: "Team", active: true, why: null, trialDaysLeft: null, renewsAt: 9, interval: "yearly", hasCustomer: true },
    credits: { used: 500, of: 1500, left: 1000, percent: 33, overage: 0, overageUsd: 0 }, overage: { limitCents: 5000, spentCents: 120 },
    phone: { priceCents: phonePriceCents("monthly"), approval: "admin", waiting: [{ id: "q1", mate: "Mia", by: "Bo", phoneNumber: "+14155550123", at: 5 }], lines: [{ id: "l1", mate: "Max", owner: "Ada", phoneNumber: "+14155550124", status: "active", releaseAt: null }] },
  });
  expect(await api.get("api-keys")).toEqual({ keys: [{ id: "k1", name: "Prod", start: "csr_abcd", active: true, createdAt: 3, lastUsedAt: null, uses: 0 }] });
  expect(JSON.stringify(news)).not.toContain("cus_private");
  if (process.env.SETTINGS_SAMPLES) fs.writeFileSync(process.env.SETTINGS_SAMPLES, JSON.stringify(news.filter((n) => n.value)));
});

test("only the open page is followed, and it comes anew by itself", async () => {
  const before = followed().length;
  await api.get("skills");
  expect(followed()).toHaveLength(before + 1);
  s.set("skills:library", { canEdit: false, skills: [] });
  expect(news.at(-1)).toEqual({ page: "skills", value: { canChange: false, skills: [] } });
  await api.get("members");
  expect(followed()).not.toContain("skills:library");
  s.set("core/users/memberships:listForOrg", [{ _id: "s3", userId: "u3", role: "member", status: "active" }]);
  await until(() => news.at(-1).value.people?.[0].name === "Cy");
  expect(news.some((n) => n.page === "members" && n.value.people.some((p) => p.name === "Member"))).toBe(false); // never without their names
  await api.close("skills"); // closed already: the open one stays
  expect(followed()).toHaveLength(before + 3);
  await api.close("members");
  expect(followed()).toHaveLength(before);
  await expect(api.get("else")).rejects.toThrow("no such page");
  await api.openWeb("billing");
  expect(s.opened.at(-1)).toBe("https://app.test/settings/billing");
});

test("another organization ends the page of the first", async () => {
  s.db["core/organizations/utils:getSelectedAccount"] = ({ accountId }) => ({ _id: accountId, name: accountId });
  s.set("core/organizations/index:listForUser", [{ _id: "org1", name: "One" }, { _id: "org2", name: "Two" }]);
  await until(() => cloud.state().account.workspaces.length === 2);
  await api.get("skills");
  s.db["core/auth/index:isOrgAdmin"] = false;
  await cloud.openWorkspace("org2");
  expect(followed()).not.toContain("skills:library");
  await until(() => cloud.state().account.admin === false);
  await expect(api.deleteOrganization("org1")).rejects.toThrow("Another organization is open now.");
  expect(s.calls.some((c) => c.name.includes("removeOrganization"))).toBe(false);
});

test("what the server refuses is said in its words, and what fails is not", async () => {
  s.db["billing/usage:timeline"] = ({ mine }) => (mine ? answers()["billing/usage:timeline"] : null);
  await expect(api.get("org-usage")).rejects.toThrow("Only an owner or an admin");
  expect(news.at(-1)).toEqual({ page: "org-usage", error: "Only an owner or an admin of the organization can see this." });
  s.refuse = { "workspace/apiKeys:list": new ConvexError("Only an owner or admin can manage API keys") };
  await expect(api.get("api-keys")).rejects.toThrow("Only an owner or admin can manage API keys.");
  s.refuse = {};
  expect((await api.get("api-keys")).keys).toHaveLength(1); // asked again
  s.does = () => refuse("Keep one picture model on");
  await expect(api.setModel("a/one", false)).rejects.toThrow("Keep one picture model on.");
  s.does = () => { throw new Error("[CONVEX M(x)] Server Error csr_secret"); };
  await expect(api.setModel("a/one", false)).rejects.toThrow("That could not be saved. Try again.");
  expect(printed.join()).not.toContain("csr_secret");
});

test("calls are read on from where a page ended, over the same days", async () => {
  const asked = [], row = (id, more) => ({ id, occurredAt: 5, person: "Bo", imageUrl: IMG, site: "Mate turn", kind: "Mates", subject: "Mia", subjectType: "mate", model: "a/one", vendor: "a", credits: 3, status: "settled", ...more });
  s.db["billing/usage:events"] = (args) => { asked.push(args); return args.paginationOpts.cursor ? { page: [row("e2", { person: null, credits: null, status: "attempted", subject: null })], isDone: true, continueCursor: "end" } : { page: [row("e1")], isDone: false, continueCursor: "after-e1" }; };
  const first = await api.calls({ mine: false, days: 7, kinds: ["Mates"], people: ["u2"] });
  expect(first.rows).toEqual([{ id: "e1", at: 5, person: { name: "Bo", picture: PIC }, site: "Mate turn", subjectKind: "Mate", subject: "Mia", kind: "Mates", model: "a/one", vendor: "a", credits: 3, state: "done" }]);
  const second = await api.calls({ mine: false, days: 7, kinds: ["Mates"], people: ["u2"], cursor: first.cursor });
  expect(second).toMatchObject({ rows: [{ person: null, subjectKind: null, credits: null, state: "settling" }], cursor: null });
  expect(asked[0]).toMatchObject({ organizationId: "org1", kinds: ["Mates"], userIds: ["u2"] });
  expect(asked[0].endAt - asked[0].startAt).toBe(7 * DAY);
  expect(asked[0].endAt % DAY).toBe(0);
  expect([asked[1].startAt, asked[1].endAt, asked[1].paginationOpts.cursor]).toEqual([asked[0].startAt, asked[0].endAt, "after-e1"]);
  await api.calls({ mine: true, days: 90, people: ["u2"] });
  expect(asked[2].mine).toBe(true);
  expect(asked[2].userIds).toBeUndefined();
  await expect(api.calls({ mine: true, days: 7, cursor: "{" })).rejects.toThrow("from the start again");
});

test("what was spent, the channels and the log are as the web says them", async () => {
  s.db["billing/usage:breakdown"] = { total: 10, humans: 4, agents: 6, unattributed: 0, kinds: [{ kind: "Mates", credits: 10 }], people: [{ userId: "u2", name: "Bo", imageUrl: IMG, mates: 2, own: 4, viaMates: 6, total: 10 }], mates: [{ mateId: "m1", name: "Mia", deleted: false, shape: "koala", color: null, texture: null, owner: "Bo", credits: 6 }, { mateId: "m0", name: "A deleted mate", deleted: true, shape: null, owner: null, credits: 1 }], truncatedAt: null };
  expect(await api.spent(30)).toEqual({ total: 10, kinds: [{ kind: "Mates", credits: 10 }], since: null, people: [{ userId: "u2", name: "Bo", picture: PIC, own: 4, total: 10, mates: 2 }], mates: [{ mateId: "m1", name: "Mia", face: "koala", avatar: null, deleted: false, owner: "Bo", credits: 6 }, { mateId: "m0", name: "A deleted mate", face: null, avatar: null, deleted: true, owner: null, credits: 1 }] });

  let args;
  s.db["mates/channelAudit:adminChannels"] = (a) => { args = a; return { channels: [{ channelId: "c1", type: "direct", name: null, others: ["Bo", "Mia"], purpose: null, createdBy: principal("Ada"), chargeTo: principal("Mia", "Ada"), members: 100, moreMembers: true, agents: 1, events: 9, createdAt: 3 }], cursor: { at: 3, tie: 2 } }; };
  const channels = await api.channels({ type: "direct" });
  expect(channels.rows).toEqual([{ id: "c1", name: "Bo, Mia", type: "direct", purpose: null, openedBy: "Ada", paidBy: "Mia (Ada's mate)", members: 100, more: true, mates: 1, events: 9, createdAt: 3 }]);
  await api.channels({ cursor: channels.cursor });
  expect(args).toEqual({ organizationId: "org1", limit: 10, cursor: { at: 3, tie: 2 } });

  s.db["mates/channelAudit:adminLog"] = (a) => { args = a; return { entries: [
    { id: "v1", type: "channel.share", kind: "share", at: 4, channel: { id: "c1", name: "deals", type: "public", others: [] }, sender: principal("Mia", "Ada"), target: principal("Bo"), scope: "google-calendar", level: "summary", reason: null, ability: null, body: "Free at 3" },
    { id: "v2", type: "directory.find", kind: "lookup", at: 3, channel: null, sender: principal("Mia", "Ada"), target: null, scope: null, level: null, reason: null, ability: null, body: "{\"text\":\"tax\"}" },
  ], cursor: null }; };
  expect(await api.log({ mateId: "m1", kinds: ["share", "lookup"] })).toEqual({ cursor: null, rows: [
    { id: "v1", at: 4, kind: "share", kindName: "Shares", said: "Mia (Ada's mate) shared google calendar (summary) with Bo", text: "Free at 3", where: "deals", channelId: "c1" },
    { id: "v2", at: 3, kind: "lookup", kindName: "Lookups", said: "Mia (Ada's mate) searched for \"tax\"", text: null, where: "Outside channels", channelId: null },
  ] });
  expect(args).toEqual({ organizationId: "org1", limit: 10, mateId: "m1", kinds: ["share", "lookup"] });
});

test("people are invited one by one, and each that failed says why", async () => {
  s.does = (name, a) => (name.endsWith("invites:create") && a.email === "bo@example.com" ? refuse("User is already an active member of this organization") : name.endsWith("issueLink") ? { token: "a/b", email: "x" } : undefined);
  expect(await api.invite({ emails: "Cy@example.com, bo@example.com\nnobody cy@example.com", role: "member" })).toEqual({ sent: ["cy@example.com"], failed: [{ email: "bo@example.com", why: "User is already an active member of this organization." }, { email: "nobody", why: "This is not an email address." }] });
  expect(s.called("communication/emails/invites:create")[0]).toEqual({ orgId: "org1", email: "cy@example.com", role: "member", invitedByUserId: "u1" });
  await expect(api.invite({ emails: "x@y.zz", role: "owner" })).rejects.toThrow("Choose Admin or Member.");
  await expect(api.invite({ emails: " , ", role: "member" })).rejects.toThrow("at least one");
  expect(await api.inviteLink("i1")).toBe("https://app.test/auth/invitation/a%2Fb");
});

test("a person is switched off once, and nobody does it to themselves", async () => {
  await api.setDisabled("u2", false); // is not
  expect(s.called("core/users/memberships:toggleDisabled")).toEqual([]);
  await api.setDisabled("u2", true);
  expect(s.called("core/users/memberships:toggleDisabled")).toEqual([{ orgId: "org1", userId: "u2" }]);
  await api.setRole("u2", "admin");
  expect(s.called("core/users/memberships:updateRole")).toEqual([{ orgId: "org1", userId: "u2", role: "admin" }]);
  for (const act of [() => api.setDisabled("u1", true), () => api.setRole("u1", "member"), () => api.removeMember("u1")]) await expect(act()).rejects.toThrow("yourself");
  await expect(api.setRole("u2", "viewer")).rejects.toThrow("Choose Admin or Member.");
});

test("a new key is told once, and is nowhere else", async () => {
  s.does = (name) => (name.endsWith("apiKeys:create") ? { id: "k2", apiKey: "csr_the-secret", name: "CI", keyPrefix: "csr_the-", createdAt: 1 } : undefined);
  await api.get("api-keys");
  expect(await api.createKey(" CI ")).toEqual({ id: "k2", name: "CI", key: "csr_the-secret" });
  expect(s.called("workspace/apiKeys:create")).toEqual([{ organizationId: "org1", name: "CI" }]);
  await cloud.close(); // what is kept is written now
  const files = fs.readdirSync(dir, { recursive: true }).map((f) => path.join(dir, f)).filter((f) => fs.statSync(f).isFile());
  expect(files.length).toBeGreaterThan(0);
  for (const f of files) expect(fs.readFileSync(f, "utf8")).not.toContain("the-secret");
  expect(JSON.stringify(news) + printed.join()).not.toContain("the-secret");
});

const outside = (agentId, kind, name, more) => ({ agentId, name, kind, enabled: true, autoSend: false, hasWebhook: false, watching: false, tasks: [{ taskId: "t1", title: "Private" }], ...more });

test("the agents outside Mates are there only where the server knows them, with this app's own addresses", async () => {
  expect(cloud.state().outside).toBe(null);
  s.db["mates/outsideSettings:sentSince"] = ({ since }) => (expect(new Date(since).getDay()).toBe(1), [{ agentId: "a1", kind: "grok_bot", tasks: 3 }]);
  s.set("mates/outsideSettings:list", [outside("a1", "grok_bot", "Grok Bot", { lastSeenAt: 5, autoSend: true }), outside("a2", "dots", "Dots", { watching: true, enabled: false })]);
  expect(cloud.state().outside).toEqual(["grok_bot", "dots"]);
  expect(await api.get("outside-agents")).toEqual({ url: `${SERVER.appUrl}/mcp/agents`, dotsUrl: `${SERVER.appUrl}/mcp/dots`, agents: [
    { id: "a1", name: "Grok Bot", kind: "grok_bot", on: true, asks: false, seenAt: 5, watching: false, tasks: 3 }, { id: "a2", name: "Dots", kind: "dots", on: false, asks: true, seenAt: null, watching: true, tasks: null },
  ] });
});

test("without a count the page of agents is still drawn", async () => {
  s.db["mates/outsideSettings:list"] = [outside("a1", "muse", "Muse")];
  s.refuse = { "mates/outsideSettings:sentSince": new Error("Could not find public function for 'mates/outsideSettings:sentSince'.") };
  expect((await api.get("outside-agents")).agents[0]).toMatchObject({ name: "Muse", tasks: null });
});

test("an agent is connected under a name of its own, and its code is told once and is nowhere else", async () => {
  const asked = (name) => s.called(`mates/outsideSettings:${name}`);
  s.db["mates/outsideSettings:sentSince"] = [];
  s.db["mates/outsideSettings:list"] = [outside("a1", "grok_bot", "grok bot"), outside("a2", "grok_bot", "Grok Bot 2")];
  s.does = (name) => (name.endsWith("outsideSettings:connect") ? { agentId: "a3", token: "csr_the-secret" } : name.endsWith("outsideSettings:newToken") ? { token: "csr_the-secret-2", seenBefore: 7 } : undefined);
  await api.get("outside-agents");
  expect(await api.connectAgent({ kind: "grok_bot", webhookUrl: " https://hook.test ", webhookKey: "the-secret-key" })).toEqual({ id: "a3", code: "csr_the-secret" });
  await api.connectAgent({ kind: "muse", webhookUrl: "https://hook.test" });
  expect(asked("connect")).toEqual([{ organizationId: "org1", kind: "grok_bot", name: "Grok Bot 3", webhookUrl: "https://hook.test", webhookKey: "the-secret-key" }, { organizationId: "org1", kind: "muse", name: "Muse" }]);
  await expect(api.connectAgent({ kind: "toString" })).rejects.toThrow("no such agent");
  expect(await api.newAgentCode("a1")).toEqual({ code: "csr_the-secret-2", seenBefore: 7 });
  await api.setAgent("a1", { on: false }); await api.setAgent("a1", { asks: true }); await api.removeAgent("a1");
  expect([asked("setEnabled"), asked("setAutoSend"), asked("remove")]).toEqual([[{ agentId: "a1", enabled: false }], [{ agentId: "a1", on: false }], [{ agentId: "a1" }]]);
  await cloud.close(); // what is kept is written now
  const files = fs.readdirSync(dir, { recursive: true }).map((f) => path.join(dir, f)).filter((f) => fs.statSync(f).isFile());
  expect(files.length).toBeGreaterThan(0);
  for (const f of files) expect(fs.readFileSync(f, "utf8")).not.toContain("the-secret");
  expect(JSON.stringify(news) + printed.join()).not.toContain("the-secret");
});

test("the logo goes up as on the web", async () => {
  expect(await api.chooseLogo()).toBe(false);
  expect(s.calls.some((c) => c.name.includes("storage"))).toBe(false);
  picked = path.join(dir, "logo.svg");
  await expect(api.chooseLogo()).rejects.toThrow("Choose a PNG");
  picked = path.join(dir, "logo.png");
  fs.writeFileSync(picked, "png");
  let sent;
  s.upload = (url, init) => { if (url !== "https://up.test/1") return undefined; sent = init; return Promise.resolve(Response.json({ storageId: "f1" })); };
  s.does = (name) => (name.endsWith("generateUploadUrl") ? { uploadUrl: "https://up.test/1" } : name.endsWith("getStorageUrl") ? "https://img.test/new.png" : undefined);
  expect(await api.chooseLogo()).toBe(true);
  expect([sent.method, sent.headers["content-type"], String(sent.body)]).toEqual(["POST", "image/png", "png"]);
  expect(s.called("core/organizations/main:updateOrganization")).toEqual([{ id: "org1", imageUrl: "https://img.test/new.png" }]);
});

test("the other changes ask the server for exactly what was meant", async () => {
  s.does = (name) => (name.endsWith("adminDisable") ? { releaseAt: 8 } : name.endsWith("getInvoiceHistory") ? { invoices: [{ id: "in1", number: "A-1", status: "paid", amountDue: 0, amountPaid: 2500, currency: "usd", created: 2, hostedInvoiceUrl: "https://pay.test", pdfUrl: null }] } : undefined);
  await api.get("organization");
  await api.renameOrganization(" Lee & Co ");
  await api.moveCredits({ from: "u1", to: "u2", credits: 5 });
  await api.chooseModel("generation", "a/one");
  await api.chooseModel("generation", null);
  await api.saveSkill({ title: "New ", description: "d", instructions: "i" });
  await api.saveSkill({ ref: "custom:s1", title: "Tone", description: "d", instructions: "i" });
  await api.archiveSkill("custom:s1");
  await api.setLimit({ scope: "slack", audience: "owner", level: null });
  await api.setOverageLimit(null);
  await api.declinePhone("q1", " no ");
  expect(await api.switchOffPhone("l1")).toEqual({ releaseAt: 8 });
  expect(await api.invoices()).toEqual([{ id: "in1", number: "A-1", at: 2000, cents: 2500, currency: "usd", status: "paid", url: "https://pay.test", pdf: null }]);
  await api.deleteOrganization("org1");
  const skill = { title: "New", description: "d", instructions: "i", targets: ["mate"] }, o = { organizationId: "org1" };
  expect(s.calls.filter((c) => !/syncUser|markOwner|ensureDefault/.test(c.name))).toEqual([
    { name: "core/organizations/main:updateOrganization", args: { id: "org1", name: "Lee & Co", slug: "lee-co" } },
    { name: "billing/creditOps:transfer", args: { ...o, fromUserId: "u1", toUserId: "u2", credits: 5 } },
    { name: "lib/ai/settings:setOverride", args: { ...o, key: "generation", model: "a/one" } },
    { name: "lib/ai/settings:clearOverride", args: { ...o, key: "generation" } },
    { name: "skills:createSkill", args: { ...o, ...skill } },
    { name: "skills:updateSkill", args: { ...skill, skillId: "s1", title: "Tone" } },
    { name: "skills:archiveSkill", args: { skillId: "s1" } },
    { name: "mates/policy:setOrgFloor", args: { ...o, scope: "slack", audience: "owner", level: null } },
    { name: "billing/mutations:setMaxOverageSpendLimit", args: { ...o, maxOverageSpendCentsPerMonth: null } },
    { name: "mates/phoneRequests:decline", args: { requestId: "q1", reason: "no" } },
    { name: "mates/phoneActions:adminDisable", args: { numberId: "l1" } },
    { name: "billing/actions:getInvoiceHistory", args: o },
    { name: "core/organizations/main:removeOrganization", args: { id: "org1" } },
  ]);
  for (const act of [() => api.moveCredits({ from: "u1", to: "u1", credits: 5 }), () => api.moveCredits({ from: "u1", to: "u2", credits: 1.5 }), () => api.setOverageLimit(-1), () => api.createKey(" ")]) await expect(act()).rejects.toThrow();
  const file = await api.skillFile({ title: "Tone", description: "When writing", instructions: "Be kind" });
  expect(await api.readSkillFile(file)).toEqual({ title: "Tone", description: "When writing", instructions: "Be kind" });
});
