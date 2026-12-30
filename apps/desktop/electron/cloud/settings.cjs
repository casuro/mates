// Settings of the open organization: the web app's pages (apps/web/src/app/settings), in the shapes of `SettingsApi` in src/types.ts.
// The queries and mutations are the web's own, so who may see and do what is the server's to say. Only the page that is open is
// followed; the long lists are read a page at a time. Nothing here is kept on the computer or logged, a new API key and an agent's code least of all.

const fs = require("node:fs");
const path = require("node:path");
const { shareOf, weekOf } = require("./usage.cjs");

const PAGES = ["usage", "models", "skills", "outside-agents", "organization", "members", "mates", "org-usage", "billing", "api-keys"];
/** Not on a server of the person's own: it has one person, and nothing there is charged (EDITIONS.md). */
const NOT_OWN = ["members", "billing"];
const DAY = 24 * 60 * 60 * 1000;
const CALLS = 50, ROWS = 10; // a page of calls, and of channels and the log
const ADMINS = "Only an owner or an admin of the organization can see this.";
const FAILED = "That could not be saved. Try again.";
const UNREAD = "This could not be read. Try again.";
/** The kinds of work the web's Models page lists (models/task-cards.tsx), by the server's key. */
const WORK = { generation: "Content" };
const SUBJECTS = { challenge: "Candidate", simulationInstance: "Episode", mate: "Mate", case: "Case", job: "Job" };
const WAITING = { owner: "waiting on its owner", asker: "waiting on whoever asked", child: "waiting on another mate" };
/** The agents outside Casuro, by the server's key, and what one is called until there are two of it. */
const OUTSIDE = { grok_bot: "Grok Bot", muse: "Muse", dots: "Dots" };
const IMAGES = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif" };
const LOGO_MAX = 5_000_000;

/** What the window hands back to read on from. */
const mark = (cursor) => (cursor ? JSON.stringify(cursor) : null);
function marked(text) { if (!text) return null; try { return JSON.parse(text); } catch { throw new Error("This list has to be read from the start again."); } }
const slugOf = (name) => name.toLowerCase().trim().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
const or = (value) => value ?? null;

/**
 *   api, rules, ask, watch, words   as in index.cjs
 *   home       () => the open organization, or null;  me  () => the person's own id there
 *   pictures   pictures.cjs;  faceOf  a mate's character;  avatarOf  its own avatar, or null
 *   pickImage  () => the path of a picture the person chose, or null
 *   own        () => whether the server is the person's own
 *   on         (news) as `SettingsNews`
 */
function createSettings({ api, rules, ask, watch, words, home, organization, me, pictures, faceOf, avatarOf = () => null, pickImage, openLink, appUrl, fetch, own = () => false, on = () => {}, now = Date.now }) {
  let asked = 0;
  let open = null; // the page followed: { page, home, asked: Map(name -> { key, stops }), answers, failed, value, first, resolve, reject }

  const there = (page) => PAGES.includes(page) && !(own() && NOT_OWN.includes(page));
  const org = () => { const id = home(); if (!id) throw new Error("Your account has no organization yet."); return id; };
  const here = () => ({ organizationId: org() });
  const change = async (fn, args, otherwise = FAILED) => void (await ask("mutation", fn, args, otherwise));
  const need = (value, why = ADMINS) => { if (value === null || value === undefined) throw new Error(why); return value; };

  // ---- the pages: what each asks, and what it makes of the answers ----

  const choice = (m) => ({ id: m.id, name: m.label, provider: m.provider, priceIn: m.costPer1MInput, priceOut: m.costPer1MOutput });

  const pages = {
    usage: {
      asks: (o) => ({ wallets: [api().billing.creditOps.wallets, o], timeline: [api().billing.usage.timeline, { ...o, mine: true }], ...(own() ? {} : { saved: [api().billing.usage.autoSavings, { ...o, mine: true }] }) }),
      make({ wallets, timeline, saved }) {
        need(timeline, "You are not a member of this organization.");
        const mine = wallets?.wallets.find((w) => w.isYou);
        return {
          used: mine ? { credits: mine.used, of: mine.available === null ? null : mine.used + Math.max(0, mine.available), percent: mine.available === null ? 0 : shareOf(mine.used, Math.max(0, mine.available), mine.percentUsed), period: or(wallets.period) } : null,
          saved: !saved ? null : {
            usd: Math.max(0, saved.savedUsd), percent: saved.calls > 0 ? Math.min(100, Math.max(0, saved.percentSaved)) : 0, actualUsd: saved.actualUsd, calls: saved.calls,
            agents: saved.benchmarks.map((b) => ({ name: b.agent, logo: b.logo ? path.basename(b.logo, path.extname(b.logo)) : null, vendor: b.modelId.split("/")[0], model: b.modelName, basis: b.basis, priceIn: b.price1mInput, priceOut: b.price1mOutput, wouldCostUsd: b.wouldCostUsd, savedUsd: b.savedUsd })),
          },
          days: timeline.days.map((d) => ({ at: d.day, credits: Object.values(d.kinds).reduce((sum, n) => sum + n, 0) })),
          kinds: timeline.kinds,
        };
      },
    },

    models: {
      asks: (o) => ({ list: [api().ai.models.list, { all: true }], uses: [api().ai.models.inUse, o], access: [api().ai.models.access, o], config: [api().lib.ai.settings.getEffectiveModelConfig, o] }),
      make({ list, uses, access, config }) {
        const known = (id) => { const m = config.catalog.find((c) => c.id === id); return m ? choice(m) : { id, name: id.slice(id.indexOf("/") + 1), provider: id.split("/")[0], priceIn: 0, priceOut: 0 }; };
        return {
          canChange: config.canEdit,
          models: list.map((m) => ({
            id: m.modelId, name: rules().shortModelName(m.name), provider: m.provider, tier: or(m.tier), about: or(m.description), on: access[m.modelId] ?? m.inCatalog, uses: uses[m.modelId] ?? 0,
            input: m.inputModalities, output: m.outputModalities, context: or(m.contextLength), maxOutput: or(m.maxCompletionTokens),
            priceIn: m.price1mInput, priceOut: m.price1mOutput, priceCacheRead: or(m.price1mCacheRead),
            speed: or(m.outputTokensPerSecond), intelligence: or(m.intelligence), coding: or(m.codingIndex), math: or(m.mathIndex), firstToken: or(m.timeToFirstTokenSeconds), costPerTaskUsd: or(m.costPerTask),
            tools: m.supportsTools, reasoning: m.supportsReasoning, structured: m.supportsStructuredOutputs,
          })),
          work: config.groups.filter((g) => WORK[g.key]).map((g) => ({
            key: g.key, name: WORK[g.key], model: g.override ? known(g.override) : null, choices: g.selectable.map(choice),
            tasks: g.sites.map((t) => ({ key: t.key, name: t.label, about: t.description, model: t.override, runsOn: known(t.effectiveModel), choices: t.selectable.map(choice), fixed: !t.perOrg, ignored: or(t.ignoredOverride?.reason) })),
          })),
        };
      },
    },

    skills: {
      asks: (o) => ({ library: [api().skills.library, o] }),
      make: ({ library }) => ({ canChange: library.canEdit, skills: library.skills.map((k) => ({ ref: k.ref, own: k.kind === "custom", title: k.title, description: k.description, instructions: k.instructions, on: k.enabled, updatedAt: k.updatedAt })) }),
    },

    "outside-agents": {
      spare: ["sent"],
      asks: (o) => ({ list: [api().mates.outsideSettings.list, o], sent: [api().mates.outsideSettings.sentSince, { ...o, since: weekOf(now()) }] }),
      make: ({ list, sent }) => ({
        url: `${appUrl()}/mcp/agents`, dotsUrl: `${appUrl()}/mcp/dots`,
        agents: list.map((a) => ({ id: a.agentId, name: a.name, kind: a.kind, on: a.enabled, asks: !a.autoSend, seenAt: or(a.lastSeenAt), watching: Boolean(a.watching), tasks: or(sent?.find((s) => s.agentId === a.agentId)?.tasks) })),
      }),
    },

    organization: {
      asks: ({ organizationId: id }) => ({ row: [api().core.organizations.index.getOrganizationById, { id }], canDelete: [api().core.organizations.main.canDeleteOrganization, { id }] }),
      make({ row, canDelete }) {
        need(row, "This organization can no longer be opened.");
        return { id: row._id, name: row.name || "", slug: row.slug || "", picture: pictures.now(row.imageUrl), canDelete };
      },
    },

    members: {
      wants: ["people"], // asked for once it is known who they are
      asks: ({ organizationId: orgId }, { seats }) => ({
        seats: [api().core.users.memberships.listForOrg, { orgId }], invites: [api().communication.emails.invites.pendingForOrg, { orgId }],
        ...(seats ? { people: [api().core.users.index.getByIds, { userIds: seats.map((m) => m.userId) }] } : {}),
      }),
      make({ seats, invites, people }) {
        const byId = new Map(people.map((p) => [p._id, p])), invited = new Map(invites.map((i) => [i.membershipId, i]));
        return { people: seats.map((m) => {
          const p = byId.get(m.userId), i = m.status === "invited" && invited.get(m._id);
          return {
            userId: m.userId, name: [p?.firstName, p?.lastName].filter(Boolean).join(" ") || p?.email || "Member", email: p?.email || "", picture: pictures.now(p?.imageUrl),
            role: m.role || "viewer", status: m.status || "unknown", joinedAt: or(m.createdAt), isYou: m.userId === me(),
            invite: i ? { id: i._id, expired: i.expired, email: i.emailStatus === "failed" ? "failed" : i.emailStatus === "pending" ? "sending" : "sent", error: or(i.emailError) } : null,
          };
        }) };
      },
    },

    mates: {
      asks: (o) => ({ set: [api().mates.channelAudit.adminSettings, o], list: [api().mates.channelAudit.adminMates, o], requests: [api().mates.requests.adminOverview, o] }),
      make({ set, list, requests }) {
        const { scopeName, canonicalScope, SHARING_LEVEL_LABEL } = rules();
        const cell = (scope, audience) => {
          const limit = or(set.floors.find((f) => f.scope === scope && f.audience === audience)?.floor);
          // Free or busy is the calendar's alone; asking the owner is offered only where it is already set.
          const levels = ["none", ...(canonicalScope(scope) === "google-calendar" ? ["free_busy"] : []), "summary", "full", ...(limit === "ask_owner" ? ["ask_owner"] : [])];
          return { limit, levels: levels.map((id) => ({ id, name: SHARING_LEVEL_LABEL[id] })) };
        };
        return {
          ownerOnly: set.ownerOnly,
          limits: [...new Set(set.floors.map((f) => f.scope))].map((scope) => ({ scope, name: scopeName(scope), cells: { owner: cell(scope, "owner"), org_member: cell(scope, "org_member") } })),
          mates: list.map((m) => ({ mateId: m.mateId, name: m.name, owner: m.ownerName })),
          requests: {
            ...requests.counts,
            list: [...requests.open, ...requests.recent].map((r) => ({ id: r.requestId, asker: r.asker, person: r.person, mate: r.mate, question: r.question, state: r.outcome ?? WAITING[r.waitingOn] ?? (r.state === "submitted" ? "sent" : "being worked on"), late: r.late, at: r.updatedAt })),
            undelivered: requests.undelivered.map((d) => ({ id: d.deliveryId, mate: d.mate, type: d.type, tries: d.attempts, error: d.error || "unknown", at: d.createdAt })),
          },
        };
      },
    },

    "org-usage": {
      asks: (o) => ({ wallets: [api().billing.creditOps.wallets, o], timeline: [api().billing.usage.timeline, o] }),
      make({ wallets, timeline }) {
        need(timeline);
        return {
          wallets: !wallets ? null : wallets.wallets.map((w) => ({ userId: w.userId, name: w.name, picture: pictures.now(w.imageUrl), isYou: w.isYou, used: w.used, left: w.available, percentLeft: w.percentRemaining, overage: w.overageCredits, canSpend: w.canSpend, why: w.blockedReason })), // null: a server without allowances
          kinds: timeline.kinds, people: timeline.people,
        };
      },
    },

    billing: {
      asks: (o) => ({ status: [api().billing.queries.getBillingStatus, o], phone: [api().mates.phoneRequests.orgOverview, o] }),
      make({ status: b, phone }) {
        need(b, "This organization can no longer be opened.");
        need(phone);
        const c = b.credits, uncapped = c.allowance === null;
        return {
          plan: { name: b.planName, active: b.isActive, why: or(b.inactiveReason), trialDaysLeft: b.isTrialActive ? b.trialDaysRemaining : null, renewsAt: or(b.billingPeriod?.periodEnd), interval: or(b.billingPeriod?.billingInterval), hasCustomer: Boolean(b.stripeCustomerId) },
          credits: { used: c.used, of: uncapped ? null : c.pool ?? 0, left: uncapped ? null : Math.max(0, c.available ?? 0), percent: c.percentUsed, overage: c.overageCredits, overageUsd: c.overageUsd },
          overage: b.isActive && !b.isTrialActive && b.planId !== "enterprise" && b.subscriptionStatus === "active" ? { limitCents: b.spendLimit.maxOverageSpendCentsPerMonth, spentCents: b.spendLimit.overageSpendCentsSoFar } : null,
          phone: {
            priceCents: rules().phonePriceCents("monthly"), approval: phone.approval,
            waiting: phone.pending.map((r) => ({ id: r.id, mate: r.mateName, by: r.requesterName, phoneNumber: r.phoneNumber, at: r.requestedAt })),
            lines: phone.lines.map((l) => ({ id: l.id, mate: l.mateName, owner: l.ownerName, phoneNumber: l.phoneNumber, status: l.status, releaseAt: l.releaseAt })),
          },
        };
      },
    },

    "api-keys": {
      asks: (o) => ({ keys: [api().workspace.apiKeys.list, o] }),
      make: ({ keys }) => ({ keys: keys.map((k) => ({ id: k.id, name: k.name, start: k.keyPrefix, active: k.isActive, createdAt: k.createdAt, lastUsedAt: or(k.lastUsedAt), uses: k.usageCount })) }),
    },
  };

  // ---- the page that is open ----

  function leave() {
    const p = open;
    open = null;
    if (!p) return;
    for (const a of p.asked.values()) a.stops.forEach((stop) => stop());
    p.reject(new Error("This page is no longer open."));
  }
  function trouble(p, message) {
    if (p !== open) return;
    p.reject(new Error(message));
    on({ page: p.page, error: message });
  }
  function draw(p) {
    if (p !== open || p.failed.size) return;
    const { asks, make, wants = [], spare = [] } = pages[p.page]; // `spare`: the page is drawn without it where it cannot be read
    let value;
    try {
      // What one answer names is asked for next, and the page stays as it was until that is there too.
      for (const [name, [fn, args]] of Object.entries(asks(p.home, p.answers))) {
        const before = p.asked.get(name), key = JSON.stringify(args);
        if (before?.key === key) continue;
        const mine = { key, stops: [] }, still = () => p === open && p.asked.get(name) === mine;
        p.asked.set(name, mine);
        delete p.answers[name];
        before?.stops.forEach((stop) => stop());
        watch(mine.stops, fn, args, (answer) => { if (!still()) return; p.failed.delete(name); p.answers[name] = answer; draw(p); }, (e) => { if (!still()) return; if (spare.includes(name)) { p.answers[name] = null; draw(p); return; } p.failed.add(name); trouble(p, words(e, UNREAD)); });
      }
      if (![...wants, ...p.asked.keys()].every((name) => name in p.answers)) return;
      value = make(p.answers);
    } catch (e) { trouble(p, e.message); return; }
    p.value = value;
    p.resolve(value);
    on({ page: p.page, value });
  }
  function get(page) {
    if (!there(page)) throw new Error("There is no such page.");
    const at = here();
    if (open?.page !== page || open.home.organizationId !== at.organizationId || open.failed.size) {
      leave();
      const p = { page, home: at, asked: new Map(), answers: {}, failed: new Set(), value: undefined };
      p.first = new Promise((resolve, reject) => { p.resolve = resolve; p.reject = reject; });
      p.first.catch(() => {});
      open = p;
      draw(p);
      if (p.value === undefined) return Promise.race([p.first, late()]);
    }
    return open.value !== undefined ? open.value : Promise.race([open.first, late()]);
  }
  const late = () => new Promise((_resolve, reject) => setTimeout(() => reject(new Error("This could not be read yet. Check your connection.")), 10_000).unref?.());

  // ---- what is read a page at a time ----

  async function calls({ mine, days, kinds, people, cursor } = {}) {
    const from = marked(cursor), endAt = from?.endAt ?? (Math.floor(now() / DAY) + 1) * DAY; // the ledger's days, cut at midnight UTC
    const page = await ask("query", api().billing.usage.events, {
      ...here(), startAt: endAt - days * DAY, endAt, ...(mine ? { mine: true } : {}), ...(kinds?.length ? { kinds } : {}), ...(!mine && people?.length ? { userIds: people } : {}),
      paginationOpts: { numItems: CALLS, cursor: from?.after ?? null },
    }, UNREAD);
    await pictures.ready(page.page.map((r) => r.imageUrl));
    return {
      rows: page.page.map((r) => ({
        id: r.id, at: r.occurredAt, person: r.person ? { name: r.person, picture: pictures.now(r.imageUrl) } : null, site: r.site, subjectKind: r.subject ? or(SUBJECTS[r.subjectType]) : null, subject: r.subject, kind: r.kind,
        model: r.model, vendor: r.vendor, credits: r.credits, state: r.credits !== null ? "done" : r.status === "attempted" ? "settling" : r.status === "failed" ? "failed" : "none",
      })),
      cursor: page.isDone ? null : mark({ endAt, after: page.continueCursor }),
    };
  }
  async function spent(days) {
    const endAt = (Math.floor(now() / DAY) + 1) * DAY;
    const all = need(await ask("query", api().billing.usage.breakdown, { ...here(), startAt: endAt - days * DAY, endAt }, UNREAD));
    await pictures.ready(all.people.map((p) => p.imageUrl));
    return {
      total: all.total, kinds: all.kinds, since: all.truncatedAt,
      people: all.people.map((p) => ({ userId: p.userId, name: p.name, picture: pictures.now(p.imageUrl), own: p.own, total: p.total, mates: p.mates })),
      mates: all.mates.map((m) => ({ mateId: m.mateId, name: m.name, face: m.deleted ? null : faceOf({ _id: m.mateId, shape: m.shape }), avatar: m.deleted ? null : avatarOf(m.avatar), deleted: m.deleted, owner: m.owner, credits: m.credits })),
    };
  }
  async function channels({ type, cursor } = {}) {
    const { channelName, principalLabel } = rules(), after = marked(cursor);
    const page = await ask("query", api().mates.channelAudit.adminChannels, { ...here(), limit: ROWS, ...(type ? { type } : {}), ...(after ? { cursor: after } : {}) }, UNREAD);
    return { rows: page.channels.map((c) => ({ id: c.channelId, name: channelName(c), type: c.type, purpose: c.purpose, openedBy: principalLabel(c.createdBy), paidBy: principalLabel(c.chargeTo), members: c.members, more: c.moreMembers, mates: c.agents, events: c.events, createdAt: c.createdAt })), cursor: mark(page.cursor) };
  }
  async function log({ mateId, channelId, kinds, cursor } = {}) {
    const { describe, entryBody, channelLabel, KIND_LABELS } = rules(), after = marked(cursor);
    const page = await ask("query", api().mates.channelAudit.adminLog, { ...here(), limit: ROWS, ...(mateId ? { mateId } : {}), ...(channelId ? { channelId } : {}), ...(kinds?.length ? { kinds } : {}), ...(after ? { cursor: after } : {}) }, UNREAD);
    return { rows: page.entries.map((e) => ({ id: e.id, at: e.at, kind: e.kind, kindName: e.kind ? KIND_LABELS[e.kind] : e.type, said: describe(e), text: entryBody(e), where: channelLabel(e), channelId: or(e.channel?.id) })), cursor: mark(page.cursor) };
  }

  // ---- what can be done ----

  const text = (value) => String(value ?? "").trim();
  const given = (role) => { if (role !== "admin" && role !== "member") throw new Error("Choose Admin or Member."); return role; };
  const other = (userId) => { if (userId === me()) throw new Error("You cannot do this to yourself."); return { orgId: org(), userId }; };
  const skill = ({ title, description, instructions } = {}) => ({ title: text(title), description: text(description), instructions: text(instructions), targets: ["mate"] });
  const skillId = (ref) => String(ref).replace(/^custom:/, "");

  async function invite({ emails, role } = {}) {
    given(role);
    const list = [...new Set(text(emails).toLowerCase().split(/[\n,;\s]+/).filter(Boolean))], orgId = org(), sent = [], failed = [];
    if (!list.length) throw new Error("Write at least one email address.");
    for (const email of list) {
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) { failed.push({ email, why: "This is not an email address." }); continue; }
      try {
        await change(api().communication.emails.invites.create, { orgId, email, role, invitedByUserId: me() }, "The invitation could not be sent. Try again.");
        sent.push(email);
      } catch (e) { failed.push({ email, why: e.message }); }
    }
    return { sent, failed };
  }

  /** The server only switches between the two, so what it is now is asked first. */
  async function setDisabled(userId, disabled) {
    const args = other(userId), seats = await ask("query", api().core.users.memberships.listForOrg, { orgId: args.orgId }, FAILED);
    const seat = seats.find((m) => m.userId === userId);
    if (!seat) throw new Error("This person is no longer a member.");
    if ((seat.status === "disabled") !== Boolean(disabled)) await change(api().core.users.memberships.toggleDisabled, args);
  }

  async function renameOrganization(name) {
    name = text(name);
    if (!name) throw new Error("Write a name for the organization.");
    const row = open?.page === "organization" ? open.answers.row : null; // one that never had an address gets it from the name, as on the web
    await change(api().core.organizations.main.updateOrganization, { id: org(), name, ...(row && !row.slug && slugOf(name) ? { slug: slugOf(name) } : {}) });
  }

  async function chooseLogo() {
    const id = org(), from = await pickImage?.();
    if (!from) return false;
    const fileType = IMAGES[path.extname(from).toLowerCase()], fileName = path.basename(from), otherwise = "The picture could not be uploaded. Try again.";
    if (!fileType) throw new Error("Choose a PNG, JPEG, WebP or GIF.");
    if ((await fs.promises.stat(from)).size > LOGO_MAX) throw new Error("Choose a picture smaller than 5 MB.");
    const storage = api().core.storage.index, { uploadUrl } = await ask("mutation", storage.generateUploadUrl, { fileName, fileType }, otherwise);
    let storageId;
    try {
      const res = await fetch(uploadUrl, { method: "POST", headers: { "content-type": fileType }, body: await fs.promises.readFile(from) });
      if (!res.ok) throw new Error(otherwise);
      ({ storageId } = await res.json());
    } catch { throw new Error(otherwise); }
    await change(storage.storeFileMetadata, { storageId, fileName, fileType }, otherwise);
    const imageUrl = await ask("mutation", storage.getStorageUrl, { storageId }, otherwise);
    await change(api().core.organizations.main.updateOrganization, { id, imageUrl }, otherwise);
    return true;
  }

  /** One more of a kind gets a name of its own: a mate asks an agent by its name. */
  async function connectAgent({ kind, webhookUrl, webhookKey } = {}) {
    const otherwise = "The agent could not be connected. Try again.", o = here(), { list, connect } = api().mates.outsideSettings;
    if (!Object.hasOwn(OUTSIDE, kind)) throw new Error("There is no such agent.");
    const taken = new Set((await ask("query", list, o, otherwise)).map((a) => a.name.toLowerCase()));
    let name = OUTSIDE[kind];
    for (let n = 2; taken.has(name.toLowerCase()); n++) name = `${OUTSIDE[kind]} ${n}`;
    const made = await ask("mutation", connect, { ...o, kind, name, ...(kind === "grok_bot" ? { webhookUrl: text(webhookUrl), webhookKey: text(webhookKey) } : {}) }, otherwise);
    return { id: made.agentId, code: or(made.token) };
  }

  return {
    /** Nothing is followed any more: signed out, or another organization. */
    leave,
    /** A picture has come. */
    redraw() { if (open?.value !== undefined) draw(open); },
    /** `SettingsApi`. */
    calls: {
      async get(page) {
        const mine = ++asked;
        if (!home()) { await organization(); if (mine !== asked) throw new Error("Another page was opened."); }
        return get(page);
      },
      close: async (page) => { asked++; if (open?.page === page) leave(); },
      openWeb: async (page) => { if (there(page)) openLink(`${appUrl()}/settings/${page}`); },

      calls, spent,
      async moveCredits({ from, to, credits } = {}) {
        if (!Number.isInteger(credits) || credits <= 0) throw new Error("Write a whole number of credits.");
        if (from === to) throw new Error("Pick two different people.");
        await change(api().billing.creditOps.transfer, { ...here(), fromUserId: from, toUserId: to, credits }, "The credits could not be moved. Try again.");
      },

      setModel: async (modelId, enabled) => change(api().ai.models.setEnabled, { ...here(), modelId, enabled }),
      chooseModel: async (key, model) => (model ? change(api().lib.ai.settings.setOverride, { ...here(), key, model }) : change(api().lib.ai.settings.clearOverride, { ...here(), key })),

      setSkill: async (ref, enabled) => change(api().skills.setSkillEnabled, { ...here(), ref, enabled }),
      saveSkill: async (draft) => (draft?.ref ? change(api().skills.updateSkill, { skillId: skillId(draft.ref), ...skill(draft) }) : change(api().skills.createSkill, { ...here(), ...skill(draft) })),
      archiveSkill: async (ref) => change(api().skills.archiveSkill, { skillId: skillId(ref) }),
      skillFile: async (draft) => rules().skillFile(skill(draft)),
      async readSkillFile(file) { const { title, description, instructions } = rules().parseSkillFile(String(file ?? "")); return { title, description, instructions }; },

      connectAgent,
      async setAgent(agentId, { on, asks } = {}) {
        if (on !== undefined) await change(api().mates.outsideSettings.setEnabled, { agentId, enabled: on });
        if (asks !== undefined) await change(api().mates.outsideSettings.setAutoSend, { agentId, on: !asks });
      },
      async newAgentCode(agentId) {
        const { token, seenBefore } = await ask("mutation", api().mates.outsideSettings.newToken, { agentId }, "The code could not be made. Try again.");
        return { code: token, seenBefore: or(seenBefore) };
      },
      removeAgent: async (agentId) => change(api().mates.outsideSettings.remove, { agentId }, "The agent could not be removed. Try again."),

      renameOrganization, chooseLogo,
      async deleteOrganization(id) {
        if (id !== org()) throw new Error("Another organization is open now.");
        await change(api().core.organizations.main.removeOrganization, { id }, "The organization could not be deleted. Only an owner can do this.");
      },

      invite, setDisabled,
      async inviteLink(inviteId) {
        const { token } = await ask("mutation", api().communication.emails.invites.issueLink, { inviteId }, "The link could not be made. Try again.");
        return `${appUrl()}/auth/invitation/${encodeURIComponent(token)}`;
      },
      resendInvite: async (inviteId) => change(api().communication.emails.invites.resend, { inviteId }, "The invitation could not be sent. Try again."),
      setRole: async (userId, role) => change(api().core.users.memberships.updateRole, { ...other(userId), role: given(role) }),
      removeMember: async (userId) => change(api().core.users.memberships.remove, other(userId), "This person could not be removed. Try again."),

      setOwnerOnly: async (ownerOnly) => change(api().mates.directory.setOrgDiscoveryOwnerOnly, { ...here(), ownerOnly }),
      setLimit: async ({ scope, audience, level }) => change(api().mates.policy.setOrgFloor, { ...here(), scope, audience, level }),
      channels, log,

      async invoices() {
        const { invoices } = await ask("action", api().billing.actions.getInvoiceHistory, here(), "The invoices could not be read. Try again.");
        return invoices.map((i) => ({ id: i.id, number: i.number, at: i.created * 1000, cents: i.amountPaid || i.amountDue, currency: i.currency, status: i.status, url: i.hostedInvoiceUrl, pdf: i.pdfUrl }));
      },
      async setOverageLimit(cents) {
        if (cents !== null && !(Number.isInteger(cents) && cents >= 0)) throw new Error("Write an amount in dollars.");
        await change(api().billing.mutations.setMaxOverageSpendLimit, { ...here(), maxOverageSpendCentsPerMonth: cents });
      },
      setPhoneApproval: async (mode) => void (await ask("action", api().mates.phoneActions.setApproval, { ...here(), mode }, FAILED)),
      declinePhone: async (requestId, reason) => change(api().mates.phoneRequests.decline, { requestId, ...(text(reason) ? { reason: text(reason) } : {}) }),
      switchOffPhone: async (numberId) => ask("action", api().mates.phoneActions.adminDisable, { numberId }, "The number could not be switched off. Try again."),

      async createKey(name) {
        name = text(name);
        if (!name) throw new Error("Write a name for the key.");
        const made = await ask("action", api().workspace.apiKeys.create, { ...here(), name }, "The key could not be made. Try again.");
        return { id: made.id, name: made.name, key: made.apiKey };
      },
      deactivateKey: async (apiKeyId) => change(api().workspace.apiKeys.deactivate, { ...here(), apiKeyId }),
      deleteKey: async (apiKeyId) => change(api().workspace.apiKeys.deleteKey, { ...here(), apiKeyId }, "The key could not be deleted. Try again."),
    },
  };
}

module.exports = { createSettings };
