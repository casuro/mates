import type { ApiKeysSettings, BillingSettings, ChannelRow, Invoice, LogKind, LogRow, MatesSettings, Member, MembersSettings, OrganizationSettings, OrgUsageSettings, Paged, Person, SettingsApi, SettingsPageId, SharingLevel, Spent, UsageCall } from "./types";

// Sample data for the six admin pages of Settings, a small bakery's. &settings=empty, and &billing=trial | none | uncapped | over.
const q = new URLSearchParams(location.search), empty = q.get("settings") === "empty", bill = q.get("billing");
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR, now = Date.now();
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
let n = 0;
const id = (p: string) => `${p}-new${++n}`;

const who = (userId: string, name: string): Person => ({ userId, name, picture: null });
const LENA = who("u1", "Lena Brandt"), JONAS = who("u2", "Jonas Weber"), PRIYA = who("u3", "Priya Nair"), TOMAS = who("u4", "Tomas Novak"), MARIE = who("u5", "Marie Duval");
const FACES = [{ mateId: "m1", name: "Mila", face: "red-panda", owner: LENA }, { mateId: "m2", name: "Otto", face: "elephant", owner: LENA }, { mateId: "m3", name: "Pip", face: "penguin", owner: JONAS }, { mateId: "m4", name: "Kaya", face: "koala", owner: PRIYA }];

/** A list a page at a time; the cursor is where the next one starts. */
const paged = <T,>(rows: T[], size: number, cursor?: string): Paged<T> => { const at = Number(cursor ?? 0); return { rows: rows.slice(at, at + size), cursor: at + size < rows.length ? String(at + size) : null }; };

export function adminSettings(say: (page: SettingsPageId) => void) {
  const org: OrganizationSettings = { id: "w1", name: "Corner Bakery", slug: "corner-bakery", picture: null, canDelete: true };

  let people: Member[] = [
    { ...LENA, email: "lena@cornerbakery.example", role: "owner", status: "active", joinedAt: now - 210 * DAY, isYou: true, invite: null },
    ...(empty ? [] : [
      { ...JONAS, email: "jonas@cornerbakery.example", role: "admin", status: "active", joinedAt: now - 190 * DAY, isYou: false, invite: null },
      { ...PRIYA, email: "priya@cornerbakery.example", role: "member", status: "active", joinedAt: now - 64 * DAY, isYou: false, invite: null },
      { ...MARIE, email: "marie@cornerbakery.example", role: "hiring_manager", status: "active", joinedAt: now - 400 * DAY, isYou: false, invite: null },
      { ...TOMAS, email: "tomas@cornerbakery.example", role: "member", status: "disabled", joinedAt: now - 120 * DAY, isYou: false, invite: null },
      { ...who("u6", ""), email: "aisha@cornerbakery.example", role: "member", status: "invited", joinedAt: null, isYou: false, invite: { id: "i1", expired: false, email: "sent", error: null } },
      { ...who("u7", ""), email: "a.very.long.name.for.the.early.shift@cornerbakery.example", role: "member", status: "invited", joinedAt: null, isYou: false, invite: { id: "i2", expired: true, email: "sent", error: null } },
      { ...who("u8", ""), email: "bram@cornerbakery.exmple", role: "admin", status: "invited", joinedAt: null, isYou: false, invite: { id: "i3", expired: false, email: "failed", error: "The address does not exist." } },
    ] satisfies Member[]),
    ...Array.from({ length: Number(q.get("people") ?? 0) }, (_, i): Member => ({ ...who(`p${i}`, `Baker ${i + 1}`), email: `baker${i + 1}@cornerbakery.example`, role: "member", status: "active", joinedAt: now - i * DAY, isYou: false, invite: null })),
  ];
  const person = (userId: string) => { const p = people.find((x) => x.userId === userId); if (!p) throw new Error("This person is no longer a member."); return p; };

  const LEVEL: Record<SharingLevel, string> = { none: "Nothing", free_busy: "Free/busy", summary: "Summary", full: "Everything", ask_owner: "Ask the owner" };
  const levels = (calendar = false) => (["none", ...(calendar ? ["free_busy"] : []), "summary", "full"] as SharingLevel[]).map((l) => ({ id: l, name: LEVEL[l] }));
  const limit = (scope: string, name: string, others: SharingLevel | null = null) => ({ scope, name, cells: { owner: { limit: null, levels: levels(scope === "google-calendar") }, org_member: { limit: others, levels: levels(scope === "google-calendar") } } }) as MatesSettings["limits"][number];
  const mates: MatesSettings = {
    ownerOnly: false,
    limits: [limit("google-calendar", "Google Calendar", "free_busy"), limit("gmail", "Gmail", "none"), limit("google-drive", "Google Drive", "summary"), limit("notion", "Notion"), limit("slack", "Slack")],
    mates: empty ? [] : FACES.map((m) => ({ mateId: m.mateId, name: m.name, owner: m.owner.name })),
    requests: empty ? { open: 0, answered: 0, unanswered: 0, medianMinutes: null, list: [], undelivered: [] } : {
      open: 2, answered: 14, unanswered: 1, medianMinutes: 12,
      list: [
        { id: "r1", asker: "Jonas Weber", person: "Priya Nair", mate: "Pip", question: "Can you cover the early shift on Saturday?", state: "waiting on its owner", late: false, at: now - 9 * MIN },
        { id: "r2", asker: "Lena Brandt", person: "Jonas Weber", mate: "Mila", question: "Which flour did we use for the rye loaf in November, and is there enough of it left for the three orders before the new year?", state: "waiting on another mate", late: true, at: now - 27 * HOUR },
        { id: "r3", asker: "Priya Nair", person: "Lena Brandt", mate: "Kaya", question: "What time does the delivery come on Monday?", state: "answered", late: false, at: now - 2 * DAY },
      ],
      undelivered: [{ id: "d1", mate: "Otto", type: "message", tries: 3, error: "It could not be reached.", at: now - 3 * DAY }],
    },
  };
  const channels: ChannelRow[] = empty ? [] : Array.from({ length: 13 }, (_, i) => {
    const [name, type, purpose] = ([["Early shift", "public", "Who opens, and when"], ["Orders for the holidays", "public", null], ["Mila and Pip", "direct", null], ["Suppliers", "private", "Prices and deliveries"], ["Menu for January", "public", null]] as const)[i % 5];
    return { id: `c${i}`, name: i < 5 ? name : `${name} ${Math.floor(i / 5) + 1}`, type, purpose, openedBy: i % 2 ? "Lena Brandt" : "Mila (Lena Brandt's mate)", paidBy: "Lena Brandt", members: 2 + (i % 4), more: i === 1, mates: 1 + (i % 2), events: 1_240 >> i, createdAt: now - (i * 3 + 0.2) * DAY };
  });
  const LOG: [LogKind, string, string, string | null][] = [
    ["share", "Shares", "Mila (Lena Brandt's mate) shared google calendar (free/busy) with Pip (Jonas Weber's mate)", null],
    ["message", "Messages", "Pip (Jonas Weber's mate) posted", "Saturday is covered. Priya starts at 5, and Jonas brings the van back by 9."],
    ["refusal", "Refusals", "Kaya (Priya Nair's mate) was not woken for Mila (Lena Brandt's mate): the channel's hourly turns were spent", null],
    ["lookup", "Lookups", "Mila (Lena Brandt's mate) searched for \u201cwho orders the flour\u201d", null],
    ["approval", "Approvals", "Lena Brandt approved sharing gmail (summary) with Pip (Jonas Weber's mate)", null],
    ["membership", "Members", "Jonas Weber opened the channel", null],
  ];
  const log: (LogRow & { mateId: string })[] = empty ? [] : Array.from({ length: 34 }, (_, i) => {
    const [kind, kindName, said, text] = LOG[i % LOG.length], c = kind === "lookup" ? null : channels[i % 4];
    return { id: `l${i}`, at: now - i * i * 11 * MIN - 2 * MIN, kind, kindName, said, text, where: c?.name ?? "Outside channels", channelId: c?.id ?? null, mateId: FACES[i % 4].mateId };
  });

  const wallets: OrgUsageSettings["wallets"] = [
    { ...LENA, isYou: true, used: 37_600, left: 12_400, percentLeft: 25, overage: 0, canSpend: true, why: null },
    { ...JONAS, isYou: false, used: 8_150, left: 41_850, percentLeft: 84, overage: 0, canSpend: true, why: null },
    { ...PRIYA, isYou: false, used: 50_000, left: 0, percentLeft: 0, overage: 1_320, canSpend: false, why: "Out of credits" },
    { ...MARIE, isYou: false, used: 0, left: 50_000, percentLeft: 100, overage: 0, canSpend: true, why: null },
  ];
  if (empty) wallets.splice(1);
  if (bill === "uncapped") for (const w of wallets) Object.assign(w, { left: null, percentLeft: null, canSpend: true, why: null });
  const KINDS = empty ? [] : ["Mates", "Calls", "Content", "Research"];
  const spentIn = (days: 7 | 30 | 90): Spent => {
    if (empty) return { total: 0, kinds: [], people: [], mates: [], since: null };
    const x = (v: number) => Math.round((v * days) / 30);
    return {
      total: x(95_750), kinds: [{ kind: "Mates", credits: x(71_200) }, { kind: "Calls", credits: x(14_300) }, { kind: "Content", credits: x(8_050) }, { kind: "Research", credits: x(2_200) }],
      people: [{ ...PRIYA, own: x(9_100), total: x(50_000), mates: 1 }, { ...LENA, own: x(4_400), total: x(37_600), mates: 2 }, { ...JONAS, own: x(1_050), total: x(8_150), mates: 1 }],
      mates: [...FACES.map((m, i) => ({ mateId: m.mateId, name: m.name, face: m.face, deleted: false, owner: m.owner.name, credits: x([24_700, 8_500, 7_100, 38_900][i]) })).sort((a, b) => b.credits - a.credits), { mateId: "m9", name: "Bruno", face: null, deleted: true, owner: "Tomas Novak", credits: x(2_000) }],
      since: days === 90 ? now - 71 * DAY : null,
    };
  };
  const USED = [["Answers", "z-ai/glm-5.3-flash", "z-ai", "Mates"], ["Phone call", "openai/gpt-realtime-3", "openai", "Calls"], ["Drafts of a mate", "google/gemini-3.7-flash", "google", "Content"], ["Web research", "anthropic/claude-opus-5-6", "anthropic", "Research"]];
  const calls: UsageCall[] = empty ? [] : Array.from({ length: 130 }, (_, i) => {
    const [site, model, vendor, kind] = USED[[0, 0, 1, 0, 2, 0, 3][i % 7]], m = FACES[i % 4];
    return { id: `u${i}`, at: now - i * 5 * HOUR - 4 * MIN, person: i % 11 === 10 ? null : m.owner, site, subjectKind: kind === "Content" ? null : "Mate", subject: kind === "Content" ? null : m.name, kind, model, vendor, credits: i === 0 || i === 5 ? null : i === 3 ? 0.4 : 12 + ((i * 137) % 900), state: i === 0 ? "settling" : i === 5 ? "failed" : "done" };
  });

  const end = now + 11 * DAY;
  const billing: BillingSettings = {
    plan: bill === "trial" ? { name: "Starter", active: true, why: null, trialDaysLeft: 12, renewsAt: null, interval: "trial", hasCustomer: false }
      : bill === "none" ? { name: "Starter", active: false, why: "Your free trial has ended. Choose a plan to go on.", trialDaysLeft: null, renewsAt: null, interval: null, hasCustomer: false }
      : { name: bill === "uncapped" ? "Enterprise" : "Team", active: true, why: null, trialDaysLeft: null, renewsAt: end, interval: "yearly", hasCustomer: true },
    credits: bill === "uncapped" ? { used: 95_750, of: null, left: null, percent: 0, overage: 0, overageUsd: 0 } : { used: bill === "over" ? 200_000 : 95_750, of: 200_000, left: bill === "over" ? 0 : 104_250, percent: bill === "over" ? 100 : 48, overage: 1_320, overageUsd: 5 },
    overage: bill && bill !== "over" ? null : { limitCents: 5_000, spentCents: 500 },
    phone: {
      priceCents: 500, approval: "admin",
      waiting: empty ? [] : [{ id: "w1", mate: "Kaya", by: "Priya Nair", phoneNumber: "+15105550142", at: now - DAY }],
      lines: empty ? [] : [{ id: "l1", mate: "Mila", owner: "Lena Brandt", phoneNumber: "+14155550117", status: "active", releaseAt: null }, { id: "l2", mate: "Pip", owner: "Jonas Weber", phoneNumber: "+14155550163", status: "releasing", releaseAt: end }],
    },
  };
  const invoices: Invoice[] = empty ? [] : [["paid", 20_000], ["open", 1_000], ["paid", 20_000], ["void", 20_000]].map(([status, cents], i) => ({ id: `in${i}`, number: `CB-00${41 - i}`, at: now - (19 + i * 30) * DAY, cents: cents as number, currency: "usd", status: status as string, url: "https://invoice.example/view", pdf: i === 3 ? null : "https://invoice.example/pdf" }));

  let keys: ApiKeysSettings["keys"] = empty ? [] : [
    { id: "k1", name: "Till in the shop", start: "sample_4f7a", active: true, createdAt: now - 80 * DAY, lastUsedAt: now - 2 * HOUR, uses: 18_402 },
    { id: "k2", name: "Order form on the website", start: "sample_91cc", active: true, createdAt: now - 12 * DAY, lastUsedAt: null, uses: 0 },
    { id: "k3", name: "Old bookkeeping", start: "sample_0b2e", active: false, createdAt: now - 420 * DAY, lastUsedAt: now - 200 * DAY, uses: 96 },
  ];

  const pages = {
    organization: () => org, members: (): MembersSettings => ({ people }), mates: () => mates,
    "org-usage": (): OrgUsageSettings => ({ wallets, kinds: KINDS, people: empty ? [] : [LENA, JONAS, PRIYA].map(({ userId, name }) => ({ userId, name })) }),
    billing: () => billing, "api-keys": (): ApiKeysSettings => ({ keys }),
  };
  const done = async (page: SettingsPageId, change: () => void) => { await wait(350); change(); say(page); };

  const api: Pick<SettingsApi, "calls" | "spent" | "moveCredits" | "renameOrganization" | "chooseLogo" | "deleteOrganization" | "invite" | "inviteLink" | "resendInvite" | "setRole" | "setDisabled" | "removeMember" | "setOwnerOnly" | "setLimit" | "channels" | "log" | "invoices" | "setOverageLimit" | "setPhoneApproval" | "declinePhone" | "switchOffPhone" | "createKey" | "deactivateKey" | "deleteKey"> = {
    async calls({ days, kinds, people: by, cursor }) { await wait(400); return paged(calls.filter((c) => c.at > now - days * DAY && (!kinds?.length || kinds.includes(c.kind)) && (!by?.length || (!!c.person && [LENA, JONAS, PRIYA].some((p) => p.name === c.person!.name && by.includes(p.userId))))), 50, cursor); },
    async spent(days) { await wait(500); return spentIn(days); },
    async moveCredits({ from, to, credits }) {
      const a = wallets.find((w) => w.userId === from)!, b = wallets.find((w) => w.userId === to)!;
      if ((a.left ?? Infinity) < credits) { await wait(300); throw new Error(`${a.name} has ${(a.left ?? 0).toLocaleString("en-US")} credits left.`); }
      await done("org-usage", () => { for (const [w, by] of [[a, -credits], [b, credits]] as const) if (w.left !== null) { w.left += by; w.percentLeft = Math.min(100, Math.round((w.left / (w.left + w.used)) * 100)); w.canSpend = w.left > 0; w.why = w.left > 0 ? null : "Out of credits"; } });
    },
    renameOrganization: (name) => done("organization", () => { org.name = name; }),
    async chooseLogo() { await done("organization", () => { org.picture = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 36 36"><rect width="36" height="36" fill="#feb300"/><circle cx="18" cy="18" r="9" fill="#fff"/></svg>')}`; }); return true; },
    async deleteOrganization() { await wait(400); throw new Error("Nothing is deleted in the sample."); },
    async invite({ emails, role }) {
      await wait(500);
      const all = [...new Set(emails.toLowerCase().split(/[\s,;]+/).filter(Boolean))], failed = all.filter((e) => people.some((p) => p.email === e && p.status === "active")).map((email) => ({ email, why: "User is already an active member of this organization" }));
      const sent = all.filter((e) => !failed.some((f) => f.email === e));
      people = [...people.filter((p) => !sent.includes(p.email)), ...sent.map((email): Member => ({ ...who(id("u"), ""), email, role, status: "invited", joinedAt: null, isYou: false, invite: { id: id("i"), expired: false, email: "sending", error: null } }))];
      say("members");
      return { sent, failed };
    },
    async inviteLink(i) { await wait(200); return `https://mates.example/auth/invitation/${i}`; },
    resendInvite: (i) => done("members", () => { people = people.map((p) => (p.invite?.id === i ? { ...p, invite: { ...p.invite, expired: false, email: "sending", error: null } } : p)); }),
    setRole: (u, role) => done("members", () => { person(u).role = role; }),
    setDisabled: (u, off) => done("members", () => { person(u).status = off ? "disabled" : "active"; }),
    removeMember: (u) => done("members", () => { people = people.filter((p) => p.userId !== u); }),
    setOwnerOnly: (on) => done("mates", () => { mates.ownerOnly = on; }),
    setLimit: ({ scope, audience, level }) => done("mates", () => { mates.limits.find((l) => l.scope === scope)!.cells[audience].limit = level; }),
    async channels({ type, cursor }) { await wait(400); return paged(channels.filter((c) => !type || c.type === type), 10, cursor); },
    async log({ mateId, channelId, kinds, cursor }) { await wait(400); return paged(log.filter((l) => (!mateId || l.mateId === mateId) && (!channelId || l.channelId === channelId) && (!kinds?.length || (l.kind && kinds.includes(l.kind)))), 10, cursor); },
    async invoices() { await wait(700); return invoices; },
    setOverageLimit: (cents) => done("billing", () => { if (billing.overage) billing.overage.limitCents = cents; }),
    setPhoneApproval: (to) => done("billing", () => { billing.phone.approval = to; }),
    declinePhone: (r) => done("billing", () => { billing.phone.waiting = billing.phone.waiting.filter((w) => w.id !== r); }),
    async switchOffPhone(l) { await done("billing", () => { Object.assign(billing.phone.lines.find((x) => x.id === l)!, { status: "releasing", releaseAt: end }); }); return { releaseAt: end }; },
    async createKey(name) { const made = id("k"); await done("api-keys", () => { keys = [{ id: made, name, start: "sample_new0", active: true, createdAt: Date.now(), lastUsedAt: null, uses: 0 }, ...keys]; }); return { id: made, name, key: "sample_new0-this-is-not-a-real-key" }; },
    deactivateKey: (k) => done("api-keys", () => { keys = keys.map((x) => (x.id === k ? { ...x, active: false } : x)); }),
    deleteKey: (k) => done("api-keys", () => { keys = keys.filter((x) => x.id !== k); }),
  };
  return { pages, api };
}
