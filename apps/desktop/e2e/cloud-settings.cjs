// What the stand-in server says to Settings (e2e/cloud.cjs): the web app's own queries, for an organization of three people, and what
// a few changes do to them. The shapes are those of tests/desktop-cloud-settings.test.mjs. Nobody here is real.
const DAY = 86400000, today = Math.floor(Date.now() / DAY) * DAY;

const wallet = (userId, name, used, available) => ({ userId, name, imageUrl: null, isYou: userId === "u1", used, available, percentUsed: Math.round((used / (used + available)) * 100), percentRemaining: Math.round((available / (used + available)) * 100), overageCredits: 0, canSpend: available > 0, blockedReason: available > 0 ? null : "Out of credits" });
const choice = { id: "a/one", label: "One", provider: "a", costPer1MInput: 1, costPer1MOutput: 2 };
const model = (modelId, name, more) => ({ modelId, name, provider: modelId.split("/")[0], tier: "standard", contextLength: 128000, inputModalities: ["text"], outputModalities: ["text"], price1mInput: 1, price1mOutput: 2, supportsTools: true, supportsReasoning: true, supportsStructuredOutputs: true, intelligence: 40, inCatalog: true, ...more });
const mia = { id: "m1", kind: "agent", name: "Mia", ownerName: "Ada Lee" }, bo = { id: "u2", kind: "user", name: "Bo Kim", ownerName: null };

const answers = () => ({
  "billing/creditOps:wallets": { isAdmin: true, period: { start: today - 10 * DAY, end: today + 20 * DAY }, wallets: [wallet("u1", "Ada Lee", 4000, 6000), wallet("u2", "Bo Kim", 10000, 0)] },
  "billing/usage:timeline": { days: Array.from({ length: 30 }, (_, i) => ({ day: today - (29 - i) * DAY, kinds: { Mates: (i * 37) % 200 } })), kinds: ["Mates", "Content"], people: [{ userId: "u1", name: "Ada Lee" }, { userId: "u2", name: "Bo Kim" }], truncatedAt: null },
  "billing/usage:autoSavings": { actualUsd: 1, benchmarkUsd: 4, savedUsd: 3, percentSaved: 75, calls: 12, since: 1, benchmarks: [] },
  "billing/usage:breakdown": { total: 14000, kinds: [{ kind: "Mates", credits: 14000 }], people: [{ userId: "u2", name: "Bo Kim", imageUrl: null, mates: 1, own: 9000, viaMates: 1000, total: 10000 }, { userId: "u1", name: "Ada Lee", imageUrl: null, mates: 1, own: 0, viaMates: 4000, total: 4000 }], mates: [{ mateId: "m1", name: "Mia", deleted: false, shape: "koala", owner: "Ada Lee", credits: 4000 }], truncatedAt: null },
  "billing/usage:events": { page: [{ id: "e1", occurredAt: Date.now() - 60000, person: "Ada Lee", imageUrl: null, site: "Mate turn", kind: "Mates", subject: "Mia", subjectType: "mate", model: "a/one", vendor: "a", credits: 3, status: "settled" }], isDone: true, continueCursor: "end" },
  "ai/models:list": [model("a/one", "A: One"), model("b/two", "B: Two", { intelligence: 20 })],
  "ai/models:inUse": { "a/one": 2 },
  "ai/models:access": {},
  "lib/ai/settings:getEffectiveModelConfig": { canEdit: true, catalog: [choice], groups: [{ key: "generation", label: "Generation", description: "", override: null, selectable: [choice], sites: [{ key: "generation.greeting", label: "Greeting", description: "Says hello", perOrg: true, override: null, effectiveModel: "a/one", ignoredOverride: null, selectable: [choice] }] }] },
  "skills:library": { canEdit: true, skills: [{ ref: "custom:s1", kind: "custom", name: "tone", title: "Tone", description: "When writing", instructions: "Be kind", targets: ["mate"], enabled: true, updatedAt: 5 }] },
  "core/organizations/index:getOrganizationById": { _id: "org1", name: "Lee and Sons", slug: "lee-and-sons", imageUrl: null },
  "core/organizations/main:canDeleteOrganization": true,
  "core/users/memberships:listForOrg": [{ _id: "s1", userId: "u1", role: "owner", status: "active", createdAt: 3 }, { _id: "s2", userId: "u2", role: "member", status: "active", createdAt: 4 }, { _id: "s3", userId: "u3", role: "hiring_manager", status: "active", createdAt: 5 }],
  "core/users/index:getByIds": ({ userIds }) => [{ _id: "u1", firstName: "Ada", lastName: "Lee", email: "ada@example.com" }, { _id: "u2", firstName: "Bo", lastName: "Kim", email: "bo@example.com" }, { _id: "u3", firstName: "Cy", lastName: "Ode", email: "cy@example.com" }].filter((u) => userIds.includes(u._id)),
  "communication/emails/invites:pendingForOrg": [],
  "mates/channelAudit:adminSettings": { ownerOnly: false, floors: ["google-calendar", "slack"].flatMap((scope) => ["owner", "org_member"].map((audience) => ({ scope, audience, floor: null, default: "full" }))) },
  "mates/channelAudit:adminMates": [{ mateId: "m1", name: "Mia", ownerName: "Ada Lee", discoverable: "org" }],
  "mates/requests:adminOverview": { open: [], recent: [], counts: { open: 0, answered: 0, unanswered: 0, medianMinutes: null }, undelivered: [] },
  "mates/channelAudit:adminChannels": { channels: [{ channelId: "c1", type: "public", name: "deals", others: [], purpose: "Quotes", createdBy: bo, chargeTo: bo, members: 2, moreMembers: false, agents: 1, events: 9, createdAt: Date.now() - DAY }], cursor: null },
  "mates/channelAudit:adminLog": { entries: [{ id: "v1", type: "channel.share", kind: "share", at: Date.now() - 60000, channel: { id: "c1", name: "deals", type: "public", others: [] }, sender: mia, target: bo, scope: "google-calendar", level: "summary", reason: null, ability: null, body: "Free at 3" }], cursor: null },
  "billing/queries:getBillingStatus": { credits: { allowance: 10000, pool: 20000, used: 14000, available: 6000, percentUsed: 70, overageCredits: 0, overageUsd: 0 }, planId: "team", planName: "Team", isActive: true, isTrialActive: false, trialDaysRemaining: 0, subscriptionStatus: "active", stripeCustomerId: "cus_x", spendLimit: { maxOverageSpendCentsPerMonth: null, periodMaxOverageSpendCents: null, overageSpendCentsSoFar: 0 }, inactiveReason: null, billingPeriod: { periodStart: today - 10 * DAY, periodEnd: today + 20 * DAY, billingInterval: "monthly", plan: "team" } },
  "mates/phoneRequests:orgOverview": { approval: "admin", pending: [], lines: [] },
  "workspace/apiKeys:list": [{ id: "k1", name: "Till", keyPrefix: "sample_1", isActive: true, createdAt: Date.now() - DAY, usageCount: 4 }],
});

/** A change, made as the server makes it: the list it belongs to comes anew. Undefined when it is none of these. */
function change(s, name, a) {
  const edit = (list, make) => { const next = structuredClone(s.db[list]); make(next); s.set(list, next); return null; };
  switch (name) {
    case "core/organizations/main:updateOrganization": return edit("core/organizations/index:getOrganizationById", (o) => Object.assign(o, { name: a.name }));
    case "core/users/memberships:updateRole": return edit("core/users/memberships:listForOrg", (l) => { l.find((m) => m.userId === a.userId).role = a.role; });
    case "mates/directory:setOrgDiscoveryOwnerOnly": return edit("mates/channelAudit:adminSettings", (v) => { v.ownerOnly = a.ownerOnly; });
    case "billing/mutations:setMaxOverageSpendLimit": return edit("billing/queries:getBillingStatus", (v) => { v.spendLimit.maxOverageSpendCentsPerMonth = a.maxOverageSpendCentsPerMonth; });
    case "ai/models:setEnabled": return edit("ai/models:access", (v) => { v[a.modelId] = a.enabled; });
    case "skills:setSkillEnabled": return edit("skills:library", (v) => { v.skills.find((k) => k.ref === a.ref).enabled = a.enabled; });
    case "workspace/apiKeys:create": edit("workspace/apiKeys:list", (l) => l.unshift({ id: "k2", name: a.name, keyPrefix: "sample_2", isActive: true, createdAt: Date.now(), usageCount: 0 })); return { id: "k2", name: a.name, apiKey: "sample_2-told-once" };
    case "mates/outsideSettings:connect": { const agentId = `o${s.calls.length}`; edit("mates/outsideSettings:list", (l) => l.push({ agentId, name: a.name, kind: a.kind, enabled: true, autoSend: false, hasWebhook: Boolean(a.webhookUrl), watching: false, tasks: [] })); return { agentId, ...(a.kind === "dots" ? {} : { token: "sample_agent-told-once" }) }; }
    case "mates/outsideSettings:setAutoSend": return edit("mates/outsideSettings:list", (l) => { l.find((o) => o.agentId === a.agentId).autoSend = a.on; });
    case "mates/outsideSettings:remove": return edit("mates/outsideSettings:list", (l) => { l.splice(l.findIndex((o) => o.agentId === a.agentId), 1); });
    case "billing/actions:getInvoiceHistory": return { invoices: [{ id: "in1", number: "A-1", status: "paid", amountDue: 0, amountPaid: 4000, currency: "usd", created: today / 1000, hostedInvoiceUrl: "https://pay.test", pdfUrl: null }] };
  }
}

module.exports = { answers, change };
