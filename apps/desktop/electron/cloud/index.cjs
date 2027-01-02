// Mates Cloud in this app: the person's own mates and apps on the server, beside those of this Mac and answering the same calls (../backends.cjs,
// docs/mates-desktop.md). It connects once started and stays connected, whatever the window shows; until then everything is as last seen.
// What is where: servers.cjs which server, session.cjs who is signed in, conversation.cjs one mate's chat, outbox.cjs what is on its way to one,
// phone.cjs its phone, screen.cjs its computer, hands.cjs what it does on this Mac, apps.cjs the apps and their builder, activity.cjs what was done, usage.cjs the credits,
// settings.cjs the organization's settings, projects.cjs the projects and their boards, lessons.cjs the person's lessons, lesson-links.cjs those of others, avatars.cjs the mates' own avatars. Lists come live from Convex, chats through the web app; the server applies every rule and this file only asks.
//
//   dir       its own folder: the sign-in (encrypted), and what was last seen, for when there is no connection
//   secrets   { encrypt(text), decrypt(kept) }, both text, by a key in the Keychain
//   openLink  opens an address in the person's own browser
//   front     () brings the app forward, once they are done there
//   log       (line) keeps a line for later, and is never given a token or a person
//   notify    ({ mateId, appId or card, kind, title, body, at }), as ../notices.cjs takes them
//   pickImage lets the person choose a picture: its path, or null
//   beforeSend (mateId) => a promise awaited each time before a message to a mate leaves; while it fails the message stays in the outbox
//   deviceName () => what this Mac is called
//   lessons   () => ../lessons.cjs, the lessons on this Mac, which are kept in the account too
//   mac       this Mac, for what a mate does here (hands.cjs)
//   avatars   () => ../avatars.cjs, which keeps the pictures of the mates' own avatars here; left out, there are none
//   on        { state(), item(id, item), cleared(id), of a mate or an app; app(appId, app), activity(), routines(mateId, list), phone(mateId, phone), calls(mateId, list),
//               screen(mateId, screen), screenData(connection, bytes or null), usage(list), settings(news), board(projectId, cards) }

const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { CLOUD, serverFor, keptServer, findServer, keyOf } = require("./servers.cjs");
const { createSession, SCHEME } = require("./session.cjs");
const { createPasswordSession, openSession } = require("./password-session.cjs");
const { signInWithBrowser } = require("./browser-sign-in.cjs");
const { createConversation } = require("./conversation.cjs");
const { createOutbox, writeSafely } = require("./outbox.cjs");
const { createPhone } = require("./phone.cjs");
const { createScreens } = require("./screen.cjs");
const { createHands } = require("./hands.cjs");
const { createUsage } = require("./usage.cjs");
const { createPictures, real } = require("./pictures.cjs");
const { createSettings } = require("./settings.cjs");
const { createApps } = require("./apps.cjs");
const { createAppWork } = require("./app-work.cjs");
const { createActivity } = require("./activity.cjs");
const { createProjects, unknown } = require("./projects.cjs");
const { createCloudLessons } = require("./lessons.cjs");
const { createLessonLinks } = require("./lesson-links.cjs");
const { createCloudAvatars } = require("./avatars.cjs");
const { createAccountDeletion } = require("./delete-account.cjs");
const { createOwnOrganization } = require("./own-organization.cjs");
const { createFirstStep } = require("./first-step.cjs");
const { say } = require("../schedule.cjs");

const CAN = { agents: false, models: true, browser: false, computer: true, phone: true, notes: false, files: false, writeRoutines: false, clearChat: false, known: false };
/** What a mate may do unasked (convex/mates/defaults.ts APPROVAL_MODES), the most careful first. */
const APPROVALS = ["ask", "edits", "auto", "full"];
const FACES = ["penguin", "koala", "elephant", "red-panda"];
const DEFAULT_MODEL = "anthropic/claude-sonnet-4.6"; // what a mate with none saved runs on: apps/web/convex/mates/defaults.ts
const AUTO = "casuro/auto"; // picks the model and how long it thinks, for each turn
const DEFAULT_EFFORT = "low"; // of a mate with none saved: apps/web/convex/mates/defaults.ts
const OPEN = 4; // chats kept live after they were last looked at; a mate at work is followed anyway
const RECENT = 15 * 60_000; // on the first start, a mate spoken to this lately may still be at work
const LOST = 4000; // a connection gone for less is not worth a word
const KEPT = 300; // chat items kept for when there is no connection
const RECENT_MATES = 8, RECENT_APPS = 3; // read for the first Activity
const BATCH = 100, HEAVY = 1_500_000; // items, and bytes of text, the server is given in one call
const LONGEST = 100_000; // characters of one item: the server cuts what is over, and says so in it
const MAC_PAGES = 5; // of what was said on other Macs, 200 items each
const COPY = 5000; // after everything else, the chats nobody opened here are read

const line = (text, max) => String(text || "").replace(/\s+/g, " ").trim().slice(0, max);
/** A server function's refusal is written for the person; anything else is not. */
const words = (e, otherwise) => { const said = e?.data?.message ?? e?.data; return typeof said === "string" ? `${said.replace(/\.$/, "")}.` : otherwise; };
const FAR = "There is no connection to Mates Cloud. Try again once it is back.";
const NOT_MADE = "The mate could not be made. Try again.";
const notHere = (what) => { throw new Error(`${what} on Mates Cloud.`); };

function createCloud({ dir, secrets, openLink, front, pickImage, notify = () => {}, log, on = {}, locale, server = keptServer(path.join(dir, "server.json")) ?? serverFor(), clients, fetch = globalThis.fetch, now = Date.now, settle, Socket, pace, copyAfter = COPY, beforeSend, mac, avatars, lessons, deviceName = () => os.hostname().replace(/\.local$/, ""), resend, lostAfter = LOST, tokenAgain = 1000, saveAfter = 1000, drawEvery }) {
  const api = () => rules().anyApi;
  const rules = () => (clients ??= require("./clients.cjs")); // made by `bun run build`; read when first needed
  const newSession = (opened) => (server.own ? createPasswordSession : createSession)({ server, file: path.join(dir, "session"), secrets, openLink, log, fetch, now, pace, opened, on: { changed: sessionChanged } });
  let session = newSession();
  const appUrl = () => server.appUrl, serverName = () => server.name ?? CLOUD.name;
  /** What this app says of Casuro is said of a server of the person's own by its name. */
  const inItsName = (text) => (server.own && typeof text === "string" ? text.replace(/\b(Casuro( Cloud)?|Mates Cloud)\b/g, serverName) : text);
  const keepServer = () => writeSafely(file("server.json"), JSON.stringify({ appUrl: server.appUrl, convexUrl: server.convexUrl, name: server.name, browser: server.browser }));
  /** A server of the person's own is called what its organization is. The last name is kept, for when it cannot be asked. */
  function nameServer() {
    const name = server.own && line(data.workspaces.find((w) => w.id === data.workspaceId)?.name, 40);
    if (!name || name === server.name) return;
    server = { ...server, name };
    keepServer();
  }
  const chats = new Map(); // mate id -> its conversation
  const looked = []; // mate ids, the last looked at first
  const feeds = new Map(); // what the window has asked to be told about one mate: its routines, phone, calls
  let convex = null, subs = [], workspaceSubs = [], standingOf = null, standingSub = null;
  let online = false, refused = false, lostTimer = null, copyTimer = null, started = false, closed = false, saveTimer = null;
  let data = blank(), loaded = false; // `loaded`: the mates shown are the server's, not last time's

  function blank() { return { server: keyOf(server), person: null, user: null, picture: null, logos: {}, workspaces: [], workspaceId: null, admin: null, mates: [], approvals: [], questions: [], models: [], modelsOff: {}, standing: null, usage: null, apps: { list: null, about: {} }, projects: null, outside: null, seen: {}, unread: {}, routines: {}, copied: {}, jobs: {} }; }
  /** Signed out, or the sign-in ended by itself: everything stays as last seen, only to be looked at, until the same person is back. */
  const over = () => !session.signedIn() && Boolean(data.person);
  /** Somebody's mates are shown, whether or not they are still signed in. */
  const here = () => session.signedIn() || over();
  const outbox = createOutbox(path.join(dir, "outbox.json"));
  const whose = () => { const u = session.user() || data.person; return u ? { server: keyOf(server), person: u.id } : null; };
  let computer = null; // the one the person's mates share, as the server has it; it holds an address with a password, so it is not kept
  const changed = () => { if (closed) return; screens.look(); on.state?.(); };

  // ---- what was last seen ----

  const file = (name) => path.join(dir, name);
  function readFile(name, otherwise) { try { return JSON.parse(fs.readFileSync(file(name), "utf8")); } catch { return otherwise; } }
  function writeFile(name, value) {
    try {
      fs.mkdirSync(path.dirname(file(name)), { recursive: true });
      fs.writeFileSync(`${file(name)}.tmp`, JSON.stringify(value), { mode: 0o600 });
      fs.renameSync(`${file(name)}.tmp`, file(name));
    } catch (e) { console.error(`[mates] what the cloud said could not be kept: ${e.message}`); }
  }
  function save() { saveTimer ??= setTimeout(saveNow, saveAfter); saveTimer.unref?.(); }
  function saveNow() {
    clearTimeout(saveTimer);
    saveTimer = null;
    if (!here()) return;
    // A mate's screen is watched at an address with a password in it, which is not for keeping.
    writeFile("last.json", { ...data, mates: data.mates.map(({ screen, ...m }) => m) });
    apps.saveNow();
    for (const [id, chat] of chats) writeFile(`chats/${id}.json`, { items: chat.items().filter((i) => !i.queued && !i.sending && i.id !== "trouble").slice(-KEPT), macs: macs.get(id) || [] });
  }

  // ---- signed in and out ----

  let signed = session.signedIn();
  function sessionChanged() {
    const is = session.signedIn();
    if (is !== signed) {
      signed = is;
      if (is) { if (data.person && data.person.id !== session.user().id) clear(); connect(); }
      else { for (const chat of chats.values()) chat.hold(true); saveNow(); hold(); }
    }
    changed();
  }
  /** Lets go of the server and of nothing else. Chats, held by now, and what is followed about a mate go on where they were at the next `connect`. */
  function hold() {
    unplug();
    for (const f of feeds.values()) f.stop();
    computer = null;
    screens.leave();
    usage.forget();
    settings.leave();
    apps.leave();
    hands.leave();
    loaded = false;
  }
  /** Someone else signed in: nothing of the last person stays on the computer. */
  function clear() {
    disconnect();
    clearTimeout(saveTimer);
    saveTimer = null;
    data = blank();
    logosAt = null;
    loaded = false;
    macs.clear();
    pictures.forget();
    activity.forget();
    for (const name of ["last.json", "last.json.tmp", "activity.json", "activity.json.tmp", "chats", "covers", "boards"]) fs.rmSync(file(name), { recursive: true, force: true });
  }

  let signing = null; // the sign-in to a server of the person's own that is under way
  /**
   * Another server from now on, by the address a person typed; null: Mates Cloud. They sign in to it in their browser. The sign-in to the one
   * before ends, and nothing of it is shown any more. What waited to be sent there stays in the outbox, under that server's name. The same
   * server again is signed in to anew, and everything stays. It fails, or is given up, before anything has changed. "password": an older
   * server, which takes only that; `as`, the person's { email, password } there, is to be given as well.
   */
  async function useServer(address, as) {
    signing?.cancel();
    const mine = signing = { over: false, browser: null, cancel() { mine.over = true; mine.browser?.cancel(); } };
    let next, opened;
    try {
      next = address === null ? CLOUD : await findServer(address, fetch);
      if (mine.over || closed) return;
      if (next.own && as) opened = await openSession(next, as, deviceName(), fetch);
      else if (next.own && !next.browser) return "password";
      else if (next.own) {
        mine.browser = signInWithBrowser({ server: next, device: deviceName(), openLink, front, fetch });
        changed();
        opened = await mine.browser.done;
      }
    } finally { if (signing === mine) signing = null; changed(); }
    if (mine.over || closed) return;
    const same = keyOf(next) === keyOf(server) && next.appUrl === server.appUrl;
    if (same && next.own) next = { ...next, name: server.name }; // until it says another
    if (!same || opened) void session.signOut(); // forgotten here at once; its server is told when it can be reached
    server = next;
    if (server.own) keepServer(); else fs.rmSync(file("server.json"), { force: true });
    if (!same) clear();
    if (!same || opened) session = newSession(opened);
    sessionChanged();
  }

  function disconnect() {
    unplug();
    quiet();
    hands.leave();
    apps.leave();
    for (const chat of chats.values()) chat.close();
    chats.clear();
    looked.length = 0;
  }
  function unplug() {
    for (const stop of [...subs, ...workspaceSubs]) stop();
    subs = [];
    workspaceSubs = [];
    standingSub?.();
    standingSub = standingOf = null;
    clearTimeout(lostTimer);
    clearTimeout(copyTimer);
    lostTimer = copyTimer = null;
    online = refused = false;
    own.forget();
    firstStep.forget();
    void convex?.close();
    convex = null;
    for (const no of underWay) no(Object.assign(new Error("The connection to the server was closed."), { far: true }));
    underWay.clear();
  }
  /** One call to the server. Convex's client never settles what is under way when it is closed, and whoever waits for it would wait for good. */
  const underWay = new Set(), copying = new Set(); // `copying`: those that also give up when the line is lost
  const call = (client, kind, fn, args) => new Promise((yes, no) => {
    underWay.add(no);
    client[kind](fn, args).then(yes, no).finally(() => underWay.delete(no));
  });
  /** Nothing more is told about single mates, and no screen is watched. */
  function quiet() {
    for (const f of feeds.values()) f.stop();
    feeds.clear();
    jobs.clear();
    jobsOf.clear();
    projects.forget();
    computer = null;
    screens.forget();
    usage.forget();
    settings.leave();
  }

  /** Never null for a lost connection, which Convex would take for signed out: it is asked for until there is an answer. */
  async function convexToken({ forceRefreshToken }) {
    for (let wait = tokenAgain; ; wait = Math.min(wait * 2, 30_000)) {
      try { return await session.token("convex", forceRefreshToken); } catch { await new Promise((r) => setTimeout(r, wait).unref?.()); }
      if (closed || !session.signedIn()) return null;
    }
  }

  /** What went wrong is not logged in the server's words, which may hold what was asked. */
  const unread = () => console.error("[mates] a list from the cloud could not be read");
  function watch(list, fn, args, use, failed = unread) {
    const client = convex;
    list.push(client.onUpdate(fn, args, (value) => { if (client === convex && !refused) use(value); }, (e) => { if (client === convex) failed(e); }));
  }

  function connect() {
    if (convex || closed || !started || !session.signedIn()) return;
    convex = new (rules().ConvexClient)(server.convexUrl, { unsavedChangesWarning: false, logger: false });
    convex.setAuth(convexToken, (ok) => { refused = !ok; });
    subs.push(convex.subscribeToConnectionState(({ isWebSocketConnected: up }) => {
      if (up === online && !(up && lostTimer)) return;
      if (up) {
        clearTimeout(lostTimer);
        lostTimer = null;
        const back = !online && (loaded || chats.size > 0);
        online = true;
        if (back) { for (const chat of chats.values()) chat.nudge(); apps.nudge(); }
        copyChats();
        usage.connected(back);
        projects.connected();
        cloudLessons.look();
        changed();
      } else lostTimer ??= setTimeout(() => { lostTimer = null; online = false; hands.dropped(); for (const no of [...copying]) no(new Error(FAR)); changed(); }, lostAfter);
    }));
    lostTimer ??= setTimeout(() => { lostTimer = null; changed(); }, lostAfter);
    const u = session.user(), client = convex;
    data.person = u;
    save();
    // From before the sign-in ended: what is followed goes on, and an app that was opened since is asked for anew.
    for (const chat of chats.values()) chat.hold(false);
    for (const f of feeds.values()) f.start();
    apps.leave();
    // Removed there, or another password: the token would be good for an hour yet, so the server is asked at once,
    // and again when what it said was asked before this. An older one cannot say.
    if (server.own) watch(subs, api().team.server.here, {}, (still) => { if (still === false) void convexToken({ forceRefreshToken: true }).then((good) => good && convexToken({ forceRefreshToken: true })); }, () => {});
    const person = () => { if (client === convex) watch(subs, api().core.users.main.getUser, { clerkId: u.id }, personIs); };
    // Someone who has not been here before is made known first, as at every sign-in on the web; a failure still lets a known one in.
    void readPicture(u.picture);
    call(client, "action", api().core.users.main.syncUserFromClerk, { clerkId: u.id, email: u.email, firstName: u.firstName, lastName: u.lastName, imageUrl: u.picture }).then(person, person);
    changed();
  }

  /** The person's picture, small and as text: the window loads nothing from the web. */
  async function readPicture(from) {
    if (!real(from)) { data.picture = null; return; }
    if (data.picture?.from === from) return;
    const picture = await pictures.read(from);
    if (!picture || session.user()?.picture !== from) return;
    data.picture = { from, data: picture };
    save();
    changed();
  }

  /** The same for the logo of each organization. One that was taken away, or whose organization is gone, is let go. */
  function readLogos(list) {
    const at = new Map(list.map((o) => [o._id, o.imageUrl]).filter(([, from]) => real(from)));
    logosAt = at;
    data.logos = Object.fromEntries(Object.entries(data.logos).filter(([id]) => at.has(id)));
    for (const [id, from] of at) if (data.logos[id]?.from !== from) void pictures.read(from).then((logo) => {
      if (!logo || logosAt !== at || !session.signedIn()) return;
      data.logos[id] = { from, data: logo };
      save();
      changed();
    });
  }

  const deletion = createAccountDeletion({
    appUrl, fetch, token: () => session.token(),
    async check() {
      if (!convex || !online) throw new Error(FAR);
      try { return await call(convex, "query", api().core.users.deletion.check, {}); } catch (e) { throw new Error(words(e, "This could not be read. Try again.")); }
    },
    /** What was last seen of it goes too, with what its mates did here, or it would still be there to look at. */
    async gone() {
      const by = whose(), were = data.workspaces;
      cloudLessons.forget();
      await session.signOut();
      for (const id of outbox.mates(by)) outbox.forget(id);
      for (const w of were) hands.only([], w.id);
      clear();
      changed();
    },
  });
  const firstStep = createFirstStep({ api, watch: (fn, args, use) => watch(subs, fn, args, use, () => {}), changed: () => changed() });
  let listed = [];
  const own = createOwnOrganization({
    make: () => call(convex, "mutation", api().core.organizations.main.ensureOwnOrganization, {}), refusal: (e) => words(e, null),
    retry: () => { loaded = false; void workspacesAre(listed); changed(); }, settled: () => { loaded = true; changed(); },
    none: () => `Your account has no organization yet. Open ${serverName()} to make one`,
  });
  /** Resolves at once with an organization open. Without one it is asked for again, and waited for. */
  async function organization() {
    if (data.workspaceId) return;
    if (!convex) throw new Error("Sign in to Mates Cloud first.");
    if (!online) throw new Error(FAR);
    await own.again();
  }

  let listedFor = null, logosAt = null;
  function personIs(user) {
    if (!user) return;
    data.user = { id: user._id, name: [user.firstName, user.lastName].filter(Boolean).join(" "), email: user.email || session.user().email };
    changed();
    if (listedFor === convex) return;
    listedFor = convex;
    firstStep.begin();
    watch(subs, api().lessons.lessons.list, {}, cloudLessons.look, () => {}); // an older server has none
    watch(subs, api().core.organizations.index.listForUser, { userId: user._id }, (list) => void workspacesAre(list));
  }
  /** Every organization the person belongs to is listed, an invitation not yet taken up included; the server says which may be used. */
  async function workspacesAre(list) {
    const client = convex;
    let usable;
    listed = list;
    try { usable = (await Promise.all(list.map((o) => call(client, "query", api().core.organizations.utils.getSelectedAccount, { accountId: o._id })))).filter(Boolean); } catch { return; } // asked again when the list next changes
    if (client !== convex) return;
    data.workspaces = usable.map((o) => ({ id: o._id, name: o.name || (server.own ? serverName() : "Organization") }));
    readLogos(usable);
    const id = data.workspaces.some((w) => w.id === data.workspaceId) ? data.workspaceId : data.workspaces[0]?.id || null;
    if (id !== data.workspaceId || !workspaceSubs.length) enter(id);
    nameServer();
    if (id) own.came();
    else if (list.length || server.own) { own.cannot(); loaded = true; } // signed in, and nothing to show; one of the person's own makes its owner's itself (ownerHome.ts)
    else own.want();
    save();
    changed();
  }

  /** The mates and everything about them, of one organization. */
  function enter(id) {
    if (id !== data.workspaceId) {
      for (const chat of chats.values()) chat.close();
      chats.clear();
      looked.length = 0;
      quiet();
      apps.leave();
      data = { ...data, workspaceId: id, admin: null, mates: [], approvals: [], questions: [], models: [], modelsOff: {}, standing: null, usage: null, apps: { list: null, about: {} }, projects: null, outside: null };
      loaded = false;
    }
    for (const stop of workspaceSubs) stop();
    workspaceSubs = [];
    heard.clear();
    standingSub?.();
    standingSub = standingOf = null;
    if (!id) return;
    const args = { organizationId: id }, take = (name, use) => (value) => { data[name] = value || []; use?.(name); save(); changed(); };
    const callsAre = (why) => { data.callsOff = why; save(); changed(); };
    watch(workspaceSubs, api().mates.index.list, args, matesAre);
    watch(workspaceSubs, api().mates.approvals.pendingForOwner, args, take("approvals", tellNeeds));
    watch(workspaceSubs, api().mates.requests.waitingOnMe, args, take("questions", tellNeeds));
    watch(workspaceSubs, api().mates.index.modelOptions, args, take("models", nameModels));
    watch(workspaceSubs, api().core.auth.index.isOrgAdmin, args, (value) => { data.admin = value; apps.lookInto(); save(); changed(); });
    watch(workspaceSubs, api().mates.workspace.getMine, args, (value) => { computer = value; changed(); });
    watch(workspaceSubs, api().mates.mac.models, {}, take("macModels"));
    watch(workspaceSubs, api().mates.index.callsOff, {}, callsAre, (e) => { if (unknown(e)) callsAre(null); });
    if (mac) watch(workspaceSubs, api().mates.macCalls.waiting, { macId: hands.id }, hands.heard, hands.unable);
    watch(workspaceSubs, api().mates.outsideSettings.list, args, outsideAre, (e) => { if (unknown(e)) outsideAre(null); });
    apps.enter(workspaceSubs, id);
    projects.enter(workspaceSubs, id);
    if (online) usage.connected();
  }

  /** Which kinds of agent outside Casuro the person has connected. Each call of theirs brings the list anew, and most change nothing here. */
  function outsideAre(list) {
    const kinds = list && [...new Set(list.map((a) => a.kind))];
    if (JSON.stringify(kinds) === JSON.stringify(data.outside)) return;
    data.outside = kinds;
    save();
    changed();
  }

  const made = new Set(), arrivals = new Set(); // mates made here and not in the list yet, and who waits for one
  function matesAre(list) {
    const before = new Map(data.mates.map((m) => [m._id, m])), first = !loaded;
    data.mates = list;
    loaded = true;
    for (const m of list) made.delete(m._id);
    for (const look of [...arrivals]) look();
    for (const id of chats.keys()) if (!list.some((m) => m._id === id)) drop(id);
    hands.only([...made, ...list.map((m) => m._id)], data.workspaceId);
    for (const id of chats.keys()) followMacs(id);
    for (const [id, org] of Object.entries(data.jobs)) if (org === data.workspaceId && !made.has(id) && !list.some((m) => m._id === id)) delete data.jobs[id];
    const open = outbox.mates(whose());
    for (const m of list) {
      data.seen[m._id] ??= now(); // not everything from before this app is news
      // The server says when a message last reached a mate, not whether it is at work: a new one is worth looking into.
      const known = before.get(m._id)?.lastMessageAt ?? (first ? now() - RECENT : 0);
      // So is one last seen at work, and one with something in the outbox.
      if ((m.lastMessageAt || 0) > known || data.jobs[m._id] || open.includes(m._id)) follow(m._id);
      if (before.get(m._id)?.showReasoning !== m.showReasoning) chats.get(m._id)?.draw();
    }
    askStanding();
    nameModels();
    copyChats();
    save();
    changed();
  }

  /** A mate stays on a model that was switched off since; the server names such a one when it is asked with it. */
  function nameModels() {
    if (!data.models.length) return;
    const client = convex, organizationId = data.workspaceId;
    for (const id of new Set(data.mates.map((m) => m.model || DEFAULT_MODEL))) {
      if (data.models.some((o) => o.id === id) || data.modelsOff[id] || naming.has(id)) continue;
      naming.add(id);
      call(client, "query", api().mates.index.modelOptions, { organizationId, current: id }).then((list) => {
        const found = list.find((o) => o.id === id);
        if (!found || client !== convex || organizationId !== data.workspaceId) return;
        data.modelsOff[id] = found;
        save();
        changed();
      }).catch(() => {}).finally(() => naming.delete(id)); // named by its id meanwhile, and asked again when a list next changes
    }
  }
  const naming = new Set();

  /** What is left to spend is asked about a mate, and is the same for each. */
  function askStanding() {
    const id = data.mates[0]?._id || null;
    if (id === standingOf || !convex) return;
    standingSub?.();
    standingOf = id;
    const mine = [];
    if (id) watch(mine, api().mates.index.spendStanding, { mateId: id }, (value) => { data.standing = value; usage.left(value?.available); for (const chat of chats.values()) chat.toldQueue(); save(); changed(); });
    standingSub = mine[0] || null;
  }
  const spent = () => (data.standing && !data.standing.canSpend ? data.standing.blockedReason || "Out of credits" : null);
  const blocked = () => firstStep.say(spent());

  const heard = new Set(), toldOf = new Set(); // which lists have come, and every need in them so far
  /** A notification for each thing newly waiting on the person, and none for what waited before the app started. */
  function tellNeeds(name) {
    const fresh = needs().filter((n) => !toldOf.has(n.id)), first = !heard.has(name);
    heard.add(name);
    for (const n of fresh) toldOf.add(n.id);
    if (!first) for (const n of fresh) notify({ mateId: n.mateId, kind: "needs", title: `${nameOf(n.mateId)} needs you`, body: line(n.title, 200) });
  }

  // ---- mates ----

  const doc = (id) => { const m = data.mates.find((x) => x._id === id); if (!m) throw new Error("There is no such mate."); return m; };
  /** A `face` may carry a colour too, from before there were characters: "penguin:blue". */
  const characterOf = (face) => String(face || "").split(":")[0];
  const nameOf = (id) => data.mates.find((m) => m._id === id)?.name || "A mate";
  /** Its character. One from before there were characters gets one by its id, always the same. */
  const faceOf = (m) => (FACES.includes(m.shape) ? m.shape : FACES[[...m._id].reduce((n, c) => n + c.charCodeAt(0), 0) % FACES.length]);

  /** Its own avatar as this Mac has it: the id, null for none, and nothing where the server knows of no such thing. */
  const ownAvatar = (m) => (m.avatar === undefined || !avatars?.() ? {} : { avatar: avatars().fromCloud(m.avatar) });
  /** The same as the window draws it, for a row of a list. */
  const avatarOf = (avatar) => (avatar && avatars?.()?.of(avatars().fromCloud(avatar, true))) || null;
  /** `avatarId` for the server, which gets the pictures first where this Mac made them. */
  async function avatarFor(patch) {
    if (patch.avatar === undefined || !avatars?.() || data.mates.some((m) => m.avatar === undefined)) return {};
    const avatarId = await avatars().toCloud(patch.avatar);
    return avatarId === undefined ? {} : { avatarId };
  }

  /** The server says every mate's mode, so one that says none does not have the setting yet. */
  const approves = () => data.mates.some((m) => m.approval);
  const approvalOf = (mode) => (approves() && APPROVALS.includes(mode) ? { approval: mode } : {});

  /** Out of reach, nobody knows what a mate is doing. */
  const away = () => !["ready", "connecting"].includes(link());
  function mates() {
    const waiting = new Set(away() ? [] : needs().map((n) => n.mateId));
    return data.mates.map((m) => {
      const chat = chats.get(m._id), busy = !away() && Boolean(chat?.busy()), waits = waiting.has(m._id) || hands.waits(m._id);
      return {
        id: m._id, name: m.name, job: m.instructions || "", ...(m.jobFromLink ? { jobFromLink: true } : {}), face: faceOf(m), ...ownAvatar(m), ...(m.voice === undefined ? {} : { voice: m.voice || "marin" }), agent: "claude", model: m.model || DEFAULT_MODEL, ...((m.model || DEFAULT_MODEL) === AUTO ? {} : { effort: m.thinkingLevel || DEFAULT_EFFORT }), ...modelOff(m.model || DEFAULT_MODEL), ...approvalOf(m.approval), template: null, clientId: m.clientId ?? null, createdAt: m._creationTime,
        status: busy && !hands.waits(m._id) ? "working" : waits ? "waiting" : "idle",
        doing: busy && !hands.waits(m._id) ? chat.doing(m.name) : waits ? "Waiting for you" : null, can: hands.can(m._id),
        since: busy ? chat.since() : null, unread: Boolean(data.unread[m._id]),
      };
    });
  }

  /** Every model thinks as long as its owner says, but for the one that decides it itself. */
  const effortsOf = (model) => (model === AUTO ? [] : rules().THINKING_OPTIONS.map((t) => ({ id: t.id, name: t.label })));
  const thinking = (model, effort) => (effortsOf(model).some((e) => e.id === effort) ? { thinkingLevel: effort } : {});

  const modelOf = (o) => ({ id: o.id, name: o.label, provider: o.provider, efforts: effortsOf(o.id), ...(o.older ? { older: true } : {}) });
  /** What the organization has switched on, in the server's order: its own choice for each turn first, which a new mate gets. */
  const models = () => data.models.filter((o) => !o.unavailable).map(modelOf);
  const modelOff = (id) => { const o = !data.models.some((x) => x.id === id) && data.modelsOff[id]; return o ? { modelOff: modelOf(o) } : {}; };

  function needs() {
    return [
      ...data.approvals.map((a) => (a.outsideAgent ? {
        id: `approve:${a.approvalId}`, mateId: a.mateId, at: a.createdAt, kind: "approve", always: a.outsideAgentAutoSend === false ? "Always allow" : null, outside: { agent: a.outsideAgent, kind: a.outsideAgentKind ?? null },
        title: `Send this task to ${a.outsideAgent}?`, fields: [{ label: "Message", value: a.detail }],
      } : {
        id: `approve:${a.approvalId}`, mateId: a.mateId, at: a.createdAt, kind: "approve", always: null,
        title: `${a.requesterName} asks ${a.mateName || "your mate"} to share your ${a.scope.replace(/[-_]+/g, " ")}`, why: a.detail,
        fields: [{ label: "How much", value: a.level === "full" ? "Everything in it" : "A summary" }, ...(a.channelName ? [{ label: "In", value: `#${a.channelName}` }] : []), { label: "For", value: "One day" }],
      })),
      ...data.questions.map((q) => ({ id: `question:${q.requestId}`, mateId: q.mateId, at: q.askedAt, kind: "question", title: q.question, fields: [{ label: "Asked by", value: q.from }] })),
    ].sort((a, b) => a.at - b.at);
  }

  /** Asks the server for one thing, once. `wordless`, on what it throws: the server failed at it, or did not know what it was given. */
  async function ask(kind, fn, args, otherwise) {
    if (!convex) throw new Error("Sign in to Mates Cloud first.");
    if (!online) throw Object.assign(new Error(FAR), { far: true });
    try { return await call(convex, kind, fn, args); } catch (e) { const why = words(e, otherwise); throw Object.assign(new Error(firstStep.of(why) ? `${firstStep.say(why)}.` : why), { code: e?.data?.code, unknown: unknown(e), far: e?.far === true, wordless: /ArgumentValidationError|Server Error/.test(e?.message) }); }
  }
  const mutate = (fn, args, otherwise) => ask("mutation", fn, args, otherwise);
  const links = (kind, fn, args, otherwise) => ask(kind, api().mates.links[fn], args, otherwise).catch((e) => { throw e.unknown ? new Error("Mates Cloud cannot share mates yet.") : e; });
  const lessonLinks = createLessonLinks({ appUrl, fetch }), cloudLessons = createCloudLessons({
    file: file("lessons.json"), lessons, links: lessonLinks, whose, signedIn: () => session.signedIn(), appUrl, far: FAR, changed: () => on.lessons?.(), tell: (words) => on.lessonNote?.(words),
    ask: (kind, name, args, otherwise) => { const [where, fn] = name.split("."); return ask(kind, api().lessons[where][fn], args, otherwise).catch((e) => { throw e.unknown ? new Error("Mates Cloud cannot share lessons yet.") : e; }); },
  });

  /** What the server has about a mate, and from then on told whenever it changes. `asks`: the queries `make` needs the answers of. */
  function feed(key, asks, make, tell) {
    let f = feeds.get(key);
    if (!convex && f?.value === undefined) throw new Error("Sign in to Mates Cloud first.");
    if (!f) {
      const answers = new Map();
      const stops = [];
      let resolve, reject;
      f = {
        value: undefined, first: new Promise((yes, no) => { resolve = yes; reject = no; }),
        start: () => asks.forEach(([fn, args], i) => watch(stops, fn, args, (answer) => {
          answers.set(i, answer);
          if (answers.size < asks.length) return;
          try { f.value = make(...asks.map((_, n) => answers.get(n))); } catch (e) { reject(e); return; }
          tell(f.value);
          resolve(f.value);
        })),
        stop: () => { for (const stop of stops.splice(0)) stop(); },
      };
      f.start();
      f.first.catch(() => {});
      feeds.set(key, f);
    }
    if (f.value !== undefined) return f.value;
    return Promise.race([f.first, new Promise((_resolve, reject) => setTimeout(() => reject(new Error("This could not be read yet. Check your connection.")), 10_000).unref?.())]);
  }

  const unfeed = (key) => { feeds.get(key)?.stop(); feeds.delete(key); };
  const drawn = createCloudAvatars({ api, ask, mutate, feed, unfeed, fetch, home: () => data.workspaceId, ready: () => Boolean(convex && online && session.signedIn() && data.workspaceId), reached: () => Boolean(online && loaded) });

  // ---- a mate's computer and phone ----

  /** A screen is good only for the computer it was made on, so it is held against the computer's own last report. */
  function screenOf(id) {
    const address = data.mates.find((m) => m._id === id)?.screen?.streamUrl, up = computer?.status === "running";
    if (up && address && computer.sandboxId && address.includes(computer.sandboxId)) return { state: "ready", address };
    // Up, not this mate's yet, and the mate is at work: it is on its way.
    return { state: computer?.status === "starting" || (up && chats.get(id)?.busy()) ? "starting" : "asleep" };
  }
  const screens = createScreens({ screenOf, Socket, on: { screen: (id, screen) => on.screen?.(id, screen), data: (connection, bytes) => on.screenData?.(connection, bytes) } });
  const hands = createHands({
    mutate: (name, args) => mutate(api().mates.macCalls[name], args, "The server did not answer."), mate: (id) => data.mates.find((m) => m._id === id), org: () => data.workspaceId,
    busy: (id) => Boolean(chats.get(id)?.busy()), notify, changed, mac,
  });
  const phone = createPhone({ api, rules, feed, ask, on, openLink, appUrl });

  const usage = createUsage({
    api, ask, now, appUrl, name: serverName, counts: () => server.own !== true, on: (list) => on.usage?.(list),
    home: () => (here() ? data.workspaceId : null), ready: () => Boolean(convex && online),
    last: { get: () => data.usage, set: (reading) => { data.usage = reading; save(); } },
  });

  const pictures = createPictures({ fetch, on: () => { settings.redraw(); projects.redraw(); } });
  const settings = createSettings({
    api, rules, ask, words, faceOf, avatarOf, pictures, pickImage, openLink, fetch, now, appUrl,
    watch: (...args) => { if (!convex) throw new Error("Sign in to Mates Cloud first."); watch(...args); },
    home: () => (here() ? data.workspaceId : null), organization, me: () => data.user?.id, own: () => server.own === true, on: (news) => on.settings?.(news),
  });

  const boardFile = (id) => `boards/${String(id).replace(/[^\w-]/g, "")}.json`;
  const projects = createProjects({
    api, watch, ask, mutate, feed, line, faceOf, avatarOf, pictures, over, save, notify, appUrl,
    unfeed,
    home: () => (here() ? data.workspaceId : null), kept: () => data,
    read: (id) => readFile(boardFile(id), null), write: (id, cards) => writeFile(boardFile(id), cards),
    on: { state: changed, board: (id, cards) => on.board?.(id, cards) },
  });

  /** What the web app wants to know of whoever asks. */
  const headers = async () => { const jwt = await session.token(); if (!jwt) throw new Error("Nobody is signed in."); return { Authorization: `Bearer ${jwt}`, "X-Casuro-Account": data.workspaceId }; };
  const flue = (conversation, how = headers) => rules().createFlueClient({ url: `${server.appUrl}/api/flue/${conversation}`, fetch, headers: how });
  /** For one person's mate only: a message that was waiting never goes out as someone else, or as in another organization. */
  const headersOf = (by, org) => async () => {
    const theirs = () => session.user()?.id === by?.person && data.workspaceId === org;
    const all = theirs() && (await headers());
    if (!all || !theirs()) throw new Error("Somebody else is signed in.");
    return all;
  };

  const apps = createApps({
    api, rules, ask, signedInFirst: () => signedInFirst(), line, faceOf, avatarOf, blocked, dir, flue, headers, fetch, openLink, now, settle, save, appUrl, naming: inItsName, over,
    // For a list that belongs to the open organization, or to one app of it.
    watch: (list, ...args) => { if (convex) watch(list, ...args); },
    home: () => (data.workspaceId ? { id: data.workspaceId, admin: data.admin === true } : null), kept: () => data.apps, person: () => session.user()?.id, pictures,
    on: {
      settings: (id, value) => on.appSettings?.(id, value),
      state: changed, app: (id, app) => on.app?.(id, app), item: (id, i) => on.item?.(id, i), cleared: (id) => on.cleared?.(id), notify,
      turns: (id, ...said) => activity.turns({ appId: id }, ...said), versions: (id, releases) => activity.versions(id, releases),
    },
  });
  /** What an app's copy on this Mac asks of the server, and what is known here of its other side. */
  const appWork = {
    ...apps.side,
    ...createAppWork({
      api, ask, fetch, ready: () => Boolean(online && loaded && session.signedIn() && data.workspaceId), device: { get id() { return deviceId(); }, name: deviceName },
      who: () => (session.signedIn() && data.workspaceId ? { org: data.workspaceId, admin: data.admin === true, by: whose() } : null),
    }),
    /** To name in a version, or null. */
    person: () => { const a = session.signedIn() && account(); return a ? { name: a.name, email: a.email } : null; },
  };
  const activity = createActivity({
    rules, home: () => (here() ? data.workspaceId : null), on: () => on.activity?.(),
    store: { read: () => readFile("activity.json", {}), write: (all) => writeFile("activity.json", all) },
    there: (row) => (row.appId ? apps.has(row.appId) : data.mates.some((m) => m._id === row.mateId)),
    async fill() {
      if (!online || !loaded) return false;
      apps.recent(RECENT_APPS);
      // One after the other: a long conversation is near a megabyte.
      for (const m of data.mates.filter((x) => x.lastMessageAt).sort((a, b) => b.lastMessageAt - a.lastMessageAt).slice(0, RECENT_MATES)) {
        if (!online || !data.mates.includes(m)) return false; // another organization, or signed out
        if (!chats.has(m._id)) await follow(m._id);
      }
      return true;
    },
  });

  // ---- what mates gave agents outside Casuro ----

  const jobs = new Map(); // approval -> its task as src/types.ts has it (OutsideJob), or null while it was not sent
  const jobsOf = new Map(); // mate id -> the approvals followed for its chat
  const jobKey = (approvalId) => `job:${approvalId}`;
  function followJobs(id, approvalIds) {
    const mine = jobsOf.get(id) ?? jobsOf.set(id, new Set()).get(id);
    for (const approvalId of approvalIds) {
      if (!convex || feeds.has(jobKey(approvalId))) continue;
      mine.add(approvalId);
      const { job, jobTexts } = api().mates.outsideAgents;
      const make = (j, texts) => {
        if (!j) return null;
        const said = { task: texts?.brief, result: texts?.result, reason: texts ? texts.reason : j.why };
        return { agent: j.agentName, kind: j.agentKind ?? null, title: j.title, state: j.state, startedAt: j.claimedAt ?? j.createdAt, approvalId, ...Object.fromEntries(Object.entries(said).filter(([, text]) => text)) };
      };
      // Not answered, there is no card.
      void (async () => feed(jobKey(approvalId), [[job, { approvalId }], [jobTexts, { approvalId }]], make, (value) => { jobs.set(approvalId, value); chats.get(id)?.draw(); }))().catch(() => {});
    }
  }
  function dropJobs(id) {
    for (const approvalId of jobsOf.get(id) ?? []) { feeds.get(jobKey(approvalId))?.stop(); feeds.delete(jobKey(approvalId)); jobs.delete(approvalId); }
    jobsOf.delete(id);
  }

  // ---- chats ----

  function chatOf(id) {
    doc(id);
    if (chats.has(id)) return chats.get(id);
    const saved = readFile(`chats/${id}.json`, {}), by = whose(), org = data.workspaceId, box = outbox.line(id, org, by);
    if (!macs.has(id)) macs.set(id, saved.macs || []);
    // What waited its turn, from before there was an outbox.
    for (const q of saved.queue || []) if (!box.list().some((e) => e.id === q.id)) box.put({ id: q.id, at: Number(q.id.split("-")[0]) || now(), text: q.text, queued: true });
    const mine = createConversation({
      rules: rules(), saved, box, beforeSend: async () => beforeSend?.(id), blocked, now, settle, resend, drawEvery, leaves: () => hands.leaves(id), showWork: () => Boolean(data.mates.find((m) => m._id === id)?.showReasoning),
      jobs: { follow: (ids) => followJobs(id, ids), get: (approvalId) => jobs.get(approvalId) },
      client: flue(`mates/${id}`, headersOf(by, org)),
      on: {
        items(some, all) { if (all) on.cleared?.(id); for (const i of all || some) on.item?.(id, i); save(); },
        // Kept before the message leaves the outbox: a job is open there from now on.
        taken() { data.jobs[id] = org; saveNow(); },
        state: changed,
        read: () => {
          if (hands.isHere(id) && mine.busy() && mine.elsewhere()) hands.left(id);
          const m = data.mates.find((x) => x._id === id);
          if (m && !mine.busy()) data.copied[id] = m.lastMessageAt || 0;
          if (mine.busy() !== Boolean(data.jobs[id])) { if (mine.busy()) data.jobs[id] = org; else delete data.jobs[id]; save(); }
          const all = mine.messages(); activity.turns({ mateId: id }, all, mine.settlements(), rules().applyEdits(rules().withoutOtherChannels(all)));
        },
        ended: (end) => ended(id, end),
      },
    });
    if (over()) mine.hold(true);
    chats.set(id, mine);
    if (saved.queue) saveNow(); // without them
    followMacs(id);
    return mine;
  }

  // ---- what was said on Macs ----

  const macs = new Map(); // mate id -> what was said on other Macs, as last seen
  const keepsMac = (id) => data.mates.find((m) => m._id === id)?.keepsMacChat === true;
  let device = null;
  /** Which Mac this is. Made once, and for whoever signs in here. */
  function deviceId() {
    if (device) return device;
    try { device = fs.readFileSync(file("device"), "utf8").trim(); } catch {}
    if (!device) { device = crypto.randomUUID(); writeSafely(file("device"), device); }
    return device;
  }
  const macItem = (i) => ({ id: i.itemId, at: i.at, kind: i.role, text: i.text, on: i.deviceName, ...(i.share ? { share: true } : {}) });
  /** The newest of them live, and once, older ones as far back as MAC_PAGES. */
  function followMacs(id) {
    const key = `macs:${id}`;
    if (!convex || !keepsMac(id) || feeds.has(key)) return;
    const client = convex, fn = api().mates.macItems.list;
    const take = (list) => {
      const had = new Map((macs.get(id) || []).map((i) => [i.id, i])), fresh = list.filter((i) => i.deviceId !== deviceId()).map(macItem).filter((i) => { const was = had.get(i.id); return !was || was.text !== i.text || was.at !== i.at; });
      if (!fresh.length) return;
      for (const i of fresh) had.set(i.id, i);
      macs.set(id, [...had.values()].sort((a, b) => a.at - b.at));
      for (const i of fresh) on.item?.(id, i);
      save();
    };
    let whole = false;
    const back = async (page) => {
      for (let n = 1; page.more && page.items.length && n < MAC_PAGES && client === convex; n++) {
        page = await call(client, "query", fn, { mateId: id, before: page.items[0].at });
        if (client === convex && data.mates.some((m) => m._id === id)) take(page.items);
      }
    };
    void (async () => feed(key, [[fn, { mateId: id }]], (page) => page, (page) => {
      take(page.items);
      if (!whole) { whole = true; back(page).catch(() => { whole = false; }); }
    }))().catch(() => {});
  }
  /** Copies items up, in the order given: { ok } once all are stored, or { gone } when the mate was removed. */
  async function copyUp(id, items) {
    doc(id);
    // A server from before takes no `share`, and would refuse all that came with it.
    const shares = data.mates.find((m) => m._id === id)?.keepsMacShare === true;
    const all = items.map((i) => ({ itemId: i.itemId ?? i.id, at: i.at, role: i.role ?? i.kind, ...(i.role && i.kind ? { kind: i.kind } : {}), text: String(i.text).slice(0, LONGEST + 1), ...(i.agent ? { agent: i.agent } : {}), ...(i.known ? { known: true } : {}), ...(shares && i.share ? { share: true } : {}) }));
    while (all.length) {
      let n = 0;
      for (let bytes = 0; n < all.length && n < BATCH; n++) { bytes += Buffer.byteLength(all[n].text); if (n && bytes > HEAVY) break; }
      let lost; const gaveUp = new Promise((_, no) => { lost = no; copying.add(no); });
      try {
        const said = await Promise.race([mutate(api().mates.macItems.add, { mateId: id, deviceId: deviceId(), deviceName: deviceName(), now: now(), items: all.splice(0, n) }, "What was said here could not be copied to Mates Cloud."), gaveUp]);
        if (said?.gone) return said;
      } finally { copying.delete(lost); }
    }
    return { ok: true };
  }

  function ended(id, { outcome, text, at }) {
    if (outcome !== "aborted") {
      data.unread[id] = true;
      notify({ mateId: id, title: nameOf(id), at, ...(outcome === "failed" ? { kind: "failed", body: "Could not finish. Open the chat to see why." } : { kind: "done", body: line(text || "Finished.", 200) }) });
    }
    save();
    changed();
    trim();
  }
  const followed = new Set(); // being read for the first time
  /** A mate a message has just reached: followed until it has answered. */
  function follow(id) {
    if (chats.has(id)) { chats.get(id).nudge(); return Promise.resolve(); }
    const chat = chatOf(id);
    followed.add(id);
    return chat.opened().finally(() => followed.delete(id)).then(() => {
      const last = chat.last();
      if (!chat.busy() && last && last.at > data.seen[id]) ended(id, last);
      else trim();
    }, () => {}); // it goes on trying
  }
  /**
   * Every mate's chat has something to show once nobody is signed in: the newest page of each that has changed since it was last read here, one
   * after the other. Reading is all it does; no mate wakes for it.
   */
  function copyChats() {
    if (copyTimer || !online || !loaded) return;
    copyTimer = setTimeout(async () => {
      const client = convex, left = () => data.mates.filter((m) => m.lastMessageAt && !chats.has(m._id) && !(data.copied[m._id] >= m.lastMessageAt));
      const tried = new Set();
      for (let m; client === convex && online && (m = left().sort((a, b) => b.lastMessageAt - a.lastMessageAt).find((x) => !tried.has(x._id)));) {
        tried.add(m._id);
        const chat = chatOf(m._id);
        followed.add(m._id);
        await chat.opened().catch(() => {});
        followed.delete(m._id);
        if (client !== convex) return;
        if (chat.read()) trim(); else if (chats.get(m._id) === chat && !looked.includes(m._id)) drop(m._id); // not now: the next time
      }
      if (client === convex) copyTimer = null;
    }, copyAfter);
    copyTimer.unref?.();
  }
  /** Lets go of chats nobody looks at and no mate is at work in. */
  function trim() {
    for (const [id, chat] of chats) if (!looked.slice(0, OPEN).includes(id) && !followed.has(id) && !chat.busy() && !chat.waiting()) { saveNow(); drop(id); }
  }
  function drop(id) { chats.get(id)?.close(); chats.delete(id); dropJobs(id); feeds.get(`macs:${id}`)?.stop(); feeds.delete(`macs:${id}`); const at = looked.indexOf(id); if (at >= 0) looked.splice(at, 1); }
  function letGo(id) { hands.remove(id); drop(id); macs.delete(id); outbox.forget(id); delete data.jobs[id]; delete data.copied[id]; delete data.routines[id]; fs.rmSync(file(`chats/${id}.json`), { force: true }); }
  function look(id) {
    looked.splice(0, looked.length, id, ...looked.filter((x) => x !== id));
    trim();
  }
  /** Whether the person has it in front of them, on this Mac (../presence.cjs): their phone need not ring for it then. false: nobody can be told now. */
  const inView = (id, here) => (convex && online && data.mates.some((m) => m._id === id) ? convex.mutation(api().mates.index[here ? "markOwnerSeen" : "markOwnerLeft"], { mateId: id }) : false);

  // ---- routines ----

  const routine = (r) => {
    const schedule = r.schedule.kind === "interval" ? { every: "minutes", minutes: r.schedule.minutes } : { every: r.schedule.on ?? "day", at: `${String(r.schedule.hour).padStart(2, "0")}:${String(r.schedule.minute).padStart(2, "0")}` };
    return { id: r._id, name: r.title, task: r.prompt, schedule, said: say(schedule, locale), paused: r.status === "paused", nextAt: r.nextRunAt, ...(r.lastRunAt ? { lastAt: r.lastRunAt } : {}) };
  };
  function routines(id) {
    doc(id);
    if (over() && data.routines[id]) return data.routines[id];
    return feed(`routines:${id}`, [[api().mates.routines.list, { mateId: id }]], (list) => list.map(routine), (list) => { data.routines[id] = list; save(); on.routines?.(id, list); });
  }

  // ---- what the app asks ----

  /** For what does not go through `ask`: with nobody signed in, the reason is that and not the connection. */
  const signedInFirst = () => { if (!session.signedIn()) throw new Error("Sign in to Mates Cloud first."); };

  /**
   * "job": the mate was last seen at work, or a message to it is not known to have arrived, and it is out of reach now, so that nobody here can know how
   * far it is. Otherwise null.
   */
  function openJob(id) {
    const there = data.mates.some((m) => m._id === id), reach = away() ? false : there || !loaded;
    if (reach || (!data.jobs[id] && !outbox.mates(whose()).includes(id))) return null;
    return "job";
  }
  const link = () => (session.busy() || (signing?.browser && !session.signedIn()) ? "signing-in" : over() ? "ended" : !session.signedIn() ? "signed-out" : online && loaded ? "ready" : lostTimer || online ? "connecting" : "offline");
  function account() {
    const u = session.user() || data.person;
    if (!u) return null;
    const left = data.standing?.available;
    return {
      name: data.user?.name || [u.firstName, u.lastName].filter(Boolean).join(" ") || u.email, email: data.user?.email || u.email, picture: data.picture?.data || null,
      workspace: data.workspaces.find((w) => w.id === data.workspaceId)?.name || "", workspacePicture: data.logos[data.workspaceId]?.data || null, workspaceId: data.workspaceId || "", workspaces: data.workspaces, ...(data.user ? { userId: data.user.id } : {}),
      ...(typeof data.admin === "boolean" ? { admin: data.admin } : {}),
      credits: typeof left === "number" ? `${rules().formatCredits(Math.max(0, left))} credits left` : null,
      // Nobody can use the service without an organization.
      ...(loaded && !data.workspaceId ? { blocked: own.words(), ...(own.mayRetry() ? { retry: true } : {}) } : { blocked: blocked(), ...(firstStep.of(spent()) ? { step: firstStep.of(spent()).label } : {}) }),
      callsOff: data.callsOff || null,
    };
  }

  return {
    /** Reads what was last seen and connects. Nothing is asked of the server before this. */
    start() {
      if (started) return;
      started = true;
      const was = readFile("last.json", {}), u = session.user();
      // Without a sign-in, it is still there to be looked at.
      if ((!was.server || was.server === keyOf(server)) && (u ? !was.person || was.person.id === u.id : was.person && was.server)) data = { ...blank(), ...was, server: keyOf(server) }; else clear();
      nameServer();
      connect();
      changed();
    },
    async close() {
      if (started) saveNow();
      closed = true;
      signing?.cancel();
      disconnect();
    },
    tick() {}, // routines run on the server
    working: () => over() ? 0 : [...chats.values()].filter((c) => c.busy()).length + apps.working(),
    state: () => ({ server: { name: serverName(), url: server.appUrl, own: server.own === true, ...(server.browser && { browser: true }) }, mates: mates(), needs: over() ? [] : [...needs(), ...hands.needs()], account: account(), can: { ...CAN, approvals: approves() ? APPROVALS : [] }, link: link(), models: models(), apps: here() ? apps.rows() : null, projects: here() ? projects.rows() : null, outside: here() ? data.outside ?? null : null }),
    mates, needs, apps: apps.calls, appSettings: apps.settings, appWork, activity: { get: activity.get },

    async signIn() {
      // The server is asked anew what it takes: it may have been updated since.
      if (server.own && (await useServer(server.appUrl)) !== "password") return;
      await session.signIn();
    },
    useServer,
    /** What the window calls it, and what this app says of it in that name. */
    serverName, naming: inItsName,
    /** Forgets the sign-in; what was last seen stays (`over`). `only` "signing-in": gives up a sign-in under way, and leaves everything else. */
    async signOut(only) {
      if (only === "signing-in") { signing?.cancel(); return session.cancel(); }
      await session.signOut();
    },
    accountDeletion: () => deletion.look(),
    async deleteAccount() { cloudLessons.hold(true); try { await deletion.remove(); } finally { cloudLessons.hold(false); } },
    /** The Mac goes to sleep, and is up again. */
    suspend() { hands.stop(); session.suspend(); },
    resume: () => session.resume(),
    openUrl: (url) => session.openUrl(url),
    makeOrganization: organization,
    /** On the server's own page (first-step.cjs). */
    async takeStep() { const step = firstStep.of(spent()); if (step) openLink(`${server.appUrl}${step.path}`); },
    async openWorkspace(id) {
      if (!data.workspaces.some((w) => w.id === id)) throw new Error("There is no such organization.");
      if (id === data.workspaceId) return;
      saveNow();
      enter(id);
      save();
      changed();
    },

    async chat(id) {
      const chat = chatOf(id);
      look(id);
      const read = chat.opened();
      if (chat.items().length || over()) read.catch(() => {}); else await read; // as last seen, and caught up from there
      return chat.items();
    },
    older: async (id) => !over() && chatOf(id).loadOlder(),
    /** For a mate that has another side on this Mac (../pairs.cjs): its chat as far as it is known now, asking nobody. `from`: it is whole from then on; null: from its beginning. */
    read(id) {
      doc(id);
      const chat = chats.get(id);
      if (chat) return { items: chat.items(), from: chat.from() };
      const { items = [] } = readFile(`chats/${id}.json`, {});
      return { items, from: items[0]?.at ?? now() };
    },
    /** Its chat back to its beginning, or to `since`: { items, all }, `all` false when there is more before them. */
    async whole(id, since) { const chat = chatOf(id); look(id); return await chat.whole(since); },
    /** Whether the server keeps what is said on a Mac. */
    keepsMac,
    copyUp,
    /** What was said to it on other Macs, as last seen, the oldest first; what comes later comes as `on.item`. */
    fromMacs(id) {
      if (data.mates.some((m) => m._id === id)) followMacs(id);
      return macs.get(id) ?? readFile(`chats/${id}.json`, {}).macs ?? [];
    },
    open: openJob,
    /** Why nothing can be made or sent now, or null. */
    whyNot: () => (!session.signedIn() ? "Sign in to Mates Cloud first." : !online || !loaded ? FAR : account().blocked && `${account().blocked.replace(/\.$/, "")}.`),
    /** Whether a mate of that organization was removed, here or elsewhere. Only the server's own list of it can say so. */
    gone: (id, organizationId) => Boolean(session.signedIn() && loaded && organizationId && organizationId === data.workspaceId && !made.has(id) && !data.mates.some((m) => m._id === id)),
    async send(id, text, more = {}) { signedInFirst(); const chat = chatOf(id); look(id); data.seen[id] = now(); hands.named(id, text); await chat.send(String(text || ""), undefined, more || {}); },
    async stop(id) { hands.stop(id); await chatOf(id).stop(); },
    async seen(id) { data.seen[id] = now(); if (data.unread[id]) { delete data.unread[id]; save(); changed(); } look(id); void (inView(id, true) || Promise.resolve()).catch(() => {}); },
    inView,
    clearChat: async () => notHere("A chat cannot be cleared"),

    async answer(needId, reply) {
      if (hands.needs().some((n) => n.id === needId)) return hands.answer(needId, reply);
      const at = String(needId).indexOf(":"), kind = needId.slice(0, at), id = needId.slice(at + 1);
      const yes = reply?.yes === true || reply?.answer === "yes" || reply?.answer === "always", text = String(reply?.text || "").trim();
      const need = needs().find((n) => n.id === needId);
      if (!need) return; // answered already, here or elsewhere
      if (kind === "approve") return void (await mutate(api().mates.approvals.decide, { approvalId: id, decision: yes ? "approved" : "denied", ...(reply?.answer === "always" && need.always ? { always: true } : {}) }, "Your answer did not get through. Try again."));
      if (!text) throw new Error("Write your answer first.");
      await mutate(api().mates.requests.answerAsOwner, { requestId: id, answer: text }, "Your answer did not get through. Try again.");
    },

    /** `clientId`: the mate's id on this Mac. Asked again with it, the server gives the same mate, and refuses one that was removed. */
    async create({ name, job, face, avatar, voice, model, effort, approval, clientId } = {}) {
      if (!data.workspaceId) throw new Error("Your account has no organization to make a mate in.");
      model ||= models()[0]?.id;
      face = characterOf(face);
      const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
      const asked = { organizationId: data.workspaceId, name: line(name, 40), instructions: String(job || "").trim(), shape: FACES.includes(face) ? face : FACES[0], ...(model ? { model } : {}), ...thinking(model || DEFAULT_MODEL, effort), ...approvalOf(approval), ...(zone ? { timezone: zone } : {}) };
      Object.assign(asked, avatar ? await avatarFor({ avatar }) : {});
      const make = (more) => mutate(api().mates.index.create, { ...asked, ...more }, NOT_MADE), knows = data.mates.some((m) => m.keepsMacChat);
      const id = !clientId || (data.mates.length && !knows) ? await make() : await make({ clientId }).catch((e) => {
        // With no mate before it, nobody knows yet whether the server takes one: one from before refuses the whole call, and has made nothing.
        if (knows || e.message !== NOT_MADE) throw e;
        return make();
      });
      made.add(id);
      // It can be spoken to once it is in the list, which is a moment away.
      if (!data.mates.some((m) => m._id === id)) await new Promise((resolve) => { const done = () => { clearTimeout(timer); arrivals.delete(look); resolve(); }, look = () => { if (data.mates.some((m) => m._id === id)) done(); }, timer = setTimeout(done, 5000); arrivals.add(look); });
      // With no mate before it, whether the server has the setting shows only now. Without it the mate asks, which is safe.
      const mine = data.mates.find((m) => m._id === id);
      if (mine?.approval && APPROVALS.includes(approval) && mine.approval !== approval) await mutate(api().mates.index.update, { mateId: id, approval }, "").catch(() => {});
      if (voice && mine?.voice !== undefined && mine.voice !== voice) await mutate(api().mates.index.update, { mateId: id, voice }, "").catch(() => {});
      return id;
    },
    async update(id, patch = {}) {
      const { model, voice } = doc(id);
      const next = { ...(patch.name !== undefined ? { name: line(patch.name, 40) } : {}), ...(patch.job !== undefined ? { instructions: String(patch.job).trim() } : {}), ...(FACES.includes(characterOf(patch.face)) ? { shape: characterOf(patch.face) } : {}), ...(patch.model ? { model: patch.model } : {}), ...thinking(patch.model || model || DEFAULT_MODEL, patch.effort), ...approvalOf(patch.approval), ...(patch.voice && voice !== undefined ? { voice: patch.voice } : {}), ...await avatarFor(patch) };
      if (Object.keys(next).length) await mutate(api().mates.index.update, { mateId: id, ...next }, "That could not be saved. Try again.");
    },
    async remove(id) {
      doc(id);
      await mutate(api().mates.index.remove, { mateId: id }, "The mate could not be removed. Try again.");
      letGo(id);
    },
    /** For one its owner removed while the server was out of reach (../pairs.cjs): nothing more is sent to it or kept of its chat here. */
    letGo,
    /** Removes that one on the server, whichever organization is open. One that is gone already is fine. */
    async end(id) {
      if (refused || !session.signedIn()) throw new Error("Sign in to Mates Cloud first.");
      if (await ask("query", api().mates.index.get, { mateId: id }, "The mate could not be read.")) await mutate(api().mates.index.remove, { mateId: id }, "The mate could not be removed. Try again.");
      letGo(id);
    },
    /** Whose mates these are, or null. */
    whose,

    routines: async (id) => routines(id),
    /** Only pausing and going on: a routine is written by asking the mate. */
    async saveRoutine(_id, { id: routineId, paused } = {}) {
      if (!routineId || paused === undefined) notHere("Ask the mate in its chat to add or change a routine: they are not written by hand");
      await mutate(api().mates.routines.setStatus, { routineId, status: paused ? "paused" : "active" }, "The routine could not be changed. Try again.");
    },
    async removeRoutine(_id, routineId) { await mutate(api().mates.routines.remove, { routineId }, "The routine could not be removed. Try again."); },
    runRoutine: async () => notHere("A routine cannot be started by hand"),
    phone,
    /** Opens a live call with a mate of here, or with none, for one that is only on this Mac. The organization open here pays, and the server looks at everything again. */
    async openCall(id, { sdp, voice, instructions, opening }) {
      signedInFirst();
      if (id) doc(id);
      const { mates: { voice: calls } } = api(), offer = { sdp, voice, instructions, opening };
      return await ask("action", id ? calls.open : calls.openForMac, id ? { mateId: id, ...offer } : { organizationId: data.workspaceId, ...offer }, "The call could not start. Try again.");
    },
    signedIn: () => session.signedIn() && Boolean(data.workspaceId),
    openOrg: () => data.workspaceId,
    /** What Wingmate can run on there, the default first. Empty until known. */
    macModels: () => data.macModels ?? [],
    /** Where Wingmate asks its AI (../mac-choice.cjs), for an hour; the organization open here pays. */
    async openMac(model) { signedInFirst(); return await ask("action", api().mates.mac.open, { organizationId: data.workspaceId, model }, "Wingmate could not start. Try again."); },
    /** The same for one turn of an app's builder on this Mac (../local-apps/cloud-agent.cjs). */
    async openBuilder({ model, effort, task }) { signedInFirst(); return await ask("action", api().mates.mac.openBuilder, { organizationId: data.workspaceId, model, ...(effort ? { effort } : {}), task }, "Mates is overloaded"); },
    usage: { get: usage.get, refresh: usage.refresh },
    settings: settings.calls,
    projects: projects.calls,
    lessons: { ...cloudLessons, open: lessonLinks.look },
    /** A mate as one file that goes out by a link (convex/mates/links.ts), by its id on the server. */
    mateShare: {
      /** `start` is what its owner begins with, `text` what "Start over" goes back to. */
      async get(mateId) {
        const found = await links("query", "draft", { mateId }, "The mate could not be opened. Try again.");
        if (!found) throw new Error("This mate cannot be shared.");
        const { text, now, shared, prepared } = found;
        return { text: now, start: prepared ? text : shared?.text ?? text, shared: Boolean(shared) };
      },
      /** Keeps it for the owner to look at, and gives it as it was kept: without what is private. */
      async prepare(mateId, text) { return (await links("mutation", "prepare", { mateId, text }, "The copy could not be saved. Try again.")).text; },
      /** Shares exactly this text, and gives its link. */
      async publish(mateId, text) { const at = appUrl(), { token } = await links("action", "publish", { mateId, text }, "The mate could not be shared. Try again."); return `${at}/mate/${token}`; },
      async stop(mateId) { await links("mutation", "stop", { mateId }, "The mate is still shared. Try again."); },
    },
    /** For ../main.cjs: a question of the browser, and what is kept here of a mate of the cloud alone. */
    hands,
    browser: hands.browser,
    openFiles: hands.openFiles,
    known: async (id) => hands.known(id),
    forget: async (id, item) => { hands.forget(id, item); changed(); },
    screen: { get: async (id) => { doc(id); return screens.get(id); }, connect: (id) => screens.connect(id), write: async (connection, bytes) => screens.write(connection, bytes), close: async (connection) => screens.close(connection) },
    avatars: drawn,
    /** Pictures came: lists that are not in the state are told again. */
    redraw() { settings.redraw(); projects.redraw(); },
    /** The window is gone. */
    leave: () => screens.leave(),
    notes: async () => "",
    saveNotes: async () => notHere("A mate has no notes"),
  };
}

module.exports = { createCloud, SCHEME };
