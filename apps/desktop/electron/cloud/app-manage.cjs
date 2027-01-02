// An app's settings window: its versions, its copy on GitHub, its secrets and who may open it, in the shapes of `AppSettingsApi` in
// src/types.ts. The web's own queries and mutations (apps/web/convex/microApps), so who may do what is the server's to say. One app is
// followed at a time, only while its window is open. Nothing here is kept on the computer or logged, a secret's value least of all:
// it goes to the server and is never asked for again.

const FAILED = "That could not be saved. Try again.";
const UNREAD = "This app could not be read. Try again.";
const NOT_RESTORED = "The version could not be restored. Try again.";
const POLL = 5000; // whether the person's GitHub has come, while their browser is open for it
const WAIT = 10 * 60_000; // as long as the web's own sign-in is good for (mcp-oauth-cookie.ts)
const CHANGES = 5; // the last ones, under the repository
const SPACES = ["preview", "live"];
/** The web's words (components/apps/back; a test holds the two together). */
const WORDS = {
  stopped: "Someone changed the code on GitHub. Mates has stopped copying to it.",
  failed: "The last copy did not go through.",
  copying: "Copying…",
  empty: "Nothing copied yet.",
  checking: "Checking the published version. This takes a minute.",
  review: "Waiting for a person to look at it. It stays private until then.",
  refused: "Mates did not approve it.",
  takenDown: "Taken down by Mates:",
};

/**
 *   api, rules, ask, watch, line, openLink, signedInFirst, soon   as in apps.cjs;  doc  (id) throws, in words, when the app is not theirs
 *   home, person   () => the open organization's id, and the person's own at Clerk
 *   pictures       pictures.cjs
 *   on             (id, value) as `AppSettingsApi.onChange`
 */
function createAppManage({ api, rules, ask, watch, line, openLink, signedInFirst, soon, doc, home, person, pictures, appUrl, naming = (text) => text, on, now = Date.now, poll = POLL, wait = WAIT }) {
  let open = null; // { id, stops, names, answers, failed, commits, cursor, step, accounts, waiting, making, value, told, first, resolve, reject }

  const asks = (id) => ({
    app: [api().microApps.apps.get, { appId: id }], commits: [api().microApps.apps.commits, { appId: id }], launch: [api().microApps.publicApps.launchState, { appId: id }],
    secrets: [api().microApps.secrets.listSecrets, { appId: id }], people: [api().microApps.members.listMembers, { appId: id }],
    github: [api().microApps.github.forApp, { appId: id }], saved: [api().microApps.localWork.state, { appId: id }],
  });
  /** The window is drawn without these where the server does not have them: no GitHub, and only a published version can be restored. */
  const SPARE = ["github", "saved"];

  // ---- what the window sees ----

  /** A published version with this code that can be put back live, as the web's list of versions has it. */
  const published = (releases, commit) => (releases.some((r) => rules().releaseInProgress(r.status)) ? null : releases.find((r) => r.commit === commit && r.status === "superseded"));
  function versionsOf({ commits, answers: { app: { app, releases }, saved } }) {
    const live = releases.find((r) => r._id === app.liveReleaseId)?.commit;
    return [...commits.values()].sort((a, b) => b.at - a.at).map((c) => ({
      commit: c.sha, title: line(c.message.split("\n")[0], 200) || "A version", at: c.at,
      number: releases.find((r) => r.commit === c.sha && (r.status === "live" || r.status === "superseded"))?.number ?? null, live: c.sha === live,
      canRestore: saved ? Boolean(saved.restores) && c.sha !== saved.commit : c.sha !== live && Boolean(published(releases, c.sha)),
    }));
  }

  function githubOf({ step, accounts, answers: { github } }, versions) {
    if (!github?.configured) return null;
    const { repo } = github, last = repo?.lastPushedCommit;
    const state = repo && ({ queued: "copying", pushing: "copying", failed: "failed", stopped: "stopped" }[repo.state] ?? (last && repo.lastPushedAt ? "copied" : "empty"));
    // The history is newest first: the last one copied and all older are there.
    const from = last ? versions.findIndex((v) => v.commit === last) : -1;
    return {
      step: repo ? "idle" : step,
      accounts: !repo && step === "pick" ? accounts.map((a) => ({ id: a.installationId, login: a.login, organization: a.type === "Organization", picture: pictures.now(a.avatarUrl) })) : [],
      repo: repo && { name: repo.fullName, url: repo.htmlUrl, state, text: state === "copied" ? null : (state === "failed" && line(repo.lastError, 300)) || naming(WORDS[state]), commit: last?.slice(0, 7) ?? null, at: repo.lastPushedAt ?? null },
      changes: repo ? versions.slice(0, CHANGES).map(({ commit, title, at }, i) => ({ commit: commit.slice(0, 7), title, at, url: from >= 0 && i >= from ? `${repo.htmlUrl}/commit/${commit}` : null })) : [],
    };
  }

  /** A key held until its owner agrees to its new host counts as not set: typing it again, with that host beside it, is the yes. What the app's code reads comes first, in its own order. Casuro's own are not the person's to change, and are left out. */
  function secretsOf(secrets, needed = []) {
    const own = secrets.filter((s) => s.source === "owner"), at = (name) => { const i = needed.findIndex((n) => n.name === name); return i < 0 ? needed.length : i; };
    const has = (space, name) => own.some((s) => s.space === space && s.name === name && !s.held);
    return [...new Set([...needed, ...own].map((s) => s.name))].sort((a, b) => at(a) - at(b) || a.localeCompare(b)).map((name) => {
      const what = needed[at(name)];
      return { name, purpose: what?.description || null, host: what?.host || null, needed: Boolean(what), preview: has("preview", name), live: has("live", name) };
    });
  }

  function whoOf({ visibility, launch, takenDown, published: out }) {
    const asked = launch?.state === "checking" || launch?.state === "review";
    return {
      is: asked ? "public" : visibility, canBePublic: out && !takenDown,
      note: takenDown ? `${naming(WORDS.takenDown)} ${line(takenDown.reason, 300)}` : launch ? naming(WORDS[launch.state]) ?? null : null,
      reasons: !takenDown && (launch?.state === "review" || launch?.state === "refused") ? launch.reasons : [],
    };
  }

  function valueOf(p) {
    const { app: { app, url }, launch, secrets, people } = p.answers, versions = versionsOf(p);
    // The server gives an address before there is anything at it.
    return {
      name: app.name, address: app.status !== "draft" && url ? url.replace(/^https:\/\//, "") : null, running: app.status, who: whoOf(launch),
      versions, moreVersions: Boolean(p.cursor), github: githubOf(p, versions), secrets: secretsOf(secrets, app.neededSecrets),
      people: people.map((m) => ({ id: m._id, email: m.email, role: m.role, joined: m.joined })),
    };
  }

  // ---- the app whose window is open ----

  function leave() {
    const p = open;
    open = null;
    if (!p) return;
    p.stops.forEach((stop) => stop());
    giveUp(p);
    p.reject(new Error("This app's settings are no longer open."));
  }
  function trouble(p, message) { p.failed = true; p.reject(new Error(message)); if (p.value) on(p.id, { error: message }); }
  function draw(p) {
    if (p !== open || p.failed || !p.names.every((name) => name in p.answers)) return;
    if (!p.answers.app || !p.answers.launch) return trouble(p, "This app is gone."); // the list says so too
    p.value = valueOf(p);
    const as = JSON.stringify(p.value), first = p.told === null;
    if (as === p.told) return;
    p.told = as;
    if (first) p.resolve(); else on(p.id, p.value);
  }
  function take(p, name, value) {
    p.answers[name] = value;
    if (name === "commits") { add(p, value.page); if (p.cursor === undefined) p.cursor = after(value); }
    draw(p);
    if (name === "github") p.waiting?.look();
  }
  /** What was read stays: a new version moves the last one of the first page out of it. */
  const add = (p, page) => { for (const c of page) p.commits.set(c._id, c); };
  const after = (page) => (page.isDone ? null : page.continueCursor);

  async function begin(id) {
    signedInFirst();
    doc(id);
    if (open?.id !== id || open.failed) {
      leave();
      const p = { id, stops: [], answers: {}, failed: false, commits: new Map(), cursor: undefined, step: "idle", accounts: [], waiting: null, making: null, value: null, told: null };
      p.first = new Promise((resolve, reject) => { p.resolve = resolve; p.reject = reject; });
      p.first.catch(() => {});
      open = p;
      const all = asks(id);
      p.names = Object.keys(all);
      for (const [name, [fn, args]] of Object.entries(all)) watch(p.stops, fn, args, (value) => { if (p === open) take(p, name, value); }, () => { if (p !== open) return; if (SPARE.includes(name)) take(p, name, null); else trouble(p, UNREAD); });
    }
    const p = open;
    await soon(p.first, "This app could not be read yet. Check your connection.");
    return p.value;
  }
  function at(id) {
    signedInFirst();
    doc(id);
    if (open?.id !== id || !open.value) throw new Error("Open the app's settings first.");
    return open;
  }
  const change = async (id, fn, args, otherwise = FAILED) => { signedInFirst(); doc(id); await ask("mutation", fn, { appId: id, ...args }, otherwise); };

  // ---- versions ----

  /** The code of that version as a new one on top; its data stays, and what is live changes when it is published. */
  async function restore(id, commit) {
    const { answers: { saved, app: { releases } } } = at(id);
    if (!saved) { // a server from before that: a published one goes live again, as on the web
      const release = published(releases, commit);
      if (!release) throw new Error("This version cannot be restored now.");
      return change(id, api().microApps.releases.rollback, { releaseId: release._id }, NOT_RESTORED);
    }
    const done = await ask("action", api().microApps.localWork.restore, { appId: id, commit }, NOT_RESTORED);
    const by = done.by && !["Casuro", "Mates"].includes(done.by) ? line(done.by, 60) : "The builder";
    if (done.refused) throw new Error({ gone: "This app is gone.", busy: `${by} is at work on this app. Restore it once that is done.`, moved: "A newer version was saved just now. Look at it, then try again." }[done.refused] ?? (line(done.why, 300) || NOT_RESTORED));
  }

  // ---- GitHub ----

  /**
   * GitHub's own page signs the person in and lets Casuro's app onto an account. It opens in their browser, where the web app does the
   * rest as for its own button (api/mates/plugins/[pluginId]/connect); here it shows in `forApp`, which is followed.
   */
  const signInUrl = () => `${appUrl()}/api/mates/plugins/github/connect?${new URLSearchParams({ organizationId: home(), popup: "1", install: "1", desktop: "1", person: person() })}`;
  function stepIs(p, step, accounts = []) { p.step = step; p.accounts = accounts; draw(p); }
  function giveUp(p) { const w = p.waiting; p.waiting = null; if (w) { w.over = true; w.look(); } }

  /** The accounts Casuro's app is on, after a sign-in if it takes one. null: given up, or the repository is there by now. */
  async function accountsOf(p, w) {
    for (let until = null; !w.over && !p.answers.github?.repo;) {
      if (p.answers.github?.signedIn) {
        const found = await ask("action", api().microApps.github.accounts, { appId: p.id }, "GitHub did not list your accounts. Try again.").catch((e) => { if (e.code === "not_signed_in") return null; throw e; });
        if (w.over) break;
        if (found?.accounts.length) return found.accounts;
      }
      if (until === null) { until = now() + wait; stepIs(p, "signing-in"); openLink(signInUrl()); }
      if (now() >= until) throw new Error("Nobody finished signing in to GitHub, so the app stopped waiting. Try again.");
      await new Promise((go) => { const timer = setTimeout(go, poll); timer.unref?.(); w.look = () => { clearTimeout(timer); go(); }; });
    }
    return null;
  }
  async function connectGithub(id) {
    const p = at(id);
    if (p.making) return p.making;
    giveUp(p); // asked again: the browser is opened again
    const w = p.waiting = { over: false, look: () => {} };
    stepIs(p, "connecting");
    try {
      const accounts = await accountsOf(p, w);
      if (w.over) return;
      p.waiting = null;
      if (!accounts) return stepIs(p, "idle");
      if (accounts.length === 1) return await make(p, accounts[0].installationId);
      void pictures.ready(accounts.map((a) => a.avatarUrl)).then(() => draw(p));
      stepIs(p, "pick", accounts);
    } catch (e) {
      if (w.over) return;
      p.waiting = null;
      stepIs(p, "idle");
      throw e;
    }
  }
  /** Pressed twice, it makes one repository. */
  function make(p, installationId) {
    stepIs(p, "connecting");
    return p.making ??= ask("action", api().microApps.github.connect, { appId: p.id, installationId }, "The code could not be put on GitHub. Try again.").then(() => {}).finally(() => { p.making = null; stepIs(p, "idle"); });
  }

  // ---- what can be done ----

  async function addPerson(id, { email, role } = {}) {
    const address = String(email ?? "").trim().toLowerCase();
    if (!rules().looksLikeEmail(address)) throw new Error("Enter an email address.");
    if (role !== "admin" && role !== "member") throw new Error("Choose Admin or Member.");
    await change(id, api().microApps.members.invite, { email: address, role }, "This person could not be added. Try again.");
  }

  const calls = {
    open: begin,
    async close(id) { if (open?.id === id) leave(); },
    async olderVersions(id) {
      const p = at(id), { cursor } = p;
      if (!cursor) return false;
      const page = await ask("query", api().microApps.apps.commits, { appId: id, cursor }, "The older versions could not be read. Try again.");
      if (p === open && p.cursor === cursor) { add(p, page.page); p.cursor = after(page); draw(p); }
      return Boolean(p.cursor);
    },
    restore,

    connectGithub,
    async pickGithub(id, accountId) {
      const p = at(id);
      if (p.making) return p.making;
      if (p.step !== "pick" || !p.accounts.some((a) => a.installationId === accountId)) throw new Error("Pick one of your accounts.");
      await make(p, accountId);
    },
    async cancelGithub(id) { if (open?.id === id && !open.making) { giveUp(open); stepIs(open, "idle"); } },
    retryGithub: (id) => change(id, api().microApps.github.retry, {}, "It could not be copied again. Try again."),
    disconnectGithub: (id) => change(id, api().microApps.github.disconnect, {}, "GitHub could not be disconnected. Try again."),

    async saveSecret(id, { name: called, add: isNew, ...values } = {}) {
      const p = at(id), { normalizeSecretName, secretNameProblem } = rules(), name = normalizeSecretName(String(called ?? "")), given = SPACES.filter((space) => typeof values[space] === "string" && values[space]);
      const problem = secretNameProblem(name) ?? (isNew && p.value.secrets.some((s) => s.name === name) ? `${name} is already in the list.` : null) ?? (given.length ? null : "Give it a value.");
      if (problem) throw new Error(problem);
      const put = (what) => change(id, api().microApps.secrets.setSecret, what, "The secret could not be saved. Try again.");
      // A server from before that knows no `sentTo`, and refuses the whole call for it.
      const saveOne = (what, host) => put({ ...what, sentTo: host }).catch((e) => { if (!e.wordless) throw e; return put(what); });
      const saved = [], sentTo = p.value.secrets.find((s) => s.name === name)?.host ?? null; // the host shown beside the field
      for (const space of given) {
        try { await saveOne({ space, name, value: values[space] }, sentTo); } catch (e) {
          throw saved.length ? new Error(`Saved ${name} (${saved[0]}). Not saved: ${name} (${space}). ${e.message}`) : e;
        }
        saved.push(space);
      }
      return { name };
    },
    async removeSecret(id, { name, space } = {}) {
      if (!SPACES.includes(space)) throw new Error("Choose Preview or Live.");
      await change(id, api().microApps.secrets.deleteSecret, { space, name }, "The secret could not be removed. Try again.");
    },

    async setWho(id, to) {
      if (to !== "private" && to !== "public") throw new Error("Choose Private or Public.");
      await change(id, api().microApps.publicApps.setVisibility, { visibility: to }, "Who can open it could not be changed. Try again.");
    },
    addPerson,
    async setPersonRole(id, personId, role) {
      const its = at(id).value.people.find((m) => m.id === personId);
      if (!its) throw new Error("This person is no longer in the list.");
      await addPerson(id, { email: its.email, role }); // the server changes the role of one who is there
    },
    removePerson: (id, memberId) => change(id, api().microApps.members.removeMember, { memberId }, "This person could not be removed. Try again."),
  };
  /** For a mate (../app-tools.cjs), without following it: its last changes, the names of the keys its code reads, and which of those it has. */
  async function brief(id) {
    signedInFirst();
    const { app, commits, secrets } = asks(id), [a, c, s] = await Promise.all([app, commits, secrets].map(([fn, args]) => ask("query", fn, args, UNREAD)));
    const all = secretsOf(s, a?.app.neededSecrets).filter((x) => x.needed);
    return { changes: c.page.slice(0, 10).map((x) => ({ at: new Date(x.at).toISOString(), what: line(x.message.split("\n")[0], 200) })), needs: all.map((x) => x.name), has: all.filter((x) => x.preview).map((x) => x.name) };
  }

  /** How the published app stands, for the builder and the mates of this Mac: asked now, without following it. */
  async function status(id) {
    signedInFirst();
    const { app, launch } = asks(id), [a, l] = await Promise.all([app, launch].map(([fn, args]) => ask("query", fn, args, UNREAD)));
    if (!a || !l) throw new Error("This app is gone.");
    const { releases, url } = a, live = releases.find((r) => r._id === a.app.liveReleaseId), last = [...releases].sort((x, y) => y.number - x.number)[0], who = whoOf(l);
    return {
      address: live ? url : null, is: !live ? "not published" : a.app.status === "paused" ? "paused" : "live", version: live?.number ?? null, commit: live?.commit ?? null,
      whoCanOpen: who.is, ...(who.note ? { publicCheck: who.note } : {}), ...(who.reasons.length ? { reasons: who.reasons } : {}),
      publishing: last && rules().releaseInProgress(last.status) ? last.number : null, ...(last?.status === "failed" ? { lastPublishFailed: `Version ${last.number}: ${line(last.error, 1000) || "it could not be put live"}` } : {}),
    };
  }
  /** The last lines the published app's server printed. */
  async function logs(id) {
    signedInFirst();
    doc(id);
    return (await ask("action", api().microApps.liveLogs.forManager, { appId: id }, "The live log could not be read. Try again in a moment.").catch((e) => { throw e.unknown ? new Error(naming("Mates Cloud cannot show live logs yet.")) : e; })).log;
  }

  return { calls: { ...calls, brief, status, logs }, leave };
}

module.exports = { createAppManage, WORDS };
