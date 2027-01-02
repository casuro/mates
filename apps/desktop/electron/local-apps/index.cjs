// The apps of this window, wherever each is: on this Mac (kit, project, git, builder) or in Casuro's cloud (../cloud/apps.cjs), with the same calls for
// both (`AppsApi` and `AppSettingsApi` in src/types.ts). docs/mates-desktop.md, "One app, two places". An app and its copy here are one row, by one id: the one it
// was born with. sync.cjs carries its work; this file decides where it is, keeps its one chat, and brings what could not go before.
//
// A record of an app is made once it has something here (<dir>/apps.json). What sync.cjs keeps in it is told in that file. The rest:
//
//   name, host        as `AppRow`;  named, hosted: the server does not have it yet
//   born              "mac" or "cloud": where it was made
//   where             where it is now;  going: where it goes, once its builder's turn is over;  asked: its owner said so
//   picked            its owner put it in the cloud, so opening it does not bring it here
//   due               it is to get its place on the server by itself: made while signed in, and free to be anywhere
//   queue             messages that wait for the tools, or for the move: { id, at, text, reply? }
//   left              { mac, cloud }: until when that side knows the chat. Missing: it never had it;  fresh: the side that is yet to be told the rest
//   notes             what this file said in its chat, and messages nobody took
//   runs              what it is to run on once it has moved. Missing: what it runs on now, where that can go along
//   needs             { what, at }: as of version `at` its preview needs what only the cloud has;  said: the last thing said of that or of what went wrong
//   mate              the mate on this Mac that had it built, whose face its builder has;  given: that mate named it, which its builder is yet to be told
//   page              its builder has made a page
//   cover, shot       the name of its picture here, and whether Casuro is still to get it;  unread, updatedAt, createdAt;  listed: the server's list had it

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { newId, writeFile } = require("../store.cjs");
const { merge, handover } = require("../same-chat.cjs");
const { createSync, samePerson, later } = require("./sync.cjs");
const { createManage } = require("./manage.cjs");

const LABEL = { claude: "Claude Code", codex: "Codex", cloud: "Mates" };
const NEEDS = { secrets: "its secrets", files: "a place for files", ai: "AI", webhooks: "webhooks", "sign-in": "a sign-in of its own" };
const HERE = { off: "resting, starts when it is opened", starting: "starting", ready: "running", failed: "not running, it could not start", stopped: "stopped" }; // for a mate
const PHASE = { off: "ready", starting: "waking", ready: "ready", failed: "failed", stopped: "stopped" };
const SOONEST = 5000, LATEST = 5 * 60_000;
const NO_KIT = "Building on this Mac needs a Mac with Apple silicon.";
const oneLine = (text, max) => String(text ?? "").replace(/\s+/g, " ").trim().slice(0, max);
const coded = (code, text) => Object.assign(new Error(text), { code });

/**
 *   dir           <dir>/apps.json and <dir>/covers
 *   kit, git, projects
 *   makeBuilder   (what this file gives it) => builder.cjs
 *   cloud         the cloud's home: apps, appSettings, appWork
 *   ready         (agent) => whether that plan is signed in on this Mac
 *   tell          (key, what, signal) => what an AI that takes over the chat is told (summaries.cjs)
 *   forget        (key) what it kept for that is of no use any more
 *   send          (channel, ...args) to the window;  changed () the state is to be told again;  notify ({ appId, title, body })
 *   shut          (id) => the view of its preview is of no use any more
 *   openFolder    (path)
 *   mate          (id) => { name, face, avatar } of a mate on this Mac, or null
 */
function createLocalApps({ dir, kit, git, projects, makeBuilder, cloud, ready = () => true, tell = async (_key, what) => handover(what), forget = () => {}, send = () => {}, changed = () => {}, notify = () => {}, shut = () => {}, openFolder = async () => {}, mate = () => null, soonest = SOONEST, now = Date.now }) {
  const side = cloud.appWork, file = path.join(dir, "apps.json");
  let list = [], theirs = null, was = "", wait = soonest, timer = null, closed = false; // `theirs`: the server's rows, as last told
  const doing = new Map(); // id -> what is being done for it now
  const views = new Map(); // id -> the cloud's view of it
  const told = new Map(); // id -> the view the window has
  const unsent = new Map(); // id -> whether something here is not in Casuro
  const ended = new Map(); // id -> how its last turn ended, until that is looked into
  const heads = new Map(); // id -> the newest version Casuro has, as last heard
  const served = new Set(); // ids of apps whose preview is up

  // ---- records ----

  function read() {
    let kept = [];
    try { kept = JSON.parse(fs.readFileSync(file, "utf8")); } catch (e) { if (e.code !== "ENOENT") { console.error(`[apps] the list of apps could not be read: ${e.message}`); try { fs.renameSync(file, `${file}.unreadable-${now()}`); } catch { /* it is gone */ } } }
    list = Array.isArray(kept) ? kept : [];
    // A folder nobody lists any more is still somebody's work.
    for (const id of projects.list()) if (!list.some((r) => r.id === id)) list.push({ id, name: "App", host: "mac", born: "mac", where: "mac", cloud: null, base: null, page: true, createdAt: now(), updatedAt: now() });
  }
  const save = () => { fs.mkdirSync(dir, { recursive: true }); writeFile(file, JSON.stringify(list, null, 2)); };
  const own = (id) => list.find((r) => r.id === id) ?? null;
  const of = (cloudId) => list.find((r) => r.cloud === cloudId) ?? null;
  const rowOf = (r) => (r.cloud && theirs?.find((a) => a.id === r.cloud)) || null;
  const add = (r) => { list.push(r); save(); return r; };
  function fromCloud(id, { name, host, updatedAt = now() }) {
    const who = side.who();
    if (!who) throw new Error("Sign in to Mates Cloud first.");
    return add({ id, name, host, born: "cloud", where: "cloud", cloud: id, org: who.org, by: who.by, base: null, page: true, createdAt: now(), updatedAt });
  }
  /** The record of an app, also of one that was only in the cloud until now. */
  function need(id) {
    const known = own(id), row = theirs?.find((a) => a.id === id);
    if (known) return known;
    if (!row) throw new Error("There is no such app.");
    if (!row.mine) throw new Error("Only its maker or an admin can work on this app.");
    return fromCloud(id, row);
  }
  /** One that came from Casuro is seen by whoever it is of, and signed out. One made here is always seen. */
  const seen = (r) => { const who = side.who(); return r.born === "mac" || !who || (samePerson(r.by, who.by) && r.org === who.org); };

  // ---- the published app, for its builder and for mates ----

  const online = {
    async status(id) {
      const r = own(id);
      if (r && !r.cloud) return { is: "not published", address: null, whoCanOpen: "private" };
      if (!side.who()) throw new Error("The owner is not signed in to the cloud, where apps are published. They sign in first.");
      const { commit, ...its } = await cloud.appSettings.status(r?.cloud ?? id);
      return { ...its, ...(r?.where === "mac" ? { unpublishedChanges: commit !== r.base || Boolean(unsent.get(r.id)) } : {}) };
    },
    async logs(id) {
      if ((await online.status(id)).is === "not published") throw new Error("This app is not published yet, so there is no live log.");
      return cloud.appSettings.logs(own(id)?.cloud ?? id);
    },
    /** As a turn of the builder ends, which its owner asked for it in. In words: what came of it. */
    async publish(id) {
      const r = own(id);
      if (r.cloud && side.who()) {
        const { commit, publishing } = await cloud.appSettings.status(r.cloud);
        if (publishing) throw new Error(`Version ${publishing} is being published already.`);
        if (commit && commit === r.base && !(await sync.unsent(r))) return "The newest version is live already.";
      }
      try { await putLive(r); } catch (e) { throw e.code === "new-data" ? new Error("This update changes what the app keeps. Look at it and agree to it with Update.") : e; }
      return "Publishing. It takes a few minutes.";
    },
    async run(id, on) { await cloud.apps[on ? "resume" : "pause"](published(id)); },
    async who(id, to) { await cloud.appSettings.setWho(published(id), to); },
  };
  function published(id) { const r = own(id); if (!r?.cloud) throw new Error("This app is not published yet."); return r.cloud; }

  const builder = makeBuilder({
    naming: (text) => naming(text),
    async before(id) { const r = own(id); if (r) await sync.before(r); },
    async after(id, { outcome }) {
      const r = own(id);
      if (!r) return;
      ended.set(id, outcome);
      r.updatedAt = now();
      if (outcome !== "stopped") r.unread = true;
      save();
      await sync.after(r, { by: naming(LABEL[builder.row(id).agent]) });
    },
    online,
    nameOf: (id) => own(id)?.name ?? null,
    person: () => side.person(),
    answerText: (...a) => side.words().answerText(...a),
    notify: ({ id, ...notice }) => notify({ appId: id, ...notice }),
    on: {
      state(id) { changed(); const r = own(id); if (!r) return; show(r); if (!builder.busy(id) && (ended.has(id) || r.going)) void run(r); },
      item(id, item) {
        const r = own(id);
        if (r && !r.page && item.kind === "step" && /^Updated the app: .*page\.tsx$/.test(item.text)) { r.page = true; save(); }
        send("on:item", id, item);
      },
      name(id, name) { const r = own(id); if (!r) return; r.name = oneLine(name, 60) || r.name; if (r.cloud) r.named = true; save(); changed(); },
    },
  });
  const sync = createSync({ dir, git, projects, server: side, solve: (id, about) => builder.solve(id, about), save, gone: lost });
  const manage = createManage({
    here: (id) => { const r = own(id); return r?.where === "mac" ? r : null; }, cloudId: (id) => { const r = own(id); return r ? r.cloud : id; },
    settings: cloud.appSettings, reaches: sync.reaches, signedIn: () => Boolean(side.who()), git, projects, busy: builder.busy, there: onServer,
    async restored(r) { r.updatedAt = now(); save(); await projects.ready(r.id); await facts(r); void run(r); }, on: (id, value) => send("on:appSettings", id, value),
  });

  // ---- what the window sees ----

  const serverName = () => cloud.serverName?.() ?? "Mates Cloud", naming = (text) => cloud.naming?.(text) ?? text;
  /** What an app on this Mac still waits for, or null. */
  function kitOf(r) {
    const { is, done, total, why } = kit.state();
    if (is === "ready" || (r.where !== "mac" && r.going !== "mac")) return null;
    return is === "downloading" ? { is, done, total } : is === "failed" ? { is, why } : { is };
  }
  const moving = (r) => (r.going && !kitOf(r) ? (r.going === "mac" ? "Moving to this Mac" : `Moving to ${serverName()}`) : null);
  function localRow(r) {
    const c = rowOf(r), b = builder.row(r.id), out = c?.status === "building" && c.doing === "Publishing" ? c.doing : null, tools = kitOf(r), does = b.doing ?? moving(r) ?? (tools?.is === "downloading" ? "Downloading its tools" : out);
    const status = does ? "building" : b.ask || tools ? "waiting" : b.failed || c?.status === "failed" ? "failed" : c?.status === "live" || c?.status === "paused" ? c.status : "ready";
    return {
      id: r.id, name: r.name, cover: r.cover ?? c?.cover ?? null, status, doing: does ?? (status === "waiting" ? "Waiting for you" : null), since: b.since,
      url: c?.url ?? null, unread: Boolean(r.unread || c?.unread), updatedAt: Math.max(r.updatedAt, c?.updatedAt ?? 0), mine: true, host: r.host, where: "mac", ...(r.cloud ? { cloud: r.cloud } : {}), ...(r.going ? { going: r.going } : {}),
    };
  }
  function rows() {
    const shown = list.filter((r) => !r.leaving && r.where === "mac" && seen(r)), hidden = new Set(list.filter((r) => r.where === "mac" || r.leaving).map((r) => r.cloud));
    if (!theirs && !shown.length && !kit.able) return null;
    // Its place was made and nobody has heard yet: that row is this app.
    for (const r of list) if (r.placing) hidden.add(side.made(r.clientId));
    const rest = (theirs ?? []).filter((a) => !hidden.has(a.id)).map((a) => {
      const r = of(a.id), does = r && moving(r);
      return r ? { ...a, id: r.id, ...(r.id !== a.id ? { cloud: a.id } : {}), host: r.host, ...(r.going ? { going: r.going } : {}), unread: a.unread || Boolean(r.unread), ...(does && a.status !== "building" ? { status: "building", doing: does } : {}) } : a;
    });
    return [...shown.map(localRow), ...rest].sort((a, b) => b.updatedAt - a.updatedAt);
  }
  function viewOf(r) {
    const v = views.get(r.id);
    if (r.where === "cloud") return v && { ...v, runs: r.runs ?? v.runs, kit: kitOf(r) };
    const { ask } = builder.row(r.id), p = projects.preview(r.id), here = projects.has(r.id), page = Boolean(r.page && here), publishing = v?.publishing ?? null;
    return {
      builder: (r.mate && mate(r.mate)) || { name: "Builder", face: "penguin" }, problem: v?.problem ?? null, ask, preview: page ? PHASE[p.is] : "building", previewUrl: page ? p.url ?? null : null,
      canPublish: page && !builder.busy(r.id) && !r.going && !publishing && !v?.problem && Boolean(!r.cloud || unsent.get(r.id) || v?.canPublish),
      version: v?.version ?? null, publishing, publishError: v?.publishError ?? null, newData: v?.newData ?? null,
      runs: r.runs ?? runsHere(r), kit: kitOf(r), folder: here ? projects.folder(r.id) : null,
    };
  }
  function show(r) {
    if (!told.has(r.id)) return;
    const view = viewOf(r), as = JSON.stringify(view);
    if (view && as !== told.get(r.id)) { told.set(r.id, as); send("on:app", r.id, view); }
  }
  const tellView = (r) => { const view = viewOf(r); told.set(r.id, JSON.stringify(view)); return view; };
  /** What git says of its folder. */
  async function facts(r) {
    if (!projects.has(r.id)) return;
    unsent.set(r.id, (await sync.unsent(r)) || (await git.changed(projects.folder(r.id))).length > 0);
    show(r);
  }
  /** Its state there is read, and followed while the window shows it. */
  async function look(r) { views.set(r.id, await cloud.apps.get(r.cloud)); show(r); }

  // ---- its one chat ----

  const waiting = (r) => (r.queue ?? []).map(({ id, at, text, reply }) => ({ id, at, kind: "user", text, queued: true, ...(reply ? { reply } : {}) }));
  const here = (r) => [...builder.items(r.id), ...(r.notes ?? [])].sort((a, b) => a.at - b.at).concat(waiting(r));
  /** Of nobody else's account. */
  const there = (r) => { const who = side.who(); return r.cloud && (!who || samePerson(who.by, r.by)) ? side.read(r.cloud) : { items: [], from: null }; };
  /** All that is known, at once: what was said here is not held back until the cloud's older pages come, which may be never. */
  const chat = (r) => merge({ mac: here(r), cloud: there(r).items, from: null });
  function put(r, item) { r.notes = [...(r.notes ?? []), item].slice(-200); save(); send("on:item", r.id, item); }
  const note = (r, text) => put(r, { id: newId(), at: now(), kind: "note", text });
  function redraw(r) { send("on:cleared", r.id); for (const i of chat(r)) send("on:item", r.id, i); }

  /** What was said on the other side since this one last had the chat. */
  async function missed(r, to) {
    const since = r.left?.[to] ?? null, first = since === null;
    let said = here(r), begins = true;
    if (to === "mac") {
      const whole = !r.cloud ? { items: [] } : await (sync.reaches(r) ? side.whole(r.cloud, since) : Promise.reject()).catch(() => ({ ...side.read(r.cloud), all: false }));
      said = whole.items; begins = whole.all !== false;
    }
    const items = said.filter((i) => !i.queued && i.at > (since ?? -Infinity));
    return items.length ? tell(`app:${r.id}`, { items, first, begins, name: "Builder" }) : "";
  }
  /** Gives a message to the side the app is on. */
  async function deliver(r, { id, text, reply, unprompted }) {
    const to = r.where, background = r.fresh === to ? await missed(r, to) : "";
    if (to === "cloud") await side.send(r.cloud, text, { id, reply, background, ...(unprompted ? { unprompted } : {}) });
    else {
      if (!projects.has(r.id)) await projects.create(r.id);
      if (!able(builder.row(r.id).agent)) { const other = ["claude", "codex"].find(ready); if (other) builder.setModel(r.id, { agent: other }); }
      const known = reply && builder.items(r.id).some((i) => i.id === reply.id);
      builder.send(r.id, text, { ...(unprompted ? { unprompted } : {}), ...(known ? { replyTo: reply.id } : {}), background: [background, r.given ? `The app has its name already: ${r.name}. Keep it.` : "", reply && !known ? `The message below answers this one: "${oneLine(reply.text, 500)}"` : ""].filter(Boolean).join("\n\n") });
    }
    if (r.fresh === to || r.given) { delete r.fresh; delete r.given; save(); }
  }

  // ---- where it is ----

  const atWork = (r) => { if (r.where === "mac") return builder.busy(r.id); const c = rowOf(r); return Boolean(c?.status === "building" && c.doing !== "Publishing"); };
  const anyPlan = () => ready("claude") || ready("codex");
  /** Whether it can be built on that here: on Casuro's models too, by whoever is signed in. */
  const able = (on) => (on === "cloud" ? Boolean(side.who()) : ready(on));
  const choice = (runs) => ({ agent: runs.on, model: runs.model, effort: runs.effort, fast: runs.fast });
  const runsHere = (r) => { const { agent, model, effort, fast } = builder.row(r.id); return { on: agent, ...(model ? { model } : {}), ...(effort ? { effort } : {}), ...(fast ? { fast } : {}) }; };

  /** It has a place on the server, and all that is here is in it. */
  async function onServer(r) {
    const why = sync.whyNot(r);
    if (why) throw side.who() && !side.ready() ? coded("offline", why) : new Error(why);
    await sync.place(r);
    await sync.send(r, { by: naming(LABEL[builder.row(r.id).agent]) });
    if (!r.cloud) throw new Error("This app was deleted in Mates Cloud.");
    await side.arrives(r.cloud);
    await facts(r);
  }
  async function move(r) {
    const to = r.going, from = r.where;
    if (to === "cloud") {
      await onServer(r);
      const runs = r.runs ?? runsHere(r);
      if (runs.on === "cloud") await cloud.apps.setRuns(r.cloud, runs).catch((e) => console.error(`[apps] what an app runs on could not be set: ${e.message}`));
      delete r.runs;
      await look(r);
    } else {
      if (r.cloud) {
        const why = sync.whyNot(r);
        if (why) throw side.who() && !side.ready() ? coded("offline", why) : new Error(why);
        try { await sync.take(r); } catch (e) { if (e.code !== "empty") throw e; } // nobody has saved a version: it begins here, on the starter
        if (!r.cloud) throw new Error("This app was deleted in Mates Cloud.");
      }
      if (!projects.has(r.id)) await projects.create(r.id);
      const what = r.host === "dynamic" ? projects.needsCloud(r.id) : null;
      r.needs = what ? { what, at: r.base } : undefined;
      if (what) throw coded("stays", `This app stays in Mates Cloud. Its preview needs ${NEEDS[what]}, which this Mac does not have.`);
      const runs = r.runs ?? (r.cloud ? (await cloud.apps.get(r.cloud).catch(() => null))?.runs : null), other = ["claude", "codex", "cloud"].find(able);
      if (runs && able(runs.on)) builder.setModel(r.id, choice(runs)); else if (!able(builder.row(r.id).agent) && other) builder.setModel(r.id, { agent: other });
      delete r.runs;
    }
    Object.assign(r, { left: { ...r.left, [from]: now() }, fresh: to, where: to });
    delete r.going;
    save();
    shut(r.id);
    const by = to === "cloud" ? "cloud" : builder.row(r.id).agent;
    note(r, `Now on ${to === "mac" && by === "cloud" ? "this Mac" : naming(LABEL[by])}`);
    if (to === "cloud") void projects.rest(r.id);
    await facts(r);
  }

  /**
   * All that is to be done for an app now, one thing after the other: what its last turn left, its move, the messages that waited for that, and what
   * the server does not have. Called whenever something changed. What cannot be done now is done another time. `aloud`: someone waits for its move.
   */
  function run(r, aloud = false) {
    const under = doing.get(r.id);
    if (under && aloud) return under.over.catch(() => {}).then(() => run(r, true));
    if (under) { under.again = true; return; }
    const job = { again: false };
    doing.set(r.id, job);
    job.over = (async () => {
      do { job.again = false; if (closed || r.leaving || !list.includes(r)) return; await steps(r, aloud); } while (job.again);
    })().finally(() => { doing.delete(r.id); show(r); changed(); });
    if (aloud) return job.over;
    job.over.catch((e) => { if (later(e)) again(); else console.error(`[apps] ${r.id}: ${e.message}`); });
  }
  async function steps(r, aloud) {
    if (ended.has(r.id) && !builder.busy(r.id)) { const outcome = ended.get(r.id); ended.delete(r.id); await afterTurn(r, outcome); }
    if (r.going && (atWork(r) || kitOf(r))) return; // goes on after its turn, or when the tools are there
    if (r.going) try { await move(r); } catch (e) {
      if (!aloud && later(e)) throw e;
      delete r.going;
      save();
      if (aloud) throw e;
      if (r.asked || e.code !== "stays" || r.said !== e.message) note(r, naming(e.message));
      r.said = e.message;
    } finally { if (!r.going) { delete r.asked; save(); } }
    if (r.queue && !kitOf(r)) {
      while (r.queue) {
        const [next] = r.queue;
        let no = null;
        try { await deliver(r, next); } catch (e) { if (later(e)) throw e; no = e; }
        r.queue = r.queue.filter((q) => q !== next);
        if (!r.queue.length) delete r.queue;
        save();
        // Its words stay in the chat, with why nobody took them.
        if (no) { put(r, { id: next.id, at: now(), kind: "user", text: next.text }); note(r, no.message); }
      }
      redraw(r);
    }
    if (r.where !== "mac" || !projects.has(r.id) || kitOf(r) || builder.busy(r.id)) return;
    try { await level(r); delete r.said; } catch (e) { if (later(e)) throw e; if (e.message !== r.said) { r.said = e.message; note(r, naming(e.message)); } }
    await facts(r);
    void manage.told(r.id);
  }
  /** Brings an app on this Mac and Casuro level, by itself. */
  async function level(r) {
    if (r.due && !r.cloud && r.page && !sync.whyNot(r)) await sync.place(r);
    if (!sync.reaches(r)) return;
    if (r.named) { await side.arrives(r.cloud); await cloud.apps.rename(r.cloud, r.name); delete r.named; }
    if (r.hosted) { await side.setHost(r.cloud, r.host); delete r.hosted; }
    const newest = side.saved(r.cloud);
    if (newest && newest !== r.base && r.stuck?.head !== newest && !(await git.changed(projects.folder(r.id))).length) await sync.take(r);
    await sync.sendQuietly(r);
    if (r.shot && r.base) { delete r.shot; await side.cover(r.cloud, r.base, await fs.promises.readFile(coverFile(r))).catch((e) => console.error(`[apps] a cover was not kept: ${e.message}`)); }
    save();
  }
  async function afterTurn(r, outcome) {
    if (r.where !== "mac" || !projects.has(r.id)) return;
    if ((await git.log(projects.folder(r.id), { limit: 2 })).length > 1) r.page = true;
    save();
    const what = projects.needsCloud(r.id);
    if (what && r.needs?.what !== what && !r.going) {
      const goes = r.host === "dynamic" && !sync.whyNot(r);
      if (goes) r.going = "cloud";
      note(r, `Its preview needs ${NEEDS[what]}, which only ${serverName()} has.${goes ? "" : " That part does not work on this Mac."}`);
    }
    r.needs = what ? { what, at: r.base } : undefined;
    if (r.page && outcome === "done") await photograph(r);
  }
  const coverFile = (r) => path.join(dir, "covers", `${r.id}.jpg`);
  /** Its first page as its cover, which is kept here and goes along with the version it is of. */
  async function photograph(r) {
    try {
      const picture = await projects.look(r.id, {});
      if (!picture) return;
      fs.mkdirSync(path.dirname(coverFile(r)), { recursive: true });
      fs.writeFileSync(coverFile(r), picture, { mode: 0o600 });
      const name = crypto.createHash("sha256").update(picture).digest("hex").slice(0, 24);
      if (r.cover !== name) { r.cover = name; r.shot = true; save(); }
    } catch (e) { console.error(`[apps] no picture of ${r.id}: ${e.message}`); }
  }

  function again() { if (closed || timer) return; timer = setTimeout(() => { timer = null; nudge(); }, wait); timer.unref?.(); wait = Math.min(wait * 2, LATEST); }
  function nudge() { for (const r of [...list]) if (r.where === "mac" || r.going || r.queue) void run(r); }

  /** Its place on the server is not there any more. What nobody else has is kept. */
  function lost(r) {
    if (r.where !== "mac" || !(r.born === "mac" || r.host === "mac" || builder.busy(r.id) || unsent.get(r.id) !== false)) return void drop(r).catch((e) => console.error(`[apps] ${r.id} could not be put aside: ${e.message}`));
    Object.assign(r, { cloud: null, base: null, born: "mac" });
    for (const k of ["listed", "due", "org", "by", "stuck", "placing", "named", "hosted", ...(r.going === "cloud" ? ["going"] : [])]) delete r[k];
    views.delete(r.id);
    note(r, `This app was deleted in ${serverName()}. It is still on this Mac.`);
    show(r);
    changed();
  }
  async function drop(r) {
    r.leaving = true;
    save();
    shut(r.id);
    sync.letGo(r);
    forget(`app:${r.id}`);
    await builder.remove(r.id);
    if (projects.has(r.id)) await projects.remove(r.id);
    fs.rmSync(coverFile(r), { force: true });
    list = list.filter((x) => x !== r);
    for (const m of [views, told, unsent, ended, heads, served]) m.delete(r.id);
    save();
    changed();
  }

  /** An app in the cloud that is looked at comes here, when it may be here and can. */
  function come(id) {
    const known = own(id), row = theirs?.find((a) => a.id === (known?.cloud ?? id)), host = known?.host ?? row?.host;
    if (!row?.mine || !kit.able || !side.ready() || known?.going || known?.where === "mac" || row.status === "building") return;
    if (host === "cloud" || (host === "dynamic" && (known?.picked || kit.state().is !== "ready" || !anyPlan()))) return;
    const newest = side.saved(row.id);
    if (!newest || known?.needs?.at === newest) return;
    const r = need(id);
    r.going = "mac";
    save();
    void run(r);
  }

  // ---- what the window asks ----

  /** Puts it on the other side: now, or once its builder's turn is over. */
  async function goTo(r, to) {
    if (r.where === to) { delete r.going; save(); show(r); return; }
    const why = to === "cloud" ? sync.whyNot(r) : kit.able ? null : NO_KIT;
    if (why) throw new Error(why);
    Object.assign(r, { going: to, asked: true });
    save();
    changed();
    show(r);
    if (!atWork(r)) await run(r, true);
  }
  /** Hands a call to the cloud, by the id the app has there. */
  const through = (name) => async (id, ...args) => { const r = own(id); if (r && !r.cloud) throw new Error("This app is not in Mates Cloud yet."); return cloud.apps[name](r?.cloud ?? id, ...args); };

  /** Sends what this Mac has and puts it live. */
  async function putLive(r, agreed) {
    if (r.cloud && side.who() && !sync.whyNot(r) && side.who().org !== r.org) throw new Error("This app belongs to another organization. Open that one first.");
    // Only what was looked at here goes live.
    if (sync.reaches(r) && (await sync.take(r))) { await facts(r); throw new Error("A newer version came from Mates Cloud. Look at it, then publish."); }
    await onServer(r);
    await look(r);
    return cloud.apps.publish(r.cloud, agreed, r.base);
  }

  const calls = {
    /** `name`, `mate` and `unprompted` (its owner did not start the turn that asks): from ../app-tools.cjs, for a mate on this Mac. */
    async create({ prompt, name, mate: by, unprompted, host = "dynamic", runs = { on: "claude" } } = {}) {
      const text = String(prompt || "").trim(), at = now(), called = oneLine(name, 60);
      if (!text) throw new Error("Say what the app should do first.");
      if (runs.on === "cloud" && host !== "mac") {
        const id = await cloud.apps.create({ prompt: text, runs });
        if (host === "cloud") await side.setHost(id, host).catch((e) => console.error(`[apps] where an app may be could not be set: ${e.message}`));
        if (!own(id)) { fromCloud(id, { name: side.words().nameFor(text) || "New app", host }).picked = true; save(); }
        return id;
      }
      if (host === "cloud") throw new Error("In the cloud an app is built on Mates' models.");
      if (!kit.able) throw new Error(NO_KIT);
      const r = add({ id: newId(), name: called || side.words().nameFor(text) || "New app", ...(called ? { given: true } : {}), ...(by ? { mate: by } : {}), host, born: "mac", where: "mac", cloud: null, base: null, ...(host === "dynamic" && side.who() ? { due: true } : {}), queue: [{ id: newId(), at, text, ...(unprompted ? { unprompted: true } : {}) }], createdAt: at, updatedAt: at });
      builder.setModel(r.id, choice(runs));
      changed();
      void run(r);
      return r.id;
    },
    async setHost(id, host) {
      if (!["dynamic", "mac", "cloud"].includes(host)) throw new Error("Choose Dynamic, This Mac or Cloud.");
      const r = need(id), old = r.host;
      r.host = host;
      if (r.cloud) r.hosted = true;
      try { if (host !== "dynamic") await goTo(r, host); } catch (e) { r.host = old; delete r.hosted; save(); throw e; }
      delete r.picked;
      if (r.cloud && sync.reaches(r)) await side.setHost(r.cloud, host).then(() => { delete r.hosted; }, (e) => console.error(`[apps] where an app may be is told later: ${e.message}`));
      save();
      changed();
    },
    /** Where it is stays as it is, but for a plan of this Mac, which runs nowhere else. */
    async setRuns(id, runs = {}) {
      const known = own(id), host = known?.host ?? theirs?.find((a) => a.id === id)?.host, at = known?.going ?? known?.where ?? "cloud", to = runs.on === "cloud" ? at : "mac";
      if (host === "cloud" && runs.on !== "cloud") throw new Error("This app may only be in the cloud. Change its host first.");
      if (to === "cloud" && !known?.going) return through("setRuns")(id, runs);
      const r = need(id), was = r.runs;
      r.runs = runs;
      try { if (to !== r.where || r.going) await goTo(r, to); } catch (e) { if (was) r.runs = was; else delete r.runs; save(); throw e; }
      if (r.where === "mac" && !r.going && r.runs) { builder.setModel(id, choice(r.runs)); delete r.runs; }
      if (to === "mac") delete r.picked;
      save();
      show(r);
    },
    async cover(id) {
      const r = own(id);
      if (r?.where === "mac" && r.cover) try { return `data:image/jpeg;base64,${fs.readFileSync(coverFile(r)).toString("base64")}`; } catch { /* Mates may have one */ }
      return r && !r.cloud ? null : cloud.apps.cover(r?.cloud ?? id);
    },
    async get(id) {
      const r = own(id);
      if (r?.where === "mac") {
        if (r.cloud && sync.reaches(r)) void look(r).then(() => run(r), () => {});
        await facts(r);
        return tellView(r);
      }
      const v = await cloud.apps.get(r?.cloud ?? id);
      if (own(id)) views.set(id, v);
      come(id);
      return own(id) ? tellView(own(id)) : v;
    },
    async chat(id) {
      const r = own(id);
      if (!r) return cloud.apps.chat(id);
      const reading = r.cloud && (sync.reaches(r) || r.where === "cloud") ? cloud.apps.chat(r.cloud) : null;
      if (r.where === "cloud" && !here(r).length) await reading; else reading?.catch(() => {});
      return chat(r);
    },
    async older(id) {
      const r = own(id);
      if (!r) return cloud.apps.older(id);
      return rowOf(r) && sync.reaches(r) ? cloud.apps.older(r.cloud) : false;
    },
    async send(id, text, { replyTo, unprompted } = {}) {
      const r = own(id), said = String(text || "").trim();
      if (!r) return cloud.apps.send(id, text, { replyTo, ...(unprompted ? { unprompted } : {}) });
      if (!said) return;
      const to = replyTo ? chat(r).find((i) => i.id === replyTo && ["user", "mate"].includes(i.kind)) : null, message = { id: newId(), at: now(), text: said, ...(unprompted ? { unprompted: true } : {}), ...(to ? { reply: { id: to.id, kind: to.kind, text: String(to.text).slice(0, 2000) } } : {}) };
      // No plan is signed in on this Mac, and it may be built elsewhere.
      if (r.where === "mac" && r.host === "dynamic" && !r.going && !able(builder.row(id).agent) && !anyPlan() && !sync.whyNot(r)) r.going = "cloud";
      if (!r.going && !r.queue && !kitOf(r)) { await deliver(r, message); r.updatedAt = now(); return save(); }
      r.queue = [...(r.queue ?? []), message];
      save();
      send("on:item", id, waiting(r).at(-1));
      changed();
      void run(r);
    },
    async stop(id) { const r = own(id); return r?.where === "mac" ? builder.stop(id) : cloud.apps.stop(r?.cloud ?? id); },
    async seen(id) { const r = own(id); if (r?.unread) { delete r.unread; save(); changed(); } if (!r || rowOf(r)) await cloud.apps.seen(r?.cloud ?? id); },
    async answer(id, askId, picks) { const r = own(id); return r?.where === "mac" ? builder.answer(id, askId, picks) : cloud.apps.answer(r?.cloud ?? id, askId, picks); },
    async publish(id, agreed) {
      const r = own(id);
      if (r?.where !== "mac") return through("publish")(id, agreed);
      if (builder.busy(id) || r.going) throw new Error("The builder is at work on this app. Publish it once that is done.");
      return putLive(r, agreed);
    },
    retry: through("retry"), pause: through("pause"), resume: through("resume"), openWeb: through("openWeb"),
    async rename(id, name) {
      const r = own(id), next = oneLine(name, 60);
      if (!next) throw new Error("Give the app a name.");
      if (!r) return cloud.apps.rename(id, next);
      if (r.where === "cloud" || sync.reaches(r)) await cloud.apps.rename(r.cloud, next); else if (r.cloud) r.named = true;
      r.name = next;
      save();
      changed();
      void manage.told(id);
    },
    async remove(id) {
      const r = own(id), who = side.who();
      if (!r) return cloud.apps.remove(id);
      if (r.cloud && (!who || samePerson(r.by, who.by))) await cloud.apps.remove(r.cloud); // somebody else's place is not theirs to delete: then only what is here goes
      await drop(r);
    },
    async openFolder(id) { if (!own(id) || !projects.has(id)) throw new Error("This app has no folder on this Mac."); await openFolder(projects.folder(id)); },
    getKit: () => kit.get(),
  };

  /** Its preview for ../app-preview.cjs, as cloud.apps.view has it. `local`: it is served by this Mac. */
  const onMac = (id) => own(id)?.where === "mac";
  /** What is live ("<id>:live") is the cloud's, wherever the app is built. */
  const cloudId = (id) => { const [app, live] = String(id).split(":"); return (own(app)?.cloud ?? app) + (live ? `:${live}` : ""); };
  const running = (id) => { if (!onMac(id) || !projects.has(id)) throw new Error("This app is not on this Mac."); return id; };
  const view = {
    async open(id) { if (!onMac(id)) return cloud.apps.view.open(cloudId(id)); if (projects.stopped(id)) throw new Error("The preview is stopped."); projects.view(id, true); return { ...(await projects.start(id)), started: false, local: true }; },
    close(id) { if (!onMac(id)) cloud.apps.view.close(cloudId(id)); else if (projects.has(id)) projects.view(id, false); },
    wake: async (id) => void (await (onMac(id) ? projects.restart(id) : cloud.apps.view.wake(cloudId(id)))),
    enter: (url) => cloud.apps.view.enter(url), signIn: (url) => cloud.apps.view.signIn(url),
    stop: async (id) => void (await projects.stop(running(id))), start: async (id) => void (await projects.start(running(id))), usage: async (id) => await projects.usage(running(id)),
    working: (id) => (onMac(id) ? builder.busy(id) : cloud.apps.view.working(cloudId(id))),
  };

  /** For ../app-tools.cjs: what a mate is told of its owner's apps, in words and never with a key. */
  const forMates = {
    here: () => rows() !== null,
    list: () => (rows() ?? []).filter((a) => a.mine).map((a) => ({ id: a.id, name: a.name, ...(a.url ? { url: a.url } : {}), published: Boolean(a.url), status: a.status, ...(a.doing ? { doing: a.doing } : {}) })),
    /** Whether it is worked on, and how that ended; null when nothing is known of it now. */
    standing(id) {
      const r = own(id), row = (rows() ?? []).find((a) => a.id === id);
      if (!row || r?.leaving) return null;
      const { name } = row;
      if (r?.where !== "mac") return { name, busy: Boolean(r?.queue || r?.going || (row.status === "building" && row.doing !== "Publishing")), ask: views.get(id)?.ask ?? (row.status === "waiting" ? {} : null), failed: row.status === "failed" };
      const { ask } = builder.row(id), last = builder.items(id).at(-1) ?? r.notes?.at(-1);
      return { name, busy: Boolean(r.queue || r.going || doing.has(id) || builder.busy(id)), ask, failed: last?.kind === "error" ? last.text : !projects.has(id) ? last?.text ?? true : false, stopped: last?.kind === "note" };
    },
    async details(id) {
      const r = own(id), row = this.list().find((a) => a.id === id), here = r?.where === "mac" && projects.has(id), theirs = r && !(r.cloud && sync.reaches(r)) ? null : await cloud.appSettings.brief(r?.cloud ?? id).catch(() => null);
      let needs = theirs?.needs ?? [];
      if (here) try { needs = (JSON.parse(fs.readFileSync(path.join(projects.folder(id), "casuro.json"), "utf8")).secrets ?? []).map((s) => s.name); } catch { /* it asks for none */ }
      const changes = here ? (await git.log(projects.folder(id), { limit: 11 })).filter((c) => c.parents.length).slice(0, 10).map((c) => ({ at: new Date(c.at).toISOString(), what: c.message.split("\n")[0].slice(0, 200) })) : theirs?.changes ?? [];
      const { ask } = this.standing(id) ?? {};
      return { ...row, live: !row.published ? "not published" : row.status === "paused" ? "paused" : "live", onThisMac: here ? HERE[projects.preview(id).is] : "not on this Mac", ...(ask?.questions ? { question: ask.questions } : {}), changes, missingKeys: needs.filter((n) => !theirs?.has.includes(n)), ...(row.published ? { online: await online.status(id).catch((e) => ({ unknown: e.message })) } : {}) };
    },
    logs: (id) => online.logs(id),
    /** What the Publish button does, less agreeing to a changed database. Gives the id of the release. */
    async publish(id) {
      const r = own(id), { name, busy } = this.standing(id) ?? {}, mac = r?.where === "mac";
      if (!side.who()) throw new Error("Nothing was published: your owner is not signed in to the cloud, where apps are published. They sign in first.");
      if (busy) throw new Error(`Nothing was published: ${name} is still being worked on. Publish it once that is done.`);
      if (mac && r.cloud && sync.reaches(r)) await look(r);
      if (mac) await facts(r);
      const v = mac ? viewOf(r) : await cloud.apps.get(r?.cloud ?? id);
      if (v.publishing) throw new Error(`Version ${v.publishing.version} of ${name} is being published already.`);
      if (v.problem) throw new Error(`Nothing was published: ${v.problem}`);
      if (!v.canPublish) throw new Error(v.version ? `Version ${v.version} of ${name} is live already, and there is nothing newer.` : `Nothing was published: ${name} has no finished version yet.`);
      const theirs = (keeps) => new Error(`Nothing was published: this update changes what ${name} keeps, and only your owner can agree to that. Tell them what it would keep, and to press Update on the app's page. What it would keep:\n${String(keeps).slice(0, 6000)}`);
      if (v.newData) throw theirs(v.newData);
      try { return await calls.publish(id); } catch (e) { throw e.code === "new-data" ? theirs(e.newData) : e; }
    },
    release: (id, releaseId) => side.publishing(own(id)?.cloud ?? id, releaseId),
    /** What the Stop and Start buttons do. */
    async run(id, on) {
      if (!onMac(id) || !projects.has(id)) throw new Error("This app is in the cloud and has no copy on this Mac, so there is nothing to start or stop here.");
      await (on ? view.start(id) : view.stop(id));
    },
  };

  kit.on(() => { changed(); for (const r of list) { show(r); if (kit.state().is === "ready" && (r.going || r.queue)) void run(r); } });
  projects.on((id, p) => {
    const r = own(id);
    if (!r) return;
    // Its server went, and the next one is at another address: a view of this one shows nothing any more.
    if (p.is === "ready") served.add(id); else if (served.delete(id) && onMac(id)) shut(id);
    show(r);
  });

  /** What the server's list says of the apps that are here too. */
  function compare(r) {
    const row = rowOf(r);
    if (!row) { if (r.listed && r.cloud && !r.leaving && !doing.has(r.id) && samePerson(r.by, side.who()?.by) && side.gone(r.cloud, r.org)) lost(r); return; } // another person's list says nothing of it
    const before = JSON.stringify(r);
    r.listed = true;
    if (!r.named && row.name) r.name = row.name;
    if (!r.hosted && !doing.has(r.id) && row.host && row.host !== r.host) { r.host = row.host; if (r.host === "cloud" && r.where === "mac") r.going = "cloud"; }
    if (JSON.stringify(r) !== before) save();
    // Once for each newer version: what cannot be taken now is taken after a turn, or when it was asked for.
    const newest = side.saved(r.cloud);
    if (r.where === "mac" && newest && newest !== heads.get(r.id)) { heads.set(r.id, newest); if (newest !== r.base && !builder.busy(r.id)) void run(r); }
    if (r.going && !atWork(r) && !kitOf(r) && !doing.has(r.id) && !timer) void run(r); // the cloud's turn is over
  }

  return {
    calls, view, forMates, settings: manage.calls,
    /** The rows of both. `c`: the cloud's state. */
    rows(c) {
      theirs = c.apps ?? null;
      const is = JSON.stringify([c.link, side.who(), side.ready()]), other = is !== was;
      was = is;
      setImmediate(() => { if (closed) return; for (const r of [...list]) compare(r); if (other) { wait = soonest; if (side.ready()) nudge(); } });
      return rows();
    },
    /** What the cloud says of an app, by its id there. false: the window can have it as it is. */
    tell(channel, id, ...rest) {
      if (channel === "on:appSettings" && manage.news(id, rest[0])) return true;
      const r = of(id);
      if (!r) { if (channel === "on:app") setImmediate(() => come(id)); return false; }
      if (channel === "on:app") {
        views.set(r.id, rest[0]);
        show(r);
        if (r.where === "cloud") setImmediate(() => { if (told.has(r.id)) come(r.id); });
      } else send(channel, r.id, ...rest);
      if (channel === "on:cleared") for (const i of here(r)) send("on:item", r.id, i);
      return true;
    },
    /** Whether it is on this Mac now. */
    here: onMac,
    /** The id the window has for an app of the cloud. */
    idOf: (id) => of(id)?.id ?? id,
    start() {
      sync.tidy();
      read();
      builder.start();
      for (const r of list) if (r.leaving) void drop(r).catch((e) => console.error(`[apps] ${r.id}: ${e.message}`)); // closed in the middle of it
      changed();
      nudge();
    },
    /** The Mac is awake again. */
    tick() { wait = soonest; nudge(); },
    working: () => list.some((r) => builder.busy(r.id)) || doing.size > 0,
    async close() { closed = true; clearTimeout(timer); sync.close(); await builder.close(); await projects.stopAll(); },
  };
}

module.exports = { createLocalApps, LABEL };
