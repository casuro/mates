// The organization's apps (apps/web/convex/microApps), in the shapes the window has for them (`AppsApi` in src/types.ts): the list, one
// builder's chat, publishing, and what keeps a working copy's computer awake. The view that draws it is electron/app-preview.cjs.
// The server says who may do what; the list alone does not say whether a builder is at work, so an app that changed is looked into.

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { createConversation } = require("./conversation.cjs");
const { createAppManage } = require("./app-manage.cjs");
const { safe } = require("./servers.cjs");

const OPEN = 3; // apps followed after they were last looked at; one at work is followed anyway
const RECENT = 15 * 60_000; // on the first start, a builder this lately at work may still be
const BEAT = 4 * 60_000; // the web's own times (use-preview-wake.ts): a working copy's computer sleeps 15 minutes after its last use
const MAY_SLEEP = 10 * 60_000, SURELY_AWAKE = 12 * 60_000;
const WAKING = 300_000;
const PROMPT = 4000; // what the server keeps of a new app's description; all of it is sent from here
const COVER = 3_000_000;

/** The builder's steps, under way and done, as its chat on the web says them (app-builder-chat.tsx; a test holds the two together). */
const STEPS = {
  write: ["Writing the app", "Updated the app"],
  edit: ["Writing the app", "Updated the app"],
  read: ["Reading the app", "Read the app"],
  bash: ["Running a command", "Ran a command"],
  grep: ["Searching files", "Searched files"],
  glob: ["Searching files", "Searched files"],
  save_data_model: ["Writing the data model", "Data model saved"],
  check: ["Checking the app", "Checked the app"],
  commit: ["Saving a version", "Saved a version"],
  declare_secret: ["Declaring a secret", "Declared a secret"],
  restart_preview: ["Restarting the preview", "Preview restarted"],
  web_search: ["Searching the web", "Searched the web"],
  web_fetch: ["Reading a page", "Read a page"],
  generate_image: ["Making a picture", "Made a picture"],
  list_models: ["Looking at the models", "Looked at the models"],
  create_agent: ["Creating a sub-agent", "Created a sub-agent"],
  remove_agent: ["Removing a sub-agent", "Removed a sub-agent"],
  name_app: ["Naming the app", "Named the app"],
  look: ["Looking at the app", "Looked at the app"],
  ask_owner: ["Asking you", "Asked you"],
};
/** A file or a name beside a step, never what is in it. */
const DETAIL = { write: "path", edit: "path", read: "path", look: "path", bash: "command", web_search: "query", generate_image: "prompt", name_app: "name", declare_secret: "name", create_agent: "name", remove_agent: "name" };
function step({ toolName, args = {}, result, isError }) {
  const of = args[DETAIL[toolName]], detail = typeof of === "string" ? of.replace(/\s+/g, " ").trim() : "";
  const short = ["write", "edit", "read"].includes(toolName) ? detail.split("/").pop() : detail.length > 44 ? `${detail.slice(0, 43)}…` : detail;
  const words = toolName === "task" ? [`${helper(args.agent)} is working`, `${helper(args.agent)} has worked`] : STEPS[toolName] || ["Working", "Worked"];
  return `${words[result === undefined ? 0 : 1]}${short ? `: ${short}` : ""}${isError ? " (failed)" : ""}`;
}
/** The pictures of its own working copy come back to the builder as a message. It is not one of the person's. */
const isReview = (m) => m?.role === "user" && Boolean(m.parts.find((p) => p.type === "text")?.text.trimStart().startsWith("[Design review]"));
const tidy = (list) => list.filter((m) => !isReview(m));
const helper = (key) => { const words = String(key || "").replace(/[_-]+/g, " ").trim(); return words ? words[0].toUpperCase() + words.slice(1) : "A helper"; };
function doing(messages) {
  if (isReview(messages.findLast((m) => m.role === "user"))) return "Checking the design";
  const last = messages.findLast((m) => m.role !== "system");
  if (!last || last.role === "user") return "Waiting for the builder";
  for (const part of last.parts.toReversed()) {
    if (part.type === "dynamic-tool" && part.state === "input-available") return part.toolName === "task" ? `${helper(part.input?.agent)} is working` : STEPS[part.toolName]?.[0] || "Working";
    if (part.type === "reasoning" && part.state === "streaming") return "Thinking";
    if (part.type === "text" && part.state === "streaming") return "Replying";
  }
  return "Working";
}

/**
 *   api, rules, ask, watch, line, faceOf, avatarOf, blocked   as in index.cjs
 *   home     () => { id, admin } of the open organization, or null
 *   kept     () => { list, about }: the server's list (null: no Apps here) and what is known beside it, by app; kept with the rest that was last seen
 *   dir      where chats and covers are kept
 *   signedInFirst  () throws, in words, when nobody is signed in; `over`: () => whether what is here is only to be looked at
 *   flue     (path) => a client for a conversation;  headers  () => what a request to the web app carries
 *   pictures, person   as in app-manage.cjs, the settings window
 *   on       { state(), app(id, view), settings(id, value), item(id, item), cleared(id), notify(notice), turns(id, messages, settlements, spoken), versions(id, releases) }
 */
const LOCAL = ["localhost", "127.0.0.1"];
/**
 * The web app's /apps/open/<slug> page for a working copy, which the gateway sends an unknown visitor to: { slug, state, back }, or null.
 * Only at the address this app is set to. A developer's web app on this computer may be on another port than the gateway was told.
 */
function signInOf(appUrl, url) {
  let to; try { to = new URL(url); } catch { return null; }
  const space = to.searchParams.get("space");
  const own = new URL(appUrl), local = own.protocol === "http:" && LOCAL.includes(own.hostname) && to.protocol === "http:" && LOCAL.includes(to.hostname);
  const slug = /^\/apps\/open\/([a-z0-9-]+)$/.exec(to.pathname)?.[1], state = to.searchParams.get("state");
  return (to.origin === own.origin || local) && slug && state && (space === "preview" || space === "live") ? { slug, state, space, back: to.searchParams.get("return") } : null;
}

function createApps({ api, rules, ask, signedInFirst, watch, line, faceOf, avatarOf = () => null, blocked, home, person, pictures, kept, save, dir, flue, headers, fetch, openLink, appUrl, naming, over, now, settle, on }) {
  const open = new Map(); // app id -> what is followed of it
  const looked = []; // app ids, the last looked at first
  const waiters = new Set(); // whoever waits for the list
  const awake = new Map(); // app id -> { shown, phase, at, started, waking, timer }: its working copy's computer
  let listed = false;

  const file = (name) => path.join(dir, name);
  const read = (name) => { try { return JSON.parse(fs.readFileSync(file(name), "utf8")); } catch { return {}; } };
  const about = (id) => (kept().about[id] ??= {});
  const mine = (app) => app.mine || home()?.admin === true;
  const rowOf = (id) => kept().list?.find((a) => a._id === id);
  function doc(id) {
    const app = rowOf(id);
    if (!app) throw new Error("There is no such app.");
    if (!mine(app)) throw new Error("Only its maker or an admin can work on this app.");
    return app;
  }

  // ---- the list ----

  function listIs(list) {
    const before = new Map((kept().list || []).map((a) => [a._id, a])), first = !listed;
    kept().list = list;
    listed = true;
    for (const id of [...open.keys()]) if (!rowOf(id)) drop(id);
    for (const id of Object.keys(kept().about)) if (!rowOf(id) && !kept().about[id].first) delete kept().about[id];
    sweep();
    for (const app of list) {
      const known = before.get(app._id)?.updatedAt ?? (first ? now() - RECENT : 0);
      about(app._id).seen ??= now(); // not everything from before this app is news
      if (app.updatedAt > known) about(app._id).look = true;
    }
    lookInto();
    for (const go of waiters) go();
    save();
    on.state();
  }
  /** Whether the person may work on an app that is not theirs is known a little later than the list. */
  function lookInto() { for (const app of kept().list || []) if (about(app._id).look && mine(app)) { delete about(app._id).look; follow(app._id); } }

  /** A new one is in the list a moment after it was made. */
  async function arrives(id) {
    if (!rowOf(id)) await new Promise((resolve) => { const go = () => { if (rowOf(id)) { waiters.delete(go); clearTimeout(timer); resolve(); } }; const timer = setTimeout(() => { waiters.delete(go); resolve(); }, 5000); timer.unref?.(); waiters.add(go); });
  }

  const lastRelease = (a) => a?.server?.releases[0];
  const isGoing = (a) => { const r = lastRelease(a); return Boolean(r && rules().releaseInProgress(r.status)); };

  function rows() {
    if (!kept().list) return null;
    return kept().list.map((app) => {
      const a = open.get(app._id), k = kept().about[app._id] || {}, busy = Boolean(a?.chat?.busy()), going = isGoing(a);
      const status = busy || going ? "building" : k.problem ? "failed" : k.ask && !over() ? "waiting" : k.broken || k.unpublished ? "failed" : app.status === "paused" ? "paused" : app.status === "live" ? "live" : "ready";
      return {
        id: app._id, name: app.name, cover: app.coverUrl ? nameOf(app.coverUrl) : null, status,
        doing: busy ? a.chat.doing() : going ? "Publishing" : status === "waiting" ? "Waiting for you" : null, since: busy ? a.chat.since() : null,
        url: app.url || null, unread: Boolean(k.unread), updatedAt: app.updatedAt, mine: mine(app), host: app.host ?? "cloud", where: "cloud", // no host: a server from before apps were built on Macs
      };
    }).sort((x, y) => y.updatedAt - x.updatedAt);
  }

  // ---- covers: kept, so that they are there without a connection ----

  const nameOf = (url) => crypto.createHash("sha256").update(url).digest("hex").slice(0, 24);
  function sweep() {
    const wanted = new Set((kept().list || []).filter((a) => a.coverUrl).map((a) => nameOf(a.coverUrl)));
    try { for (const name of fs.readdirSync(file("covers"))) if (!wanted.has(name)) fs.rmSync(file(`covers/${name}`), { force: true }); } catch { /* none yet */ }
  }
  async function cover(id) {
    const from = rowOf(id)?.coverUrl;
    if (!from) return null;
    const at = file(`covers/${nameOf(from)}`);
    try { return fs.readFileSync(at, "utf8"); } catch { /* not read yet */ }
    signedInFirst();
    try {
      if (!safe(from)) return null;
      const res = await fetch(from, { signal: AbortSignal.timeout(20_000) }), type = res.headers.get("content-type")?.split(";")[0];
      if (!res.ok || !/^image\/(png|jpeg|webp)$/.test(type)) return null;
      const bytes = Buffer.from(await res.arrayBuffer());
      if (bytes.length > COVER) return null;
      const data = `data:${type};base64,${bytes.toString("base64")}`;
      if (rowOf(id)?.coverUrl === from) { fs.mkdirSync(file("covers"), { recursive: true }); fs.writeFileSync(at, data, { mode: 0o600 }); }
      return data;
    } catch { return null; } // its first letter is drawn instead
  }

  // ---- one app ----

  function entry(id) {
    doc(id);
    const known = open.get(id);
    if (known) return known;
    const a = { id, stops: [], server: undefined, chat: null, told: "", released: undefined };
    a.first = new Promise((resolve, reject) => { a.come = resolve; a.fail = reject; });
    a.first.catch(() => {});
    a.known = new Promise((resolve) => { a.chose = resolve; }); // what it runs on
    open.set(id, a);
    // As last seen, before there is anything from the server.
    const session = about(id).session;
    if (session) converse(a, session);
    watch(a.stops, api().microApps.apps.get, { appId: id }, (value) => serverSays(a, value), () => a.fail(new Error("This app could not be read. Try again.")));
    watch(a.stops, api().microApps.builderModel.choice, { appId: id }, (value) => { a.choice = value; a.chose(); changed(a); });
    return a;
  }
  function serverSays(a, value) {
    if (open.get(a.id) !== a) return;
    if (!value) { a.fail(new Error("This app is gone.")); return; } // the list says so too
    a.server = value;
    const k = about(a.id), last = value.releases[0];
    k.problem = Boolean(value.app.provisionError);
    k.unpublished = last?.status === "failed"; // the newest version is one that did not go live
    if (value.session && k.session !== value.session._id) { k.session = value.session._id; a.chat?.close(); a.chat = null; }
    if (value.session && !a.chat) converse(a, k.session);
    // What was published before this was followed is no news, and neither is the same again.
    const ended = last && !rules().releaseInProgress(last.status) ? `${last._id}:${last.status}` : null;
    if (a.released !== undefined && ended && ended !== a.released && (last.status === "live" || last.status === "failed")) notifyRelease(a, last);
    a.released = ended;
    on.versions(a.id, value.releases);
    a.come();
    void begin(a);
    changed(a);
    trim();
  }
  function notifyRelease(a, release) {
    const failed = release.status === "failed";
    about(a.id).unread = true;
    on.notify({ appId: a.id, kind: failed ? "failed" : "done", title: rowOf(a.id)?.name || "Your app", body: failed ? "Publishing failed. Open the app to see why." : `Version ${release.number} is live.` });
  }

  function converse(a, session) {
    const saved = read(`chats/${a.id}.json`);
    a.chat = createConversation({
      rules: rules(), who: "builder", joins: true, saved: { items: saved.items }, blocked, now, settle, doing,
      shape: { leadKey: "builder", tidy, step },
      client: flue(`apps/${session}`),
      on: {
        items(some, all) { if (all) on.cleared(a.id); for (const i of all || some) on.item(a.id, i); save(); },
        state: () => changed(a),
        read: () => { hear(a); void begin(a); setImmediate(trim); },
        ended: (end) => ended(a, end),
      },
    });
    if (over()) a.chat.hold(true); else a.chat.start();
  }
  /** What its last read says about the app, for when it is no longer followed. */
  function hear(a) {
    const k = about(a.id), found = rules().openAsk(a.chat.messages()), last = a.chat.settlements().at(-1);
    k.ask = found && found.id !== k.answered ? found : null;
    k.broken = !a.chat.busy() && last?.outcome === "failed";
    // It may have ended before this app was listening.
    const end = a.heard ? null : a.chat.last();
    a.heard = true;
    if (end && !a.chat.busy() && end.at > Math.max(k.seen || 0, k.told || 0)) ended(a, end);
    on.turns(a.id, a.chat.messages(), a.chat.settlements(), tidy(a.chat.messages()));
    save();
  }
  function ended(a, { outcome, text, at }) {
    about(a.id).told = at;
    if (outcome !== "aborted") {
      about(a.id).unread = true;
      const { ask } = about(a.id);
      on.notify({
        appId: a.id, title: rowOf(a.id)?.name || "Your app", at,
        ...(ask ? { kind: "needs", body: line(ask.questions[0].question, 200) } : outcome === "failed" ? { kind: "failed", body: "Could not finish. Open the app to see why." } : { kind: "done", body: line(text || "The builder is done.", 200) }),
      });
    }
    save();
    changed(a);
    setImmediate(trim);
  }

  /**
   * A new app starts with its description, as on the web: taken from the server, which gives it once, and sent as the first message.
   * Only for an app made or opened here: one that is merely followed is left to the window it was made in.
   */
  async function begin(a) {
    const k = about(a.id);
    if (a.beginning || !a.chat?.empty() || !(k.first || (a.opened && a.server?.session?.pendingPrompt))) return;
    a.beginning = true;
    try {
      if (!k.first?.taken) {
        const text = await ask("mutation", api().microApps.apps.takePendingPrompt, { appId: a.id }, "The builder could not be given your description. Open the app again.");
        if (!text) { delete k.first; return; } // another window has sent it
        k.first = { text: k.first?.text || text, taken: true };
        save();
      }
      await a.chat.send(k.first.text, `first-${a.id}`);
      delete k.first;
    } catch (e) { a.chat?.fail(e.message); } finally { save(); if (open.get(a.id) === a) setTimeout(() => { a.beginning = false; }, 5000).unref?.(); }
  }

  function changed(a) {
    if (open.get(a.id) !== a) return;
    on.state();
    if (!a.opened || !a.server) return;
    const view = viewOf(a), as = JSON.stringify(view);
    if (as !== a.told) { a.told = as; on.app(a.id, view); }
  }
  const previewUrl = (a) => { try { const { hostname } = new URL(a.server.url), { slug } = a.server.app; return hostname.startsWith(`${slug}.`) ? rules().previewAddress(slug, hostname.slice(slug.length + 1)) : null; } catch { return null; } };
  function viewOf(a) {
    const { app, session, releases, mate } = a.server, last = releases[0], live = releases.find((r) => r._id === app.liveReleaseId), going = isGoing(a);
    const canPublish = Boolean(session?.headCommit && !going && !app.provisionError && live?.commit !== session.headCommit);
    const page = Boolean((session?.headCommit || session?.firstPageAt) && previewUrl(a));
    return {
      builder: mate ? { name: mate.name, face: faceOf({ _id: app._id, ...mate }), avatar: avatarOf(mate.avatar), ...(mate.voice ? { voice: mate.voice } : {}) } : { name: "Builder", face: "penguin" },
      problem: app.provisionError ? line(app.provisionError, 300) : null,
      ask: about(a.id).ask || null,
      preview: page ? awake.get(a.id)?.phase || "ready" : "building",
      previewUrl: page ? previewUrl(a).replace(/\/$/, "") : null,
      canPublish, version: live?.number ?? null,
      publishing: going ? { version: last.number, step: last.status } : null,
      publishError: last?.status === "failed" ? line(last.error, 300) || "The version could not be put live." : null,
      newData: canPublish && rules().dataModelChanges(live?.dataModel, session.dataModel) ? session.dataModel : null,
      runs: a.choice ? { on: "cloud", model: a.choice.model, ...(a.choice.thinkingLevel ? { effort: a.choice.thinkingLevel } : {}) } : null,
      kit: null, folder: null, // of an app on this Mac
    };
  }

  function follow(id) { try { entry(id); } catch { /* gone, or not theirs */ } }
  function look(id) {
    looked.splice(0, looked.length, id, ...looked.filter((x) => x !== id));
    const a = entry(id);
    a.opened = true;
    trim();
    return a;
  }
  /** Lets go of apps nobody looks at and nothing happens in. */
  function trim() {
    for (const a of [...open.values()]) if (!looked.slice(0, OPEN).includes(a.id) && !awake.get(a.id)?.shown && a.server && !isGoing(a) && (a.chat ? a.chat.read() && !a.chat.busy() : !a.server.session)) { keep(a); drop(a.id); }
  }
  function drop(id) {
    const a = open.get(id);
    if (!a) return;
    open.delete(id);
    a.gone = true;
    a.fail(new Error("This app is no longer open."));
    a.stops.forEach((stop) => stop());
    a.chat?.close();
    const at = looked.indexOf(id);
    if (at >= 0) looked.splice(at, 1);
    sleep(id);
  }
  function keep(a) {
    if (!a.chat) return;
    try {
      fs.mkdirSync(file("chats"), { recursive: true });
      fs.writeFileSync(file(`chats/${a.id}.json`), JSON.stringify({ items: a.chat.items().filter((i) => i.id !== "trouble").slice(-300) }), { mode: 0o600 });
    } catch (e) { console.error(`[mates] an app's chat could not be kept: ${e.message}`); }
  }

  /** Until the server has answered, or the time is up. */
  const soon = (promise, text) => { let timer; return Promise.race([promise, new Promise((_resolve, reject) => { timer = setTimeout(() => reject(new Error(text)), 10_000); timer.unref?.(); })]).finally(() => clearTimeout(timer)); };
  async function ready(id) {
    const a = look(id);
    if (!a.server) signedInFirst();
    if (!a.server) await soon(a.first, "This app could not be read yet. Check your connection.");
    return a;
  }
  async function chatting(id) {
    const a = await (open.get(id)?.chat ? look(id) : ready(id));
    if (!a.chat) throw new Error("This app has no builder yet. Try again in a moment.");
    return a;
  }

  // ---- its working copy's computer ----

  const waker = (id) => { let w = awake.get(id); if (!w) awake.set(id, w = { shown: false, phase: "ready", at: 0, started: false, waking: null, timer: null }); return w; };
  const phaseIs = (id, phase) => { const w = waker(id); if (w.phase === phase) return; w.phase = phase; const a = open.get(id); if (a) changed(a); };
  /** Reaches its computer, or starts another. `aloud`: someone waits for it, so what goes wrong is theirs to know. */
  function rouse(a, aloud) {
    const w = waker(a.id);
    w.waking ??= (async () => {
      const res = await fetch(`${appUrl()}/api/flue/apps/${a.server.session._id}/preview`, { method: "POST", headers: await headers(), signal: AbortSignal.timeout(WAKING) });
      const body = await res.json().catch(() => null);
      if (!res.ok || !body?.state) throw new Error("not woken");
      w.at = now();
      if (body.state === "started") w.started = true;
      // Started again while its page is in view: the page is loaded again, once the window has seen this.
      if (w.started && w.shown && w.phase === "ready") { phaseIs(a.id, "waking"); await new Promise((r) => setTimeout(r, 250)); }
      phaseIs(a.id, "ready");
    })().finally(() => { w.waking = null; });
    return w.waking.catch(() => {
      if (!aloud) return; // it shows still; the next beat tries again
      phaseIs(a.id, "failed");
      throw new Error("The preview did not start. Try again.");
    });
  }
  function sleep(id) { const w = awake.get(id); if (w) { clearInterval(w.timer); awake.delete(id); } }

  const lives = new Map(); // app id -> { shown, version }: what is live, in a view. It needs no computer
  const liveOf = (key) => /^(.+):live$/.exec(key)?.[1];
  function openLive(id) {
    const app = rowOf(id), a = open.get(id), version = (a?.server ? viewOf(a).version : null) ?? app?.liveReleaseNumber, was = lives.get(id);
    if (!app?.url) throw new Error("This app is not live.");
    lives.set(id, { shown: true, version });
    return { url: app.url, started: Boolean(was && was.version !== version) };
  }

  const view = {
    /** Comes into view, and is kept awake from here on. `started`: its computer was started anew since it was last opened, or another version is live. */
    async open(id) {
      if (liveOf(id)) return openLive(liveOf(id));
      const a = await ready(id), w = waker(id), { session } = a.server;
      if (viewOf(a).preview === "building") throw new Error("There is no page to show yet.");
      w.shown = true;
      clearInterval(w.timer);
      w.timer = setInterval(() => void rouse(a, false), BEAT);
      w.timer.unref?.();
      if (now() - w.at > MAY_SLEEP || w.phase === "failed") {
        // Seen a moment ago by the server: shown at once, and made sure of behind it.
        if (session.previewUrl && now() - session.updatedAt < SURELY_AWAKE && w.phase !== "failed") {
          void rouse(a, false);
        } else { phaseIs(id, "waking"); await rouse(a, true); }
      }
      const { started } = w;
      w.started = false;
      return { url: previewUrl(a), started };
    },
    close(id) { const live = lives.get(liveOf(id)); if (live) live.shown = false; const w = awake.get(id); if (!w) return; w.shown = false; clearInterval(w.timer); trim(); },
    async wake(id) { if (liveOf(id)) return; const a = await ready(id); if (!a.server.session) return; phaseIs(id, "waking"); await rouse(a, true); },
    /**
     * The sign-in of a working copy, or of a live app that is not for everyone: its address sent the visitor to the web app, which is not signed in here. This asks the server for
     * the same one-time code the web would, bound to that visit, and answers with the address that takes it.
     */
    async enter(url) {
      const no = () => { throw new Error("The preview could not be opened."); };
      const { slug, state, space, back } = signInOf(appUrl(), url) ?? no(), live = space === "live";
      const row = kept().list?.find((x) => x.slug === slug), shown = live ? row && lives.get(row._id)?.shown : [...open.values()].find((x) => x.server?.app.slug === slug && awake.get(x.id)?.shown);
      if (!shown) no();
      const { callbackUrl } = await ask("mutation", api().microApps.access.issueHandoff, { slug, space, state }, "The preview could not be opened. Try again.");
      return rules().handoffRedirect(callbackUrl, back, slug, new URL(live ? row.url : shown.server.url).hostname.slice(slug.length + 1), space) || no();
    },
    signIn: (url) => signInOf(appUrl(), url) !== null,
    working: (id) => { const a = open.get(id); return Boolean(a?.chat?.busy() || (a?.server && !a.server.session?.headCommit)); },
  };

  // ---- what the window asks ----

  const change = (id, name, args, otherwise) => { doc(id); return ask("mutation", api().microApps.apps[name], { appId: id, ...args }, otherwise); };
  async function send(id, text, { id: messageId, ...more } = {}) {
    signedInFirst();
    const a = await chatting(id), k = about(id);
    k.seen = now();
    await a.chat.send(String(text || ""), messageId, more);
  }
  /** Counts from the builder's next turn. */
  async function setRuns(id, { on: where, model, effort } = {}) {
    if (where !== "cloud") throw new Error("In the cloud an app is built on Mates' models.");
    await ask("mutation", api().microApps.builderModel.setChoice, { appId: id, ...(model ? { model } : {}), ...(effort ? { thinkingLevel: effort } : {}) }, "That could not be saved. Try again.");
  }
  const calls = {
    async create({ prompt, runs } = {}) {
      const text = String(prompt || "").trim(), at = home();
      if (!text) throw new Error("Say what the app should do first.");
      if (!at || !kept().list) throw new Error("There are no apps here.");
      const why = blocked();
      if (why) throw new Error(`${why.replace(/\.$/, "")}. The app was not made.`);
      const { appId, sessionId } = await ask("mutation", api().microApps.apps.create, { organizationId: at.id, name: rules().suggestAppName(text) || "New app", prompt: text.slice(0, PROMPT) }, "The app could not be made. Look at your apps before you try again.");
      // Before its first message. Without it the builder runs on what the organization gives it, and `AppView.runs` says so.
      if (runs?.on === "cloud" && (runs.model || runs.effort)) await setRuns(appId, runs).catch((e) => console.error(`[mates] a new app's model could not be set: ${e.message}`));
      kept().about[appId] = { seen: now(), session: sessionId, first: { text, taken: false } };
      save();
      await arrives(appId);
      follow(appId);
      return appId;
    },
    async setRuns(id, runs) { doc(id); await setRuns(id, runs); },
    cover,
    async get(id) { const a = await ready(id); if (a.choice === undefined && !over()) await Promise.race([a.known, new Promise((r) => { setTimeout(r, 1000); })]); void begin(a); const now_ = viewOf(a); a.told = JSON.stringify(now_); return now_; },
    async chat(id) {
      if (over()) return look(id).chat?.items() ?? [];
      const a = await chatting(id), reading = a.chat.opened();
      if (a.chat.items().length) reading.catch(() => {}); else await reading;
      void begin(a);
      return a.chat.items();
    },
    older: async (id) => !over() && (await chatting(id)).chat.loadOlder(),
    send,
    stop: async (id) => (await chatting(id)).chat.stop(),
    async seen(id) { doc(id); const k = about(id); k.seen = now(); if (k.unread) { delete k.unread; save(); on.state(); } },
    async answer(id, askId, picks) {
      const a = await chatting(id), k = about(id), asked = k.ask;
      if (!asked || asked.id !== askId) return; // answered already, here or elsewhere
      const text = picks ? rules().answerText(asked.questions, picks) : "", before = k.answered;
      const put = (answered, open_) => { k.answered = answered; k.ask = open_; save(); changed(a); };
      put(askId, null);
      if (text) try { await send(id, text); } catch (e) { put(before, asked); throw e; }
    },
    /** Gives the id of the release, for `side.publishing`. `expectedCommit`: the version a copy on this Mac shows. The server refuses when it has a newer one. */
    async publish(id, agreed, expectedCommit) {
      const a = await ready(id);
      if (viewOf(a).newData && !agreed?.newData) throw Object.assign(new Error("This update changes what the app keeps. Agree to it first."), { code: "new-data", newData: viewOf(a).newData });
      const made = await ask("mutation", api().microApps.releases.release, { appId: id, ...(expectedCommit ? { expectedCommit } : {}), ...(agreed?.newData ? { acceptDataModel: true } : {}) }, "Publishing could not start. Look at the app before you try again.");
      return made?.releaseId;
    },
    retry: async (id) => void (await change(id, "retrySetup", {}, "It could not be set up again. Try again.")),
    async rename(id, name) { const next = line(name, 60); if (!next) throw new Error("Give the app a name."); await change(id, "rename", { name: next }, "The app could not be renamed. Try again."); },
    pause: async (id) => void (await change(id, "pause", {}, "The app could not be paused. Try again.")),
    resume: async (id) => void (await change(id, "resume", {}, "The app could not be resumed. Try again.")),
    async remove(id) {
      await change(id, "remove", {}, "The app could not be removed. Try again.");
      drop(id);
      delete kept().about[id];
      fs.rmSync(file(`chats/${id}.json`), { force: true });
    },
    async openWeb(id) { if (!rowOf(id)) throw new Error("There is no such app."); openLink(`${appUrl()}/apps/${id}`); },
  };

  /** For the copy of an app on this Mac (../local-apps/index.cjs). Nothing here waits for the server but `arrives`, `whole` and `send`. */
  const side = {
    arrives, send,
    /** Its chat as far as it is known now, as cloud/index.cjs `read` of a mate. */
    read(id) {
      const chat = open.get(id)?.chat;
      if (chat) return { items: chat.items(), from: chat.from() };
      const { items = [] } = read(`chats/${id}.json`);
      return { items, from: items[0]?.at ?? now() };
    },
    whole: async (id, since) => (await chatting(id)).chat.whole(since),
    /** The newest saved version, once it is followed. */
    saved: (id) => open.get(id)?.server?.session?.headCommit ?? null,
    /** How one publishing goes, or went; null when that is not known. */
    async publishing(id, releaseId) {
      const { app, url, releases } = (open.get(id)?.server ? open.get(id) : await ready(id)).server, r = releases.find((x) => x._id === releaseId);
      return r ? { going: rules().releaseInProgress(r.status), failed: r.status === "failed" ? line(r.error, 300) || "The version could not be put live." : null, version: r.number, url, isPrivate: app.visibility !== "public" } : null;
    },
    /** The app the server made for this `clientId`, where it says so. */
    made: (clientId) => kept().list?.find((a) => a.clientId === clientId)?._id ?? null,
    /** Whether an app of that organization is not there any more. */
    gone: (id, org) => Boolean(listed && !over() && kept().list && home()?.id === org && !rowOf(id)),
    words: () => ({ nameFor: rules().suggestAppName, answerText: rules().answerText }),
  };

  const manage = createAppManage({ api, rules, ask, watch, line, openLink, signedInFirst, soon, doc, home: () => home()?.id, person, pictures, appUrl, naming, now, on: (id, value) => on.settings?.(id, value) });

  return {
    calls: { ...calls, view }, settings: manage.calls, side, rows, lookInto,
    /** The apps of an organization, if it has them. `stops`: where to put what ends the following. */
    enter(stops, organizationId) {
      listed = false;
      let has = false, asked = false, last = null;
      const flagIs = (is) => {
        has = is;
        if (!is) { leave(); kept().list = null; save(); on.state(); return; }
        if (last) listIs(last);
        if (asked) return;
        asked = true;
        watch(stops, api().microApps.apps.list, { organizationId }, (list) => { last = list; if (has) listIs(list); });
      };
      watch(stops, api().microApps.flag.enabled, { organizationId }, flagIs, () => flagIs(false)); // a server that does not know the question has no apps

    },
    leave,
    saveNow() { for (const a of [...open.values()]) { a.chat?.flush(); keep(a); } },
    nudge() { for (const a of open.values()) { a.chat?.nudge(); void begin(a); } },
    /** Reads the apps last worked on, for what was done in them. */
    recent(count) { for (const app of (kept().list || []).filter(mine).sort((a, b) => b.updatedAt - a.updatedAt).slice(0, count)) follow(app._id); },
    has: (id) => Boolean(rowOf(id)),
    working: () => [...open.values()].filter((a) => a.chat?.busy()).length,
  };
  function leave() { manage.leave(); for (const id of [...open.keys()]) drop(id); for (const id of [...awake.keys()]) sleep(id); looked.length = 0; }
}

module.exports = { createApps, STEPS, signInOf };
